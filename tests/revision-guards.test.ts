import { home } from "./home";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { formatSchema } from "../shared/library";
import { guarded, noteCreated, noteRead } from "../server/guarded";
import { createDesign, edit, InvalidChanges, preview, reviseDesign, type DesignChange } from "../server/store";
import { adapters, type Change } from "../server/submission-formats";

assert.ok(home);
const format = formatSchema.enum.design;
const page = (name: string) => `<!doctype html><html><body><h1 data-art-id="title">${name}</h1></body></html>`;
const slide = (id: string) => ({ id, title: "Slide " + id, notes: "Say " + id, html: page(id) });

// A deck of slides a and b, made by one chat that revises it through the guard of the agent tools.
async function deck(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "revision-guards-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const place = { root, project: root };
  const { key, revision } = await createDesign(root, root, "test", { title: "Pitch", owner: "chat", kind: "deck", screens: [slide("a"), slide("b")] });
  await noteCreated("chat", place, format, key, revision);
  const now = () => preview(root, key);
  let batch = 0;
  return {
    root, key, now,
    ids: async () => (await now()).boards.map(({ id }) => id),
    file: async (id: string) => join(root, "artifacts/designs", key, (await now()).boards.find((board) => board.id === id)!.file),
    look: async () => noteRead("chat", place, format, key, (await adapters.design.read(place, key, {})).saw),
    change: async (...changes: Change[]) => {
      const { revision } = await now();
      return guarded("chat", place, format, key, revision, changes, async () => ({
        revision: await reviseDesign(root, key, root, revision, changes as DesignChange[], { batch: "batch " + ++batch }),
      }));
    },
  };
}
const refused = (code: string) => (error: unknown) => {
  assert.ok(error instanceof InvalidChanges, String(error));
  assert.deepEqual(error.problems.map((problem) => problem.code), [code]);
  return true;
};

for (const [state, spoil] of [
  ["missing", (file: string) => rm(file)],
  ["invalid", (file: string) => writeFile(file, page("a").replace("</h1>", "</h1><script>1</script>"))],
] as const)
  test(`notes someone changed need a read first, also on a slide whose HTML is ${state}`, async (t) => {
    const d = await deck(t);
    await edit(d.root, d.key, (await d.now()).revision, { kind: "slide", board: "a", change: { op: "notes", text: "Mine" } });
    await spoil(await d.file("a"));
    const notes = { op: "notes", screen: "a", text: "Agent" } as const;
    await assert.rejects(d.change(notes), refused("read-first"));
    await assert.rejects(d.change({ op: "screen", ...slide("a") }), refused("read-first"));
    assert.equal((await d.now()).boards[0].notes, "Mine");
    // A replacement without notes keeps them, so it needs no read. A missing file can't be replaced at all.
    if (state === "invalid") {
      const { notes: _, ...repaired } = slide("a");
      await d.change({ op: "screen", ...repaired });
      assert.equal((await d.now()).boards[0].notes, "Mine");
      await spoil(await d.file("a"));
    }
    await d.look();
    await d.change(notes);
    assert.equal((await d.now()).boards[0].notes, "Agent");
  });

test("adding a slide and moving another take two calls, so the move can be undone", async (t) => {
  const d = await deck(t);
  const add = { op: "screen", ...slide("c") } as const;
  const move = { op: "move", screen: "b", to: 1 } as const;
  for (const both of [[add, move], [move, add]]) await assert.rejects(d.change(...both), refused("two-calls"));
  assert.deepEqual(await d.ids(), ["a", "b"]);
  // A new slide may get its place in the same call.
  await d.change(add, { op: "move", screen: "c", to: 1 });
  assert.deepEqual(await d.ids(), ["c", "a", "b"]);
  await d.change({ op: "move", screen: "b", to: 1 });
  assert.deepEqual(await d.ids(), ["b", "c", "a"]);
  assert.equal((await d.now()).undo, true);
});
