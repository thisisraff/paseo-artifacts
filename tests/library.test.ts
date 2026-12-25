import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginRpcContract } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { formatSchema } from "../shared/library";

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "artifacts-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const designs = join(directory, "artifacts", "designs");
  const manifest = join(designs, "weekend", "design.json");
  const paseo = {
    workspaces: {
      ref(id: string) {
        assert.equal(id, "studio");
        return { directory, refresh: async () => ({ id }) };
      },
    },
  };
  let list: (() => Promise<unknown>) | undefined;
  contribute({
    registerSettings: () => ({ read: async () => ({ status: "ready", values: { automatic: true } }) }),
    addHook() {
      return () => {};
    },
    handle(
      contract: PluginRpcContract,
      handler: (input: unknown, context: unknown) => Promise<unknown>,
    ) {
      if (contract.name !== "artifacts.list") return;
      list = async () =>
        contract.output.parse(
          await handler(contract.input.parse({ workspaceId: "studio" }), { paseo }),
        );
    },
  } as unknown as PluginServerContext);
  assert.ok(list, "artifacts.list must be registered");
  return { directory, designs, manifest, list };
}

test("lists design metadata from the requested workspace", async (t) => {
  const { designs, manifest, list } = await fixture(t);
  await mkdir(join(designs, "weekend"), { recursive: true });
  await writeFile(manifest, JSON.stringify({ title: "Weekend plans", boards: [] }));
  assert.deepEqual(await list(), [{ key: "weekend", type: formatSchema.enum.design, title: "Weekend plans" }]);
});

test("an empty workspace stays empty on disk", async (t) => {
  const { directory, list } = await fixture(t);
  assert.deepEqual(await list(), []);
  assert.deepEqual(await readdir(directory), []);
});

test("a broken manifest is named alongside good designs and recovers on retry", async (t) => {
  const { designs, manifest, list } = await fixture(t);
  await mkdir(join(designs, "weekend"), { recursive: true });
  await writeFile(manifest, "{");
  await mkdir(join(designs, "other"));
  await writeFile(join(designs, "other", "design.json"), '{"title":"Working"}');
  const working = { key: "other", type: formatSchema.enum.design, title: "Working" };
  assert.deepEqual(await list(), [
    working,
    { key: "weekend", type: formatSchema.enum.design, title: "weekend", broken: true },
  ]);
  await writeFile(manifest, '{"version":2}');
  assert.deepEqual(await list(), [
    working,
    { key: "weekend", type: formatSchema.enum.design, title: "weekend", broken: true, newer: true },
  ]);
  await writeFile(manifest, '{"title":"Restored"}');
  assert.deepEqual(await list(), [working, { key: "weekend", title: "Restored", type: formatSchema.enum.design }]);
});

for (const target of [
  "artifacts",
  "artifacts/designs",
  "artifacts/designs/weekend",
  "artifacts/designs/weekend/design.json",
]) {
  test(`refuses a symlink at ${target}`, async (t) => {
    const { directory, list } = await fixture(t);
    const link = join(directory, target);
    await mkdir(dirname(link), { recursive: true });
    await symlink(join(directory, "absent"), link);
    if (target.includes("weekend")) {
      assert.deepEqual(await list(), [
        { key: "weekend", type: formatSchema.enum.design, title: "weekend", broken: true },
      ]);
    } else await assert.rejects(list, /Check artifacts\/designs/);
  });
}

test("rejects an artifact root pointing at another workspace with a valid design", async (t) => {
  const owner = await fixture(t);
  const other = await fixture(t);
  await mkdir(join(other.designs, "weekend"), { recursive: true });
  await writeFile(other.manifest, '{"title":"Separate design"}');
  await symlink(join(other.directory, "artifacts"), join(owner.directory, "artifacts"));
  await assert.rejects(owner.list, /Check artifacts\/designs/);
});

test("skips files and unfinished design folders without manifests", async (t) => {
  const { designs, list } = await fixture(t);
  await mkdir(join(designs, "draft"), { recursive: true });
  await writeFile(join(designs, "notes.txt"), "sample");
  assert.deepEqual(await list(), []);
});

test("Design and Document share a read-only library, even when titles and stems coincide", async (t) => {
  const { directory, designs, manifest, list } = await fixture(t);
  const docs = join(directory, "artifacts/documents");
  await mkdir(join(designs, "weekend"), { recursive: true });
  await writeFile(manifest, '{"title":"Weekend"}');
  await mkdir(docs);
  await writeFile(join(docs, "weekend.md"), "# Weekend\n\n- [ ] Backpack\n");
  await writeFile(join(docs, "Train notes.MD"), "Train at 8");
  await writeFile(join(docs, "ignore.txt"), "not a document");
  const { stat, readFile } = await import("node:fs/promises");
  const path = join(docs, "weekend.md");
  const before = await stat(path);
  assert.deepEqual(await list(), [
    { key: "weekend", type: formatSchema.enum.design, title: "Weekend" },
    { key: "Train notes.MD", type: "document", title: "Train notes" },
    { key: "weekend.md", type: "document", title: "Weekend" },
  ]);
  assert.equal((await stat(path)).mtimeMs, before.mtimeMs);
  assert.equal(await readFile(path, "utf8"), "# Weekend\n\n- [ ] Backpack\n");
  assert.deepEqual((await readdir(docs)).sort(), ["Train notes.MD", "ignore.txt", "weekend.md"]);
});
