import { home } from "./home";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AgentToolDefinition, PluginServerContext } from "@getpaseo/plugin/server";
import { formatSchema } from "../shared/library";
import { registerCreation } from "../server/creation";
import { guarded, noteCreated, noteRead } from "../server/guarded";
import { createDesign, edit, InvalidChanges, preview, publish, reviseDesign, type DesignChange } from "../server/store";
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

test("a failed element read shows no notes or order, so it doesn't count as reading them", async (t) => {
  const d = await deck(t);
  const hooks: Record<string, Function> = {};
  registerCreation({
    addHook: (name: string, hook: Function) => ((hooks[name] = hook), () => {}),
    handle() {},
  } as unknown as PluginServerContext);
  const target = { workspaceId: "studio", agentId: "chat", key: d.key, rootId: createHash("sha256").update(d.root).digest("hex") };
  const agent = { id: "chat", workspaceId: "studio", metadata: { "paseo-artifacts.enabled": true, "paseo-artifacts.format": "slides", "paseo-artifacts.attached": target } };
  const workspace = { directory: d.root, projectId: d.root, name: "Studio", refresh: async () => ({}), current: () => ({}) };
  const { tools } = await hooks["agent.open.before"]({
    request: { agentId: "chat", purpose: "interactive", workspaceId: "studio", metadata: agent.metadata, tools: [], capabilities: { tools: true, disabledTools: [] } },
  }) as { tools: AgentToolDefinition[] };
  const call = async (name: string, input: object) => {
    const tool = tools.find((tool) => tool.name === "paseo_artifacts_" + name)!;
    return tool.execute(tool.input.parse(input), { agent, paseo: { workspaces: { ref: () => workspace } } } as unknown as Parameters<typeof tool.execute>[1]);
  };
  const patch = async (op: object) =>
    call("patch", { design: d.key, id: "a", baseRevision: (await d.now()).revision, ops: [op] });
  const notes = { op: "notes", text: "Agent" };
  const move = { op: "moveSlide", to: 1 };
  const change = async (change: { op: "notes"; text: string } | { op: "moveSlide"; to: number }) =>
    edit(d.root, d.key, (await d.now()).revision, { kind: "slide", board: "a", change });
  await change({ op: "notes", text: "Mine" });
  await change({ op: "moveSlide", to: 2 });

  const failed = await call("read", { id: "a", element: "missing" });
  assert.ok(failed.isError);
  assert.match(failed.text!, /No source element/);
  assert.doesNotMatch(failed.text!, /Mine/);
  const results = [await patch(notes), await patch(move)];
  assert.deepEqual(results.map(({ text }) => /read-first/.test(text!)), [true, true]);
  assert.equal((await d.now()).boards.find(({ id }) => id === "a")!.notes, "Mine");
  assert.deepEqual(await d.ids(), ["b", "a"]);

  const { text } = await call("read", { id: "a", element: "title" });
  assert.equal(JSON.parse(text!).notes, "Mine");
  for (const op of [notes, move]) {
    const saved = await patch(op);
    assert.ok(!saved.isError, saved.text);
  }
});

// Render and patch compare only the screen they write, so someone else's edit can land inside the save.
const size = { width: 1920, height: 1080 };
const saves = {
  patch: { changes: [{ op: "replace", screen: "a", find: ">a<", replace: ">A<" }] },
  render: { changes: [{ op: "screen", id: "a", title: "Slide a", ...size, html: page("A") }] },
  "render of a new slide": { changes: [{ op: "screen", ...slide("c"), ...size }] },
} satisfies Record<string, { changes: Change[] }>;
type Deck = Awaited<ReturnType<typeof deck>>;
async function saveBoard(d: Deck, name: keyof typeof saves, meanwhile = async () => {}) {
  const { changes } = saves[name];
  const [change] = changes;
  const base = (await d.now()).boards.find(({ id }) => id === "a")!.sourceRevision;
  await guarded("chat", { root: d.root, project: d.root }, format, d.key, undefined, changes, async () => {
    await meanwhile();
    if (change.op === "replace")
      return publish(d.root, d.key, { design: d.key, id: "a", baseRevision: base!, ops: [{ find: change.find, replace: change.replace }] });
    const { op: _, html, ...screen } = change;
    return publish(d.root, d.key, html, undefined, screen, screen.id === "a" ? base : undefined);
  });
}
const edits = {
  screen: { user: { op: "replace", screen: "b", find: ">b<", replace: ">Mine<" }, agent: { op: "screen", id: "b", title: "Slide b", html: page("Agent") }, read: { screen: "b" } },
  notes: { user: { op: "notes", screen: "b", text: "Mine" }, agent: { op: "notes", screen: "b", text: "Agent" }, read: {} },
  "cleared notes": { user: { op: "notes", screen: "b", text: "" }, agent: { op: "notes", screen: "b", text: "Agent" }, read: {} },
  order: { user: { op: "move", screen: "b", to: 1 }, agent: { op: "move", screen: "b", to: 2 }, read: {} },
} satisfies Record<string, { user: DesignChange; agent: DesignChange; read: object }>;
for (const name of Object.keys(saves) as (keyof typeof saves)[]) {
  for (const [what, { user, agent, read }] of Object.entries(edits))
    test(`${what} that someone changed during a ${name} needs a read first`, async (t) => {
      const d = await deck(t);
      await saveBoard(d, name, async () => {
        await reviseDesign(d.root, d.key, d.root, (await d.now()).revision, [user], { batch: "user" });
      });
      const { revision } = await d.now();
      await assert.rejects(d.change(agent), refused("read-first"));
      assert.equal((await d.now()).revision, revision);
      await noteRead("chat", { root: d.root, project: d.root }, format, d.key, (await adapters.design.read({ root: d.root, project: d.root }, d.key, read)).saw);
      await d.change(agent);
    });
  test(`a ${name} on its own forgets nothing the chat knew`, async (t) => {
    const d = await deck(t);
    await saveBoard(d, name);
    for (const { agent } of Object.values(edits)) await d.change(agent);
    await d.change({ op: "screen", id: "a", title: "Slide a", html: page("again") });
    if (name === "render of a new slide") await d.change({ op: "notes", screen: "c", text: "Agent" });
  });
}
