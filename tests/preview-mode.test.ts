import "./home";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { drawScreens } from "../server/previews";
import { createDesign, preview } from "../server/store";

// A percentage height without a sized parent only counts in quirks mode, where this is 900px tall on a 300px screen.
const page = `<html><head><style>body{margin:0}</style></head><body data-art-id="root"><div style="height:300%">Hello</div></body></html>`;

test("screens are checked in standards mode, as the viewer shows them", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "preview-mode-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const size = { width: 400, height: 300 };
  const { key } = await createDesign(root, root, "a1b2c3d4e5f6", {
    title: "Ferry", owner: "chat",
    screens: [
      { id: "static", ...size, html: "<!doctype html>" + page },
      { id: "static-bare", ...size, html: page },
      { id: "live", ...size, mode: "interactive", html: "<!doctype html>" + page },
      { id: "live-bare", ...size, mode: "interactive", html: page },
    ],
  });
  const design = await preview(root, key);
  const result = await drawScreens(root, key, design, design.boards, async () => true);
  assert.ok("checked" in result, JSON.stringify(result));
  assert.deepEqual(
    result.checked.map(({ screen, status, findings }) => ({ screen, status, findings })),
    design.boards.map(({ id }) => ({ screen: id, status: "preview-checked", findings: undefined })),
  );
});
