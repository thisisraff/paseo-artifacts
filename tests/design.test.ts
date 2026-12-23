import "./home";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { initialize, publish, preview } from "../server/store";

async function workspace(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "design-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const page = '<html><body><main data-art-id="trips">Upcoming trips</main></body></html>';
test("creation initializes a distinct folder and publishes a complete first board", async (t) => {
  const root = await workspace(t);
  const key = await initialize(root, "Weekend plans");
  const folder = join(root, "artifacts/designs", key);
  assert.match(key, /^weekend-plans-/);
  assert.notEqual(await initialize(root, "Weekend plans"), key);
  assert.deepEqual((await readdir(folder)).sort(), ["design.json", "first.html"]);
  const manifest = JSON.parse(await readFile(join(folder, "design.json"), "utf8"));
  assert.equal(manifest.boards[0].file, "first.html");
  assert.equal((await preview(root, key)).boards[0].html, null);
  await publish(root, key, page);
  assert.equal((await preview(root, key)).title, "Weekend plans");
  assert.match((await preview(root, key)).boards[0].html!, /Upcoming trips/);
  await assert.rejects(publish(root, key, page.slice(0, 40)));
  assert.match((await preview(root, key)).boards[0].html!, /Upcoming trips/);
  await writeFile(join(folder, "first.html"), "<html>");
  assert.ok((await preview(root, key)).boards[0].error);
});

test("rejects path traversal and links including redirected parents and board files", async (t) => {
  const root = await workspace(t);
  const outside = await workspace(t);
  for (const key of ["..", "../escape", "/absolute", "nested/dir", "a\\b"])
    await assert.rejects(publish(root, key, page));
  await symlink(outside, join(root, "artifacts"));
  await assert.rejects(initialize(root, "escape"));
  await rm(join(root, "artifacts"));
  await mkdir(join(root, "artifacts"));
  await symlink(outside, join(root, "artifacts/designs"));
  await assert.rejects(initialize(root, "escape"));
  await rm(join(root, "artifacts/designs"));
  const key = await initialize(root, "safe");
  const folder = join(root, "artifacts/designs", key);
  for (const name of ["first.html", "design.json"]) {
    await rm(join(folder, name));
    await symlink(join(outside, name), join(folder, name));
    await assert.rejects(publish(root, key, page));
    if (name === "first.html") assert.ok((await preview(root, key)).boards[0].error);
    else await assert.rejects(preview(root, key));
    await rm(join(folder, name));
    await writeFile(join(folder, name), page);
  }
  await symlink(outside, join(root, "artifacts/designs/out"));
  await assert.rejects(publish(root, "out", page));
  assert.deepEqual(await readdir(outside), []);
});

test("refuses active content, remote or escaping assets and missing stable IDs", async (t) => {
  const root = await workspace(t);
  const key = await initialize(root, "safe");
  for (const content of [
    "<script>alert(1)</script>",
    '<img src="../escape">',
    "<style>body { background:url(../outside.png) }</style>",
    "<span style='background:url(https://example.org/x)'>x</span>",
    '<iframe src="https://example.org"></iframe>',
    '<meta http-equiv="refresh" content="0;url=https://example.org">',
    '<a href="https://example.org">outside</a>',
    '<span onclick="alert(1)">x</span>',
    '<div data-art-id="trips">Duplicate</div>',
  ]) {
    await assert.rejects(publish(root, key, page.replace("Upcoming trips", content)));
  }
  await assert.rejects(publish(root, key, page.replace("data-art-id", "id")));
  assert.equal((await preview(root, key)).boards[0].html, null);
});

test("successive renders keep link targets local and isolate a broken page", async (t) => {
  const root = await workspace(t),
    key = await initialize(root, "Travel");
  const first = { id: "day", title: "Timeline", group: "Itinerary", width: 1200, height: 800 };
  await publish(
    root,
    key,
    page.replace("data-art-id", 'data-art-to="map" data-art-id'),
    "Weekend",
    first,
  );
  const next = { ...first, id: "map", title: "Map" };
  await assert.rejects(
    publish(
      root,
      key,
      page.replace("data-art-id", 'data-art-to="../map" data-art-id'),
      undefined,
      next,
    ),
  );
  await publish(root, key, page, undefined, next);
  const folder = join(root, "artifacts/designs", key);
  const { boards } = await preview(root, key);
  assert.deepEqual(boards[0].links, [{ element: "trips", to: "map" }]);
  assert.equal(boards[1].group, "Itinerary");
  const file = join(folder, "map.html");
  await writeFile(file, "<html>");
  assert.match((await preview(root, key)).boards[1].error!, /map.html/);
  await rm(file);
  await symlink(join(folder, "first.html"), file);
  const view = await preview(root, key);
  assert.ok(view.boards[0].html);
  assert.equal(view.boards[1].html, null);
  assert.ok(view.boards[1].error);
});

test("a drag survives reopening and a competing stale drag cannot overwrite it", async (t) => {
  const { moveBoard } = await import("../server/store");
  const root = await workspace(t),
    key = await initialize(root, "Trip");
  await publish(root, key, page);
  const { revision } = await preview(root, key);
  const results = await Promise.allSettled([
    moveBoard(root, key, "first", revision, { x: -80, y: 140 }),
    moveBoard(root, key, "first", revision, { x: 100, y: 0 }),
  ]);
  assert.deepEqual(
    results.map((r) => r.status),
    ["fulfilled", "rejected"],
  );
  const { boards } = await preview(root, key);
  assert.equal(boards[0].x, -80);
  assert.equal(boards[0].y, 140);
  await assert.rejects(moveBoard(root, key, "first", revision, { x: 7, y: 8 }));
});

test("a new screen can use the id first even when the initial screen owns first.html", async (t) => {
  const root = await workspace(t);
  const key = await initialize(root, "Travel");
  const trips = { id: "trips", title: "Trips", width: 960, height: 720 };
  await publish(root, key, page, "Travel", trips);
  await publish(root, key, page.replace("Upcoming trips", "First stop"), "Travel", {
    ...trips,
    id: "first",
  });
  const { boards } = await preview(root, key);
  assert.equal(boards[0].html, page);
  assert.match(boards[1].html!, /First stop/);
});

test("interactive policy is enforced on import, disk refresh and publish without weakening static validation", async (t) => {
  const root = await workspace(t);
  const key = await initialize(root, "Script test");
  const board = {
    id: "workspace",
    title: "Workspace",
    mode: "interactive" as const,
    width: 1600,
    height: 960,
  };
  const content = (body: string) => page.replace("Upcoming trips", body);
  const html = content("<style>main{color:blue}</style><script>let n=1;</script>");
  await publish(root, key, html, "Lisbon", board);
  const first = (await preview(root, key)).boards[0];
  const file = join(root, "artifacts/designs", key, first.file);
  assert.equal(first.html, html);
  for (const blocked of [
    '<script src="other.js"></script>',
    '<script src="data:image/png;base64,YQ=="></script>',
    '<link rel="stylesheet" href="other.css">',
    "<iframe></iframe>",
    "<form></form>",
    '<button formaction="/submit">Submit</button>',
    '<base href="/">',
    '<a href="#fragment">jump</a>',
    '<meta http-equiv="refresh" content="0">',
    '<div onclick="test()"></div>',
    '<svg><script href="#test"/></svg>',
    String.raw`<style>@\69mport 'remote.css';</style>`,
    '<style>@import "other.css";</style>',
    "<style>body{background:url(/img)}</style>",
  ]) {
    await assert.rejects(
      publish(root, key, content(blocked), undefined, board, first.sourceRevision),
      blocked,
    );
    await writeFile(file, content(blocked));
    assert.equal((await preview(root, key)).boards[0].html, null, blocked);
    await writeFile(file, html);
  }
  const manifest = join(root, "artifacts/designs", key, "design.json");
  const saved = JSON.parse(await readFile(manifest, "utf8"));
  delete saved.boards[0].mode;
  await writeFile(manifest, JSON.stringify(saved));
  assert.equal((await preview(root, key)).boards[0].html, null);
  saved.boards[0].mode = "bogus";
  await writeFile(manifest, JSON.stringify(saved));
  await assert.rejects(preview(root, key));
});
test("Lisbon fixture is one self-contained interactive workspace with mapped IDs", async () => {
  const file = JSON.parse(await readFile("fixtures/lisbon/design.json", "utf8"));
  const { manifestSchema } = await import("../shared/design");
  const { validateBoard } = await import("../server/board");
  const { boards } = manifestSchema.parse(file);
  assert.deepEqual(
    boards.map((b) => [b.id, b.mode]),
    [["workspace", "interactive"]],
  );
  const html = await readFile("fixtures/lisbon/" + boards[0].file, "utf8");
  assert.doesNotMatch(
    html,
    /data-dc-id|dataset\.dcId|localStorage|sessionStorage|https?:\/\/|fetch\s*\(/,
  );
  assert.match(html, /data-art-id="workspace"/);
  assert.match(html, /dataset\.artId/);
  assert.throws(() => validateBoard(html));
  validateBoard(html, new Set(), undefined, boards[0].mode);
});

test("interactive rejections identify the blocked element", async () => {
  const { validateBoard } = await import("../server/board");
  for (const tag of ["iframe", "form", "base", "link", "object", "embed"]) {
    assert.throws(
      () =>
        validateBoard(
          page.replace("Upcoming trips", "<" + tag + "></" + tag + ">"),
          undefined,
          undefined,
          "interactive",
        ),
      new RegExp("<" + tag + ">"),
    );
  }
});

test("CSS cannot load resources through escapes or image sets on static or interactive pages", async () => {
  const { validateBoard } = await import("../server/board");
  for (const mode of ["static", "interactive"] as const) {
    for (const css of [
      String.raw`@\69mport "outside.css"`,
      String.raw`p{background:u\72l(other)}`,
      'p{background:image-set("other" 1x)}',
      'p{background:-webkit-image-set("other" 1x)}',
      String.raw`@font-face{src:\75rl(other)}`,
      String.raw`p{background:\75 rl(other)}`,
      String.raw`p{background:\000055RL(other)}`,
      "p{background:\\75\r\nrl(other)}",
      String.raw`p{background:url\28 other)}`,
      String.raw`p{background:\75\72\6c("other")}`,
      String.raw`p{background:url(java\73 cript:run)}`,
      String.raw`p{background:url(\"#other)}`,
      String.raw`p{background:\75 rl(\"#other)}`,
      String.raw`p{background:\75 rl(\27 #other)}`,
      String.raw`p{background:url(\#other)}`,
      String.raw`p{background:image-\73 et("other" 1x)}`,
      String.raw`\@import "outside.css"`,
      String.raw`@impor\74 "outside.css"`,
      String.raw`.a\"{color:red}p{background:url(other)}.b\"{color:red}`,
      String.raw`p{content:"\"";background:url(other)}`,
      String.raw`/*\*/p{background:url(other)}`,
    ]) {
      assert.throws(
        () =>
          validateBoard(
            page.replace("Upcoming trips", "<style>" + css + "</style>"),
            undefined,
            undefined,
            mode,
          ),
        css,
      );
    }
    for (const css of [String.raw`p{background:\7<!-- -->5 rl(other)}`, "p{background:u<!-- -->rl(other)}"])
      assert.throws(
        () =>
          validateBoard(
            page.replace("Upcoming trips", "<svg><style>" + css + "</style></svg>"),
            undefined,
            undefined,
            mode,
          ),
        css,
      );
    assert.throws(() =>
      validateBoard(
        page.replace("Upcoming trips", String.raw`<p style="background:u\72l(other)">X</p>`),
        undefined,
        undefined,
        mode,
      ),
    );
    assert.doesNotThrow(() =>
      validateBoard(
        page.replace("Upcoming trips", '<svg><path fill="url(#paint)"/></svg>'),
        undefined,
        undefined,
        mode,
      ),
    );
  }
});

test("escaped class names, as Tailwind writes them, pass on both kinds of board", async () => {
  const { validateBoard } = await import("../server/board");
  const css = String.raw`.py-2\.5{padding:10px}.w-1\/2{width:50%}.hover\:bg-\[\#fff\]:hover{background:#fff}
    .h-\[calc\(100\%-1px\)\]{height:calc(100% - 1px)}.\32xl\:p-4{padding:1rem}.\!m-0{margin:0!important}
    .before\:content-\[\'\'\]::before{content:'\201C'}.fill{fill:url(#paint)}`;
  for (const mode of ["static", "interactive"] as const)
    validateBoard(page.replace("Upcoming trips", "<style>" + css + "</style>"), undefined, undefined, mode);
});

test("Inspect edits only source-backed elements and preserves inline logic", async (t) => {
  const { edit } = await import("../server/store");
  const root = await workspace(t),
    key = await initialize(root, "Inspect");
  const board = {
    id: "workspace",
    title: "Demo",
    mode: "interactive" as const,
    width: 800,
    height: 600,
  };
  const html =
    '<html><body><h1 data-art-id="title">Lisbon</h1><script>const extra=\'<p data-art-id="late">New</p>\'</script></body></html>';
  await publish(root, key, html, "Demo", board);
  const original = await preview(root, key);
  assert.ok("sourceIds" in original.boards[0]);
  assert.deepEqual(original.boards[0].sourceIds, ["title"]);
  const { storePoster, loadPoster } = await import("../server/posters");
  const captured = {
    html: html.replace(/<script>.*<\/script>/, '<p data-art-id="late">New</p>'),
    width: 800,
    height: 600,
  };
  await storePoster(root, key, board.id, original.boards[0].sourceRevision!, captured);
  await assert.rejects(
    edit(root, key, original.revision, {
      kind: "move",
      board: board.id,
      element: "late",
      x: 1,
      y: 1,
    }),
  );
  await edit(root, key, original.revision, {
    kind: "text",
    board: board.id,
    element: "title",
    text: "Porto",
  });
  const next = await preview(root, key);
  assert.equal(next.boards[0].html, html.replace("Lisbon", "Porto"));
  await edit(root, key, next.revision, {
    kind: "move",
    board: board.id,
    element: "title",
    x: 2,
    y: 9,
  });
  assert.match((await preview(root, key)).boards[0].html!, /translate: 2px 9px/);
  const moved = await loadPoster(root, key, board.id);
  assert.match(moved!.html, /translate: 2px 9px/);
  const history = async (kind: "undo" | "redo") => {
    await edit(root, key, (await preview(root, key)).revision, { kind });
    return loadPoster(root, key, board.id);
  };
  assert.equal((await history("undo"))?.html, captured.html.replace("Lisbon", "Porto"));
  assert.deepEqual(await history("undo"), captured);
  await history("redo");
  assert.deepEqual(await history("redo"), moved);
});

test("a hand edit that outgrows the snapshot limit still saves the source and hides the obsolete still", async (t) => {
  const { edit } = await import("../server/store");
  const { loadPoster, storePoster } = await import("../server/posters");
  const root = await workspace(t),
    key = await initialize(root, "Growth");
  const screen = {
    title: "Growth",
    id: "demo",
    mode: "interactive" as const,
    width: 800,
    height: 600,
  };
  await publish(root, key, page, "Growth", screen);
  const base = await preview(root, key);
  await storePoster(root, key, "demo", base.boards[0].sourceRevision!, {
    html: page.replace("</body>", "x".repeat(255900) + "</body>"),
    width: 800,
    height: 600,
  });
  await edit(root, key, base.revision, {
    kind: "text",
    board: "demo",
    element: "trips",
    text: "Y".repeat(100),
  });
  assert.match((await preview(root, key)).boards[0].html!, /Y{100}/);
  assert.equal(await loadPoster(root, key, "demo"), null);
});
