import { home } from "./home";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtemp, rm, readFile, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import * as store from "../server/store";
const html =
  '<html><body><!-- <p data-art-id="title"> --> <p data-art-id="title" style="color:red">Rain &amp; sun</p><svg data-art-id="logo"></svg><section data-art-id="section"><b>Bold</b></section></body></html>';
async function setup(t: TestContext) {
  const root = await mkdtemp(join(home, "travel-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const key = await store.initialize(root, "Travel");
  await store.publish(root, key, html);
  const dir = join(root, "artifacts/designs", key);
  const view = () => store.preview(root, key);
  const file = join(dir, "first.html");
  return { key, root, dir, file, view };
}
test("source patches target one stable ID, escape text and preserve unrelated bytes", async (t) => {
  const { key, root, file, view } = await setup(t);
  const target = { board: "first", element: "title" };
  await store.edit(root, key, (await view()).revision, {
    ...target,
    kind: "text",
    text: "A < B & C",
  });
  assert.equal(await readFile(file, "utf8"), html.replace("Rain &amp; sun", "A &lt; B &amp; C"));
  await store.edit(root, key, (await view()).revision, { ...target, kind: "move", x: -15, y: 6 });
  assert.match(await readFile(file, "utf8"), /color:red; translate: -15px 6px/);
  for (const element of ["logo", "section", "missing"])
    await assert.rejects(
      store.edit(root, key, (await view()).revision, {
        ...target,
        element,
        kind: "text",
        text: "Lost",
      }),
    );
});

test("all writes log content-addressed files, controls and undo survive reopening, external edits win", async (t) => {
  const { root, key, view, file, dir } = await setup(t);
  const first = await view();
  const action = { kind: "text" as const, board: "first", element: "title", text: "New" };
  await store.edit(root, key, first.revision, action);
  await assert.rejects(store.edit(root, key, first.revision, action), store.ChangedDesign);
  const current = await view();
  const values = { accent: "#1B9A77", spacing: 22 };
  await store.edit(root, key, current.revision, { kind: "controls", values });
  assert.deepEqual((await view()).controls, values);
  await store.edit(root, key, (await view()).revision, { kind: "undo" });
  assert.equal((await view()).revision, current.revision);
  await store.edit(root, key, (await view()).revision, { kind: "redo" });
  assert.deepEqual((await view()).controls, values);
  const manifest = JSON.parse(await readFile(join(dir, "design.json"), "utf8"));
  const history = join(
    home,
    "plugin-data/paseo-artifacts",
    store.sourceRevision(root),
    manifest.artifactId,
  );
  const log = JSON.parse(await readFile(join(history, "log.json"), "utf8"));
  assert.deepEqual(
    log.entries.map((e: { kind: string }) => e.kind),
    ["create", "agent", "text", "controls", "undo", "redo"],
  );
  assert.equal(log.entries[2].after, log.entries[4].after);
  for (const id of await readdir(join(history, "objects")))
    assert.equal(id, store.sourceRevision(await readFile(join(history, "objects", id), "utf8")));
  assert.equal(
    (await readdir(history)).some((f) => f.startsWith(".tmp")),
    false,
  );
  await writeFile(file, html.replace("Rain", "External"));
  await assert.rejects(
    store.edit(root, key, (await view()).revision, { kind: "undo" }),
    store.ChangedDesign,
  );
  assert.match(await readFile(file, "utf8"), /External/);
  await store.edit(root, key, (await view()).revision, action);
  await store.edit(root, key, (await view()).revision, { kind: "undo" });
  assert.match(await readFile(file, "utf8"), /External/);
});
test("an invalid revision directory blocks saving before a file changes", async (t) => {
  const { root, key, dir, file, view } = await setup(t);
  const { artifactId } = JSON.parse(await readFile(join(dir, "design.json"), "utf8"));
  const objects = join(
    home,
    "plugin-data/paseo-artifacts",
    store.sourceRevision(root),
    artifactId,
    "objects",
  );
  const { rename } = await import("node:fs/promises");
  await rename(objects, objects + ".hold");
  await writeFile(objects, "blocked");
  await assert.rejects(
    store.edit(root, key, (await view()).revision, {
      kind: "text",
      board: "first",
      element: "title",
      text: "lost",
    }),
  );
  assert.equal(await readFile(file, "utf8"), html);
});

test("one agent turn restores its boards together and refuses a newer manual or disk edit", async (t) => {
  const { root, key, view, file } = await setup(t);
  const second = { id: "map", title: "Map", width: 800, height: 600 };
  await store.publish(root, key, html, undefined, second);
  const before = await view();
  for (const b of before.boards) {
    await store.publish(
      root,
      key,
      html.replace("Rain", "Snow"),
      undefined,
      { ...b, title: b.id },
      b.sourceRevision,
      root,
      undefined,
      "turn",
    );
  }
  const change = await view();
  assert.equal(change.undoAgent, true);
  await store.edit(root, key, change.revision, { kind: "undo" });
  assert.deepEqual(
    (await view()).boards.map((b) => b.html),
    [html, html],
  );
  await store.edit(root, key, (await view()).revision, { kind: "redo" });
  assert.equal((await view()).revision, change.revision);
  await store.edit(root, key, change.revision, {
    kind: "text",
    board: "map",
    element: "title",
    text: "Manual",
  });
  await assert.rejects(
    store.edit(root, key, change.revision, { kind: "undo" }),
    store.ChangedDesign,
  );
  await writeFile(file, html);
  await assert.rejects(
    store.edit(root, key, (await view()).revision, { kind: "undo" }),
    store.ChangedDesign,
  );
});

test("retention bounds history, keeps latest board bytes and removes obsolete objects", async (t) => {
  const { root, key, view, dir } = await setup(t);
  const missing = html.replace("Rain", "Fog");
  await store.publish(root, key, missing, undefined, {
    id: "place",
    title: "Place",
    width: 920,
    height: 600,
  });
  await rm(join(dir, "place.html"));
  for (let i = 0; i < 105; i++) {
    await store.edit(root, key, (await view()).revision, {
      kind: "text",
      board: "first",
      element: "title",
      text: "heading " + i,
    });
  }
  const { artifactId } = JSON.parse(await readFile(join(dir, "design.json"), "utf8"));
  const path = join(home, "plugin-data/paseo-artifacts", store.sourceRevision(root), artifactId);
  const log = JSON.parse(await readFile(join(path, "log.json"), "utf8"));
  assert.equal(log.entries.length, 100);
  const objects = await readdir(join(path, "objects"));
  assert.ok(!objects.includes(store.sourceRevision(html)));
  assert.ok(objects.includes(store.sourceRevision(missing)));
  assert.equal(log.latest[store.sourceRevision(root)]["place.html"], store.sourceRevision(missing));
  assert.ok(objects.includes(store.sourceRevision(html.replace("Rain &amp; sun", "heading 104"))));
  await store.edit(root, key, (await view()).revision, { kind: "undo" });
  assert.match((await view()).boards[0].html!, /heading 103/);
});
test("a control commit ignores unrelated HTML updates but never clobbers changed controls", async (t) => {
  const { root, key, view, file } = await setup(t);
  const initial = { accent: "#005533", spacing: 20 };
  await store.edit(root, key, (await view()).revision, { kind: "controls", values: initial });
  const { revision } = await view();
  await writeFile(file, html.replace("Rain", "Snow"));
  const action = { kind: "controls" as const, values: { ...initial, spacing: 30 }, base: initial };
  await store.edit(root, key, revision, action);
  await assert.rejects(store.edit(root, key, revision, action), store.ChangedDesign);
  assert.equal((await view()).controls?.spacing, 30);
});

test("a design without saved controls shows its own CSS, and saved ones still apply", async (t) => {
  const { root, key, file, view } = await setup(t);
  const css = "<style>:root{--paper:#fff;--brand:#049;--radius:5px;--card-gap:1.5rem}</style>";
  await writeFile(file, html.replace("<body>", css + "<body>"));
  assert.equal((await view()).controls, null);
  const { frameDocument } = await import("../client/runtime");
  const { fitBoard } = await import("../client/fit-board");
  const page = (await view()).boards[0].html!;
  const drawn = fitBoard({ html: page, width: 800, height: 600 }, 400)!.html.replace(page, "");
  assert.doesNotMatch(drawn, /--/);
  assert.match(frameDocument(page, "first", null), /var controls=null/);
  const controls = { accent: "#556677", spacing: 8 };
  await store.edit(root, key, (await view()).revision, { kind: "controls", values: controls });
  assert.deepEqual((await view()).controls, controls);
  const script = frameDocument(page, "first", controls).split("</script>")[0];
  assert.match(script, /--brand/);
  assert.match(script, /--card-gap/);
  assert.doesNotMatch(script, /--radius/);
  await store.edit(root, key, (await view()).revision, { kind: "undo" });
  assert.equal((await view()).controls, null);
});
test("an agent's new value for a controlled variable replaces the saved one, and Undo brings it back", async (t) => {
  const { root, key, view } = await setup(t);
  const page = html.replace("<body>", "<style>:root{--accent:#112233;--spacing:12px}</style><body>");
  const size = { id: "first", title: "First", width: 900, height: 720 };
  const render = async (next: string, batch: string) =>
    store.publish(root, key, next, undefined, size, (await view()).boards[0].sourceRevision!, root, undefined, batch);
  await render(page, "one");
  const saved = { accent: "#aa0000", spacing: 30 };
  await store.edit(root, key, (await view()).revision, { kind: "controls", values: saved });
  // Another change to the page keeps what was saved.
  await render(page.replace("Rain", "Snow"), "two");
  assert.deepEqual((await view()).controls, saved);
  await render(page.replace("#112233", "#00aa55"), "three");
  assert.deepEqual((await view()).controls, { accent: "#00aa55", spacing: 30 });
  await store.edit(root, key, (await view()).revision, { kind: "undo" });
  assert.deepEqual((await view()).controls, saved);
  // The tool of ordinary chats saves another way.
  const revise = async (changes: store.DesignChange[], batch: string) =>
    store.reviseDesign(root, key, root, (await view()).revision, changes, { batch });
  await revise([{ op: "replace", screen: "first", find: "--spacing:12px", replace: "--spacing:0px" }], "four");
  assert.deepEqual((await view()).controls, { accent: "#aa0000", spacing: 0 });
  // A color the studio can't read has no effect, but the next readable one does.
  await revise([{ op: "replace", screen: "first", find: "#112233", replace: "oklch(0.6 0.2 30)" }], "color");
  assert.equal((await view()).controls!.accent, "#aa0000");
  await revise([{ op: "replace", screen: "first", find: "oklch(0.6 0.2 30)", replace: "#00ff00" }], "hex");
  assert.deepEqual((await view()).controls, { accent: "#00ff00", spacing: 0 });
  // Saved controls never reach a screen that runs scripts, so its CSS doesn't change them.
  const { controls } = await view();
  await revise([{ op: "screen", id: "live", title: "Live", mode: "interactive", html: page }], "five");
  await revise([{ op: "replace", screen: "live", find: "#112233", replace: "#00ff00" }], "six");
  assert.deepEqual((await view()).controls, controls);
});
test("text draft is based on its own HTML and survives a different board's revision", async (t) => {
  const { root, key, view, file } = await setup(t);
  const before = await view();
  const action = {
    kind: "text" as const,
    board: "first",
    element: "title",
    text: "Hand",
    base: before.boards[0].sourceRevision!,
  };
  await store.publish(root, key, html, undefined, {
    id: "elsewhere",
    title: "Elsewhere",
    width: 900,
    height: 720,
  });
  await store.edit(root, key, before.revision, action);
  assert.match(await readFile(file, "utf8"), /Hand/);
  await assert.rejects(store.edit(root, key, before.revision, action), store.ChangedDesign);
});
