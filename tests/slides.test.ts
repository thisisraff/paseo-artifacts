import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { initialize, publish, preview, edit } from "../server/store";
import { followHeading } from "../server/html-patch";
import { manifestSchema } from "../shared/design";
import { gallery } from "../server/gallery";
import { archive, archived } from "../server/revisions";

const html = '<html><body><main data-art-id="answer">42</main></body></html>';
const screen = (id: string) => ({ id, title: id, width: 1920, height: 1080 });
const make = async () => {
  const root = await mkdtemp(join(home, "deck-"));
  const key = await initialize(root, "Field notes", root, undefined, "deck");
  const dir = join(root, "artifacts/designs", key);
  return {
    root,
    key,
    dir,
    view: () => preview(root, key),
    show: (id: string) => publish(root, key, html, undefined, screen(id)),
  };
};

test("a slide titled after its heading follows it through patches, hand edits and undo; another title stays", async () => {
  const { root, key, view } = await make();
  const page = (heading: string) =>
    `<html><body><h2 data-art-id="kicker">Plan</h2><h1 data-art-id="title">${heading}</h1></body></html>`;
  const add = (id: string, title: string, heading: string) =>
    publish(root, key, page(heading), undefined, { ...screen(id), title });
  await add("demand", "Weekend demand & fares", "Weekend <em>demand</em><br>&amp; fares");
  await add("route", "Route", "Two stops, one coast");
  const titles = async () => (await view()).boards.map((b) => b.title);
  const patch = async (at: number, find: string, replace: string) => {
    const { id, sourceRevision } = (await view()).boards[at];
    const change = { design: key, id, baseRevision: sourceRevision!, ops: [{ find, replace }] };
    await publish(root, key, change, undefined, undefined, undefined, root, undefined, replace);
  };
  await patch(0, "Weekend <em>demand</em><br>&amp; fares", "Saturday <b>sells</b> out");
  await patch(1, "Two stops", "Three stops");
  assert.deepEqual(await titles(), ["Saturday sells out", "Route"]);
  await patch(0, "Plan", "Outlook");
  assert.deepEqual(await titles(), ["Saturday sells out", "Route"], "another heading changed");
  for (let i = 0; i < 3; i++) await edit(root, key, (await view()).revision, { kind: "undo" });
  assert.deepEqual(await titles(), ["Weekend demand & fares", "Route"]);
  await edit(root, key, (await view()).revision, { kind: "redo" });
  assert.deepEqual(await titles(), ["Saturday sells out", "Route"]);
  await edit(root, key, (await view()).revision, { kind: "text", board: "route", element: "title", text: "Route" });
  await edit(root, key, (await view()).revision, { kind: "text", board: "route", element: "title", text: "New route" });
  assert.deepEqual(await titles(), ["Saturday sells out", "New route"]);
  await edit(root, key, (await view()).revision, { kind: "text", board: "route", element: "title", text: " " });
  assert.deepEqual(await titles(), ["Saturday sells out", "New route"], "an empty heading keeps the title");
  // A full render names its slide itself.
  const { sourceRevision } = (await view()).boards[0];
  await publish(root, key, page("Sunday too"), undefined, { ...screen("demand"), title: "Weekend" }, sourceRevision);
  assert.deepEqual(await titles(), ["Weekend", "New route"]);
});

test("a slide keeps its title while headings without IDs change around its own", () => {
  const follow = (before: string, after: string) => followHeading("Plan", before, after);
  const own = "<h1>Plan</h1>";
  assert.equal(follow(own, "<h2>Northwind</h2>" + own), "Plan", "added above");
  assert.equal(follow("<h2>Northwind</h2>" + own + "<h3>Costs</h3>", own + "<h3>Costs</h3>"), "Plan", "removed above");
  assert.equal(follow(own + "<h2>Costs</h2>", "<h2>Costs</h2>" + own), "Plan", "reordered");
  assert.equal(follow(own + "<h2>Costs</h2>", "<h2>Costs</h2>"), "Plan", "its own removed");
  assert.equal(follow(own + "<h2>Costs</h2>", "<h1>Goals</h1><h2>Costs</h2>"), "Goals", "its own edited");
  assert.equal(follow(own + "<h2>Costs</h2>", "<h2>Costs</h2><h2>Notes</h2>"), "Plan", "its own removed, another added");
  assert.equal(follow("<h1>plan</h1>", "<h1>PLAN</h1>"), "PLAN", "only its case edited");
});

test("decks are explicit, one size and listed once as designs even after archive", async () => {
  const { root, key, show, view } = await make();
  const plain = await initialize(root, "Widescreen");
  await publish(root, plain, html, undefined, screen("first"));
  const ordinary = await preview(root, plain);
  assert.equal(ordinary.kind, undefined);
  await assert.rejects(
    edit(root, plain, ordinary.revision, {
      kind: "slide",
      board: "first",
      change: { op: "notes", text: "No deck" },
    }),
    /existing slide/,
  );
  assert.equal((await view()).kind, "deck");
  assert.equal((await view()).boards[0].width, 1920);
  await assert.rejects(
    publish(root, key, html, undefined, { ...screen("bad"), height: 800 }),
    /16:9/,
  );
  await show("intro");
  await assert.rejects(
    publish(root, key, html, undefined, { ...screen("next"), width: 1280, height: 720 }),
    /1920/,
  );
  await show("finish");
  const cards = await gallery(root, root);
  assert.equal(cards.length, 2);
  assert.equal(cards.find((c) => c.key === plain)?.kind, undefined);
  assert.equal(cards.find((c) => c.key === key)?.kind, "deck");
  assert.equal(cards.find((c) => c.key === key)?.boards, 2);
  await archive(root, root, "Home");
  assert.equal((await archived(root)).filter((c) => c.kind === "deck").length, 1);
});

test("slide 101 is refused before publication and ordinary designs still stop at 24", async () => {
  const { root, key, dir, show } = await make();
  await show("intro");
  const path = join(dir, "design.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  for (let i = 2; i <= 100; i++) {
    const id = "s" + i;
    manifest.boards.push({ ...screen(id), file: id + ".html" });
    await writeFile(join(dir, id + ".html"), html);
  }
  assert.ok(manifestSchema.safeParse(manifest).success);
  assert.ok(
    !manifestSchema.safeParse({
      ...manifest,
      kind: undefined,
      boards: manifest.boards.slice(0, 25),
    }).success,
  );
  assert.ok(
    manifestSchema.safeParse({ ...manifest, kind: undefined, boards: manifest.boards.slice(0, 24) })
      .success,
  );
  const raw = JSON.stringify(manifest);
  await writeFile(path, raw);
  await assert.rejects(publish(root, key, html, undefined, screen("extra")), /100 slides/);
  assert.equal(await readFile(path, "utf8"), raw);
  await assert.rejects(readFile(join(dir, "extra.html")), { code: "ENOENT" });
});
