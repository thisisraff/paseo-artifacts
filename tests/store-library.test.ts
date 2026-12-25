import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { archive, archived, documentHistory } from "../server/revisions";
import { documentRoot, inspectDocument } from "../server/documents";
import { initialize, publish, sourceRevision } from "../server/store";
import { gallery } from "../server/gallery";
import { recent } from "../shared/gallery";
import { formatSchema } from "../shared/library";

const workspace = () => mkdtemp(join(home, "work-"));
const markdown = "# Route\n\nTake the ferry.";
const html = '<html><body><main data-art-id="card">River</main></body></html>';
async function fixture(project: string) {
  const root = await workspace();
  const key = await initialize(root, "River", project);
  await publish(root, key, html, undefined, undefined, undefined, project);
  const dir = await documentRoot(root, true);
  await writeFile(join(dir, "route.md"), markdown);
  await inspectDocument(root, project, "route.md");
  const doc = (await documentHistory(project, root, "route.md")).id;
  return { root, project, key, dir, doc };
}
test("live and archived recents deduplicate by ID and survive complete gallery cache loss", async () => {
  const { root, project, doc } = await fixture("recents");
  const dest = await workspace();
  const dir = await documentRoot(dest, true);
  await writeFile(join(dir, "outside.md"), "# External");
  const list = async () =>
    recent(
      [{ id: "active", label: "Active", items: await gallery(dest, project) }],
      await archived(project),
    );
  assert.equal((await gallery(root, project)).find((x) => x.type === "document")?.artifactId, doc);
  await archive(project, root, "Review");
  await rm(root, { recursive: true });
  const items = await list();
  assert.equal(items.length, 3);
  assert.equal(items.find((x) => x.artifactId === doc)?.archive?.name, "Review");
  await rm(join(home, "plugin-data/paseo-artifacts/gallery"), { recursive: true });
  assert.deepEqual(await list(), items);
  const { restoreDocument } = await import("../server/restore-document");
  await restoreDocument(
    dest,
    project,
    (await archived(project)).find((x) => x.artifactId === doc)!,
  );
  const restored = await list();
  assert.equal(restored.length, 3);
  assert.equal(restored.find((x) => x.artifactId === doc)?.id, "active");
});

test("read-only snapshots, then Continue keeps archived identity and forks live work with origin", async () => {
  const { readArchive, continueIn } = await import("../server/library");
  const f = await fixture("travel");
  const dest = { root: await workspace(), project: "other" };
  await archive(f.project, f.root, "Trips");
  await rm(f.root, { recursive: true });
  for (const item of await archived(f.project)) {
    const view = await readArchive(item, 0);
    if (item.type === formatSchema.enum.design) assert.equal(view.capture?.html, html);
    else assert.equal(view.markdown, markdown);
    const restored = await continueIn({ archive: item }, dest, async () => false);
    assert.equal(restored.artifactId, item.artifactId);
    const second = await continueIn(
      { ...dest, type: item.type, key: restored.key, artifactId: item.artifactId },
      dest,
      async () => true,
    );
    assert.notEqual(second.artifactId, item.artifactId);
    assert.equal(second.renamed, true);
    if (item.type === "document") {
      const log = await documentHistory(dest.project, dest.root, second.key);
      assert.equal(log.copiedFrom, f.doc);
      assert.equal(log.id, second.artifactId);
      assert.equal(
        await readFile(join(await documentRoot(dest.root), second.key), "utf8"),
        markdown,
      );
    } else {
      const raw = await readFile(
        join(dest.root, "artifacts/designs", second.key, "design.json"),
        "utf8",
      );
      assert.equal(JSON.parse(raw).copiedFrom, item.artifactId);
      assert.equal(JSON.parse(raw).artifactId, second.artifactId);
      assert.ok(!raw.includes(dest.root));
    }
    const again = await continueIn({ archive: item }, dest, async () => true);
    assert.notEqual(again.artifactId, item.artifactId);
  }
});

test("preparation keeps files and history, confirmation refuses intervening edits and unrelated contents", async () => {
  const { prepareDelete, confirmDelete } = await import("../server/delete");
  const f = await fixture("deletion");
  const source = { ...f, type: "document" as const, key: "route.md", artifactId: f.doc };
  const path = join(f.dir, source.key);
  const token = await prepareDelete(source);
  assert.equal((await documentHistory(f.project, f.root, source.key)).id, f.doc);

  assert.ok(token);
  assert.equal(await readFile(path, "utf8"), markdown);
  assert.equal((await documentHistory(f.project, f.root, source.key)).id, f.doc);
  await assert.rejects(confirmDelete(token, false, async () => false));
  await writeFile(path, "New edits");
  await assert.rejects(confirmDelete(token, true, async () => false));
  assert.equal(await readFile(path, "utf8"), "New edits");
  const item = (await gallery(f.root, f.project)).find((x) => x.key === f.key)!;
  const design = { ...f, type: formatSchema.enum.design, artifactId: item.artifactId! } as const;
  const second = await prepareDelete(design);
  assert.ok(second);
  const dir = join(f.root, "artifacts/designs", f.key);
  await writeFile(join(dir, "extra.txt"), "Keep this");
  await assert.rejects(confirmDelete(second, true, async () => false));
  assert.equal(await readFile(join(dir, "extra.txt"), "utf8"), "Keep this");
  const current = (await gallery(f.root, f.project)).find((x) => x.type === "document")!;
  const retry = await prepareDelete({ ...source, artifactId: current.artifactId! });
  await confirmDelete(retry!, true, async () => false);
  await assert.rejects(readFile(path), { code: "ENOENT" });
  await assert.rejects(confirmDelete(retry!, true, async () => false));
});

test("archived interactive designs expose only validated stills, then delete all history and posters", async () => {
  const { readArchive } = await import("../server/library");
  const { prepareDelete, confirmDelete } = await import("../server/delete");
  const { storePoster } = await import("../server/posters");
  const project = "interactive";
  const root = await workspace();
  const key = await initialize(root, "Clock", project);
  const source = html.replace("</body>", "<script>void 0</script></body>");
  await publish(
    root,
    key,
    source,
    undefined,
    { id: "clock", title: "Clock", mode: "interactive", width: 800, height: 600 },
    undefined,
    project,
  );
  await storePoster(root, key, "clock", sourceRevision(source), { html, width: 800, height: 600 });
  await archive(project, root, "Old");
  await rm(root, { recursive: true });
  const item = (await archived(project)).find((x) => x.type === formatSchema.enum.design)!;
  assert.equal((await readArchive(item, 0)).capture?.html, html);
  await confirmDelete(await prepareDelete({ archive: item }), true, async () => false);
  assert.deepEqual(await archived(project), []);
  await assert.rejects(readArchive(item, 0));
  await assert.rejects(
    readdir(join(home, "plugin-data/paseo-artifacts", sourceRevision(project), item.artifactId)),
  );
  const posters = join(home, "plugin-data/paseo-artifacts/posters");
  for (const folder of await readdir(posters))
    assert.deepEqual(await readdir(join(posters, folder)), []);
});

test("a deletion offer cannot follow a redirected workspace to an identical file", async () => {
  const { prepareDelete, confirmDelete } = await import("../server/delete");
  const { rename, symlink } = await import("node:fs/promises");
  const f = await fixture("redirection");
  const other = await fixture("unrelated");
  const ticket = await prepareDelete({
    ...f,
    key: "route.md",
    type: "document",
    artifactId: f.doc,
  });
  await rename(f.root, f.root + "-moved");
  await symlink(other.root, f.root);
  await assert.rejects(confirmDelete(ticket!, true, async () => false));
  assert.equal(await readFile(join(other.dir, "route.md"), "utf8"), markdown);
});

test("a destination Markdown history keeps its identity even if its working file is missing", async () => {
  const { continueIn } = await import("../server/library");
  const src = await fixture("first-doc");
  const dest = await fixture("next-doc");
  await rm(join(dest.dir, "route.md"));
  const result = await continueIn(
    { ...src, key: "route.md", type: "document", artifactId: src.doc },
    dest,
    async () => true,
  );
  assert.notEqual(result.key, "route.md");
  assert.equal((await documentHistory(dest.project, dest.root, result.key)).id, result.artifactId);
  assert.equal((await documentHistory(dest.project, dest.root, "route.md")).id, dest.doc);
});

test("reading one archived board does not depend on the other board's blob", async () => {
  const { readArchive } = await import("../server/library");
  const { root, project, key } = await fixture("independent");
  const second = html.replace("River", "Mountain");
  await publish(
    root,
    key,
    second,
    undefined,
    { id: "mountain", title: "Peak", width: 600, height: 500 },
    undefined,
    project,
  );
  await archive(project, root, "Early work");
  const item = (await archived(project)).find((x) => x.type === formatSchema.enum.design)!;
  await rm(
    join(
      home,
      "plugin-data/paseo-artifacts",
      sourceRevision(project),
      item.artifactId,
      "objects",
      sourceRevision(second),
    ),
  );
  assert.equal((await readArchive(item, 0)).capture?.html, html);
  await assert.rejects(readArchive(item, 1));
});

test("Finder metadata can be removed with a confirmed design, but unrelated files and links cannot", async () => {
  const { prepareDelete, confirmDelete } = await import("../server/delete");
  const f = await fixture("finder");
  const dir = join(f.root, "artifacts/designs", f.key);
  const item = (await gallery(f.root, f.project)).find((item) => item.key === f.key)!;
  const source = { ...f, type: formatSchema.enum.design, artifactId: item.artifactId! } as const;
  const { symlink, unlink } = await import("node:fs/promises");
  const junk = join(dir, ".DS_Store");
  await symlink(join(f.dir, "route.md"), junk);
  const first = await prepareDelete(source);
  await assert.rejects(confirmDelete(first, true, async () => false));
  assert.equal(await readFile(join(f.dir, "route.md"), "utf8"), markdown);
  await unlink(junk);
  await writeFile(junk, "Finder metadata");
  const extra = join(dir, ".other");
  await writeFile(extra, "Keep");
  const second = await prepareDelete(source);
  await assert.rejects(confirmDelete(second, true, async () => false));
  assert.equal(await readFile(extra, "utf8"), "Keep");
  await unlink(extra);
  const retry = await prepareDelete(source);
  assert.equal(await readFile(junk, "utf8"), "Finder metadata");
  await confirmDelete(retry, true, async () => false);
  await assert.rejects(readdir(dir), { code: "ENOENT" });
});

test("a file without history also needs confirmation", async () => {
  const { prepareDelete, confirmDelete } = await import("../server/delete");
  const root = await workspace(),
    project = "no-history",
    key = "draft.md";
  const path = join(await documentRoot(root, true), key);
  await writeFile(path, markdown);
  const [file] = await gallery(root, project);
  const result = await prepareDelete({
    root,
    project,
    key,
    type: "document",
    artifactId: file.artifactId!,
  });
  await assert.rejects(confirmDelete(result, false, async () => false));
  assert.equal(await readFile(path, "utf8"), markdown);
});

test("archive cards keep the last display name when the archive hook has no custom title", async (t) => {
  const { default: contribute } = await import("../index.server");
  const { root, project } = await fixture("display-name");
  const handlers: Record<string, Function> = {};
  const register = (name: string, handler: Function) => {
    handlers[name] = handler;
    return () => {};
  };
  t.after(contribute({
    registerSettings: () => ({ read: async () => ({ status: "ready", values: { automatic: true } }) }),
    addHook: register,
    handle: (contract: { name: string }, fn: Function) => register(contract.name, fn),
  } as never));
  const ref = { directory: root, projectId: project, name: "Holiday plans", refresh: async () => true, current: () => null };
  const context = { paseo: { workspaces: { ref: () => ref } } };
  await handlers["artifacts.gallery"]({ workspaceId: "trip" }, context);
  ref.name = "";
  await handlers["workspace.archive.after"]({ workspace: { id: "trip", projectId: project, cwd: root, name: null } }, context);
  // Paseo 0.22 archives workspaces without a project too. They hold nothing of ours.
  await handlers["workspace.archive.after"]({ workspace: { id: "loose", projectId: null, cwd: root, name: "Loose" } }, context);
  const items = await archived(project);
  assert.equal(recent([], items)[0].label, "Archived · last in Holiday plans");
  assert.equal(recent([], [{ ...items[0], name: "Archived workspace" }])[0].label, "Archived");
});

test("deleting an archived copy leaves the archived workspace's files, which list again on restore", async () => {
  const { prepareDelete, confirmDelete } = await import("../server/delete");
  const project = "harbour";
  const root = await workspace();
  const key = await initialize(root, "Harbour", project);
  const file = join(root, "artifacts/designs", key, "design.json");
  const before = await readFile(file, "utf8");
  await archive(project, root, "Harbour trip");
  const item = (await archived(project)).find((x) => x.type === formatSchema.enum.design)!;
  await confirmDelete(await prepareDelete({ archive: item }), true, async () => false);
  assert.deepEqual(await archived(project), []);
  assert.equal(await readFile(file, "utf8"), before, "the workspace file stays");
  assert.deepEqual((await gallery(root, project)).map((x) => x.key), [key], "restoring the workspace lists it again");
});
