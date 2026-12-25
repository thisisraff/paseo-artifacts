import "./home";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { drawScreens } from "../server/previews";
import { createDesign, preview } from "../server/store";

test("a screen that saves board data is checked without a script error", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "preview-data-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  // It shows text only once every call has answered as the viewer's does.
  const html = `<!doctype html><html><body data-art-id="root"><p data-art-id="count"></p><script>(async () => {
    const before = await boardData.get("count");
    await boardData.set("count", { cups: 2 });
    const { cups } = await boardData.get("count"), keys = await boardData.list();
    await boardData.delete("count");
    if (before === null && cups === 2 && keys.join() === "count" && (await boardData.get("count")) === null)
      document.querySelector("p").textContent = "Saved";
  })()</script></body></html>`;
  const { key } = await createDesign(root, root, "a1b2c3d4e5f6", {
    title: "Water", owner: "chat", screens: [{ id: "cups", width: 400, height: 300, mode: "interactive", html }],
  });
  const design = await preview(root, key);
  const result = await drawScreens(root, key, design, design.boards, async () => true);
  assert.ok("checked" in result, JSON.stringify(result));
  assert.deepEqual(result.checked.map(({ status, findings }) => ({ status, findings })), [{ status: "preview-checked", findings: undefined }]);
});
