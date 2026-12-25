import "./home";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { drawScreens } from "../server/previews";
import { createDesign, preview, publish } from "../server/store";

const page = (body: string) => `<!doctype html><html><body data-art-id="root">${body}</body></html>`;

test("every picture of the checked revision stays, and older revisions leave at most 12", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "preview-pruning-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const size = { width: 400, height: 300 };
  const { key } = await createDesign(root, root, "a1b2c3d4e5f6", {
    title: "Ferry", owner: "chat",
    screens: Array.from({ length: 18 }, (_, i) => ({ id: "s" + i, ...size, html: page("Screen " + i) })),
  });
  const check = async (from: number, to: number) => {
    const design = await preview(root, key);
    const result = await drawScreens(root, key, design, design.boards.slice(from, to), async () => true);
    assert.ok("checked" in result, JSON.stringify(result));
    return result.checked.map(({ image, problem }) => {
      assert.ok(image, problem);
      return image;
    });
  };
  const images = (await Promise.all([check(0, 6), check(6, 12), check(12, 18)])).flat();
  const saved = async () => (await readdir(dirname(images[0]))).filter((name) => name.endsWith(".png")).sort();
  assert.deepEqual(await saved(), images.map((image) => basename(image)).sort());

  const { sourceRevision } = (await preview(root, key)).boards[0];
  await publish(root, key, page("New"), undefined, { id: "s0", title: "New", ...size }, sourceRevision);
  const [next] = await check(0, 1);
  const names = await saved();
  assert.equal(names.length, 12);
  assert.ok(names.includes(basename(next)));
});
