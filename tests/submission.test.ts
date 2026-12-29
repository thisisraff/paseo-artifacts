import { home } from "./home";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { z } from "zod";
import type { PluginRpcContract } from "@getpaseo/plugin";
import type { AgentToolDefinition, PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { formatSchema } from "../shared/library";
import { publish } from "../server/store";

assert.ok(home);
const create = "paseo_artifacts_create";
const inspect = "paseo_artifacts_inspect";
const revise = "paseo_artifacts_revise";
const format = formatSchema.enum.design;
const page = (name: string, extra = "") =>
  `<!doctype html><html><body><main data-art-id="root"><h1 data-art-id="title">${name}</h1>${extra}</main></body></html>`;
const screen = (id: string, html = page(id)) => ({ id, title: "Concept " + id, width: 800, height: 600, html });

// An ordinary workspace chat: no Artifacts metadata, and any reload is a failure.
async function chat(t: TestContext, { automatic = true, metadata = {} }: { automatic?: boolean; metadata?: object } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "submission-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const hooks: Record<string, Function> = {};
  const handlers: Record<string, Function> = {};
  const settings = { automatic };
  const agent = {
    id: "chat-" + directory.slice(-6),
    workspaceId: "studio",
    status: "running",
    metadata: { ...metadata } as Record<string, unknown>,
    lastUserMessageAt: "2026-12-22T10:00:00Z",
    current: () => agent,
    refresh: async () => ({ agent }),
    reload: async () => assert.fail("An ordinary chat must not reload."),
    setMetadata: async (value: object) => Object.assign(agent.metadata, value),
  };
  const workspace = { directory, projectId: directory, name: "Studio", current: () => ({}), refresh: async () => ({}) };
  const paseo = { workspaces: { ref: () => workspace }, agents: { ref: () => agent } };
  const install = () =>
    contribute({
      addHook(name: string, handler: Function) {
        hooks[name] = handler;
        return () => {};
      },
      handle(contract: PluginRpcContract, handler: Function) {
        handlers[contract.name] = async (input: unknown) =>
          contract.output.parse(await handler(contract.input.parse(input), { paseo }));
      },
      registerSettings: () => ({ read: async () => ({ status: "ready", values: settings }) }),
    } as unknown as PluginServerContext);
  install();
  const open = async (extra: object = {}) =>
    hooks["agent.open.before"]({
      request: {
        agentId: agent.id, purpose: "interactive", workspaceId: "studio", cwd: directory, metadata: agent.metadata,
        tools: [], capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true }, ...extra,
      },
    });
  let session = await open();
  const call = async (name: string, input: object) => {
    const tool = (session.tools as AgentToolDefinition[]).find((item) => item.name === name);
    assert.ok(tool, name + " is available");
    const result = await tool.execute(tool.input.parse(input), { agent, paseo } as never);
    return { isError: !!result.isError, ...JSON.parse(result.text!) };
  };
  return {
    agent, call, directory, hooks, handlers, open, settings, session: () => session,
    restart: async () => { install(); session = await open(); },
    rpc: (name: string, input: object) => handlers[name]({ workspaceId: "studio", ...input }),
    designs: () => readdir(join(directory, "artifacts/designs")).catch(() => []),
  };
}
const key = (artifact: string) => artifact.split("/")[1];

test("an ordinary chat creates and reads a design without a job, an attachment or a reload", async (t) => {
  const c = await chat(t);
  const saved = await c.call(create, { request: "logos", format, title: "Logo concepts", screens: [screen("mark"), screen("word")] });
  assert.equal(saved.isError, false);
  assert.equal(saved.status, "saved");
  assert.match(saved.artifact, /^design\/logo-concepts-[a-f0-9]{12}$/);
  assert.deepEqual(saved.screens, ["mark", "word"]);
  assert.match(saved.preview, /^not checked/);
  assert.deepEqual((await c.rpc("artifacts.list", {})).map((item: { title: string }) => item.title), ["Logo concepts"]);
  const shown = await c.rpc("artifacts.preview", { key: key(saved.artifact) });
  assert.equal(shown.status, "ready");
  assert.equal(shown.revision, saved.revision);
  assert.equal(shown.owner, c.agent.id);
  // The chat shows its card, and stays an ordinary chat.
  const { rootId, ...card } = c.agent.metadata["paseo-artifacts.latest"] as Record<string, string>;
  assert.equal(rootId.length, 64);
  assert.deepEqual(card, { card: true, format, agentId: c.agent.id, workspaceId: "studio", key: key(saved.artifact) });
  assert.equal(c.agent.metadata["paseo-artifacts.enabled"], undefined);

  assert.deepEqual((await c.call(inspect, {})).artifacts, [{ artifact: saved.artifact, format, title: "Logo concepts" }]);
  const read = await c.call(inspect, { artifact: saved.artifact });
  assert.equal(read.revision, saved.revision);
  assert.deepEqual(read.screens.map((s: { id: string }) => s.id), ["mark", "word"]);
  assert.equal(read.html, undefined);
  assert.equal((await c.call(inspect, { artifact: saved.artifact, screen: "word" })).html, page("word"));
  assert.equal((await c.call(inspect, { artifact: saved.artifact, screen: "word", element: "title" })).outerHTML, '<h1 data-art-id="title">word</h1>');
});

test("a rejected design saves nothing, names every problem and succeeds once corrected", async (t) => {
  const c = await chat(t);
  // A page that points at a file beside it and uses another tool's element IDs.
  const bad = '<!doctype html><html><body>\n<h1 data-dc-id="t">Mark</h1>\n<img src="logo-1.png" onload="x()">\n</body></html>';
  const input = { request: "logos", format, title: "Logo concepts", screens: [screen("fine"), screen("mark", bad)] };
  const rejected = await c.call(create, input);
  assert.equal(rejected.isError, true);
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.artifact, undefined);
  assert.deepEqual(
    rejected.problems.map((p: { code: string; screen: string; line?: number }) => [p.code, p.screen, p.line]),
    [["external-asset", "mark", 3], ["event-handler", "mark", 3], ["missing-element-ids", "mark", undefined]],
  );
  for (const problem of rejected.problems) assert.ok(problem.problem && problem.fix);
  assert.match(rejected.problems[0].problem, /logo-1\.png/);
  assert.equal(rejected.problems[2].problem, "No element has a data-art-id attribute.");
  assert.match(rejected.problems[2].fix, /data-art-id/);
  assert.deepEqual(await c.designs(), []);

  const saved = await c.call(create, { ...input, screens: [screen("fine"), screen("mark")] });
  assert.equal(saved.status, "saved");
  assert.equal((await c.designs()).length, 1);
});

test("repeating a request finds its artifact, also at once, under a new title and after a restart", async (t) => {
  const c = await chat(t);
  const input = { request: "logos", format, title: "Logo concepts", screens: [screen("mark")] };
  const [first, second] = await Promise.all([c.call(create, input), c.call(create, input)]);
  assert.equal(second.artifact, first.artifact);
  assert.deepEqual([first.repeated, second.repeated], [undefined, true]);
  await c.restart();
  // The person's edit after the first save stays.
  const edited = await c.rpc("artifacts.edit", {
    key: key(first.artifact), revision: first.revision,
    edit: { kind: "text", board: "mark", element: "title", text: "Mine", base: (await c.rpc("artifacts.preview", { key: key(first.artifact) })).boards[0].sourceRevision },
  });
  assert.equal(edited.status, "saved");
  const again = await c.call(create, { ...input, title: "Renamed", screens: [screen("other")] });
  assert.equal(again.artifact, first.artifact);
  assert.equal(again.repeated, true);
  assert.equal(again.title, "Logo concepts");
  assert.notEqual(again.revision, first.revision);
  assert.match(await readFile(join(c.directory, "artifacts/designs", key(first.artifact), "mark.html"), "utf8"), /Mine/);
  assert.equal((await c.designs()).length, 1);
  const other = await c.call(create, { ...input, request: "logos-2" });
  assert.notEqual(other.artifact, first.artifact);
  // Paseo stopped before the design itself was written.
  await rm(join(c.directory, "artifacts/designs", key(other.artifact), "design.json"));
  const stuck = await c.call(create, { ...input, request: "logos-2" });
  assert.equal(stuck.problems[0].code, "interrupted");
});

test("duplicate screens, oversized input and unknown artifacts are explained", async (t) => {
  const c = await chat(t);
  const base = { request: "a", format, title: "A" };
  const twice = await c.call(create, { ...base, screens: [screen("mark"), screen("mark")] });
  assert.deepEqual(twice.problems.map((p: { code: string }) => p.code), ["duplicate-screen"]);
  const large = await c.call(create, { ...base, screens: [screen("mark", page("x".repeat(110_000)))] });
  assert.equal(large.problems[0].code, "too-large");
  assert.deepEqual(await c.designs(), []);
  const saved = await c.call(create, { ...base, screens: [screen("mark")] });
  for (const artifact of [format + "/missing", format + "/../../x", "mark"]) {
    const missing = await c.call(inspect, { artifact });
    assert.equal(missing.problems[0].code, "unknown-artifact");
    assert.ok(missing.problems[0].fix.includes(saved.artifact));
  }
  const noScreen = await c.call(inspect, { artifact: saved.artifact, screen: "nope" });
  assert.equal(noScreen.problems[0].code, "unknown-screen");
  assert.match(noScreen.problems[0].fix, /mark/);
});

test("with automatic creation off, a valid design waits for the person's yes", async (t) => {
  const c = await chat(t, { automatic: false });
  const input = { request: "logos", format, title: "Logo concepts", screens: [screen("mark")] };
  const bad = { ...input, screens: [screen("mark", "<p>")] };
  assert.equal((await c.call(create, bad)).status, "rejected");
  const asked = await c.call(create, input);
  assert.equal(asked.status, "needs-approval");
  assert.equal((await c.call(create, input)).status, "needs-approval");
  assert.deepEqual(await c.designs(), []);
  await c.hooks["agent.turn.after"]({ agent: c.agent, turnId: "one", outcome: { kind: "completed" } }, { paseo: { agents: { ref: () => c.agent } } });
  c.agent.lastUserMessageAt = new Date(Date.now() + 1000).toISOString();
  // A mistake after the yes doesn't use it up.
  assert.equal((await c.call(create, bad)).status, "rejected");
  assert.equal((await c.call(create, input)).status, "saved");
});

test("a formula that can't be read doesn't use up the person's yes", async (t) => {
  const c = await chat(t, { automatic: false });
  const input = (total: string) => ({ request: "b", format: "spreadsheet", title: "Budget", sheets: [{ name: "Costs", rows: [[total]] }] });
  assert.equal((await c.call(create, input("=1+1"))).status, "needs-approval");
  await c.hooks["agent.turn.after"]({ agent: c.agent, turnId: "one", outcome: { kind: "completed" } }, { paseo: { agents: { ref: () => c.agent } } });
  c.agent.lastUserMessageAt = new Date(Date.now() + 1000).toISOString();
  assert.equal((await c.call(create, input("=(1+"))).problems[0].code, "invalid-formula");
  assert.equal((await c.call(create, input("=1+1"))).status, "saved");
});

test("with automatic creation off, importing a spreadsheet waits for the person's yes too", async (t) => {
  const c = await chat(t, { automatic: false });
  const tool = (c.session().tools as AgentToolDefinition[]).find((item) => item.name === "paseo_artifacts_import_spreadsheet")!;
  const workspace = { directory: c.directory, projectId: c.directory, refresh: async () => ({}) };
  const paseo = { workspaces: { ref: () => workspace }, agents: { ref: () => c.agent } };
  const run = async (path: string) => (await tool.execute({ path } as never, { agent: c.agent, paseo } as never)).text!;
  await writeFile(join(c.directory, "trip_expenses.csv"), "Item,Cost\nTram,3\n");
  await writeFile(join(c.directory, "broken.csv"), 'Item,"Cost\n');
  const asked = JSON.parse(await run("trip_expenses.csv"));
  assert.equal(asked.status, "needs-approval");
  assert.match(asked.next, /"trip expenses".*call paseo_artifacts_import_spreadsheet again/);
  assert.deepEqual((await c.call(inspect, {})).artifacts, []);
  await c.hooks["agent.turn.after"]({ agent: c.agent, turnId: "one", outcome: { kind: "completed" } }, { paseo });
  c.agent.lastUserMessageAt = new Date(Date.now() + 1000).toISOString();
  // A file that can't be read doesn't use up the yes.
  assert.match(await run("broken.csv"), /Invalid CSV/);
  assert.equal(JSON.parse(await run("trip_expenses.csv")).title, "trip expenses");
  assert.equal((await c.call(inspect, {})).artifacts.length, 1);
});

test("one yes covers each offered artifact, also when they share a title", async (t) => {
  const c = await chat(t, { automatic: false });
  const document = { request: "plan", format: "document", markdown: "# Launch Plan\n\nWe launch in May." };
  const deck = { request: "deck", format: "slides", title: "Launch Plan", screens: [{ ...screen("intro"), width: 1920, height: 1080 }] };
  for (const input of [document, deck]) assert.equal((await c.call(create, input)).status, "needs-approval");
  await c.hooks["agent.turn.after"]({ agent: c.agent, turnId: "one", outcome: { kind: "completed" } }, { paseo: { agents: { ref: () => c.agent } } });
  c.agent.lastUserMessageAt = new Date(Date.now() + 1000).toISOString();
  // The person may have asked for another title.
  assert.equal((await c.call(create, { ...document, markdown: "# Launch\n\nWe launch in May." })).status, "saved");
  assert.equal((await c.call(create, deck)).status, "saved");
  assert.equal((await c.call(create, { ...deck, request: "third" })).status, "needs-approval");
});

test("offering one request again, also under a new title, still covers one artifact", async (t) => {
  const c = await chat(t, { automatic: false });
  const input = { request: "logos", format, title: "Logo concepts", screens: [screen("mark")] };
  for (const title of ["Logo concepts", "Logo concepts", "Logos"])
    assert.equal((await c.call(create, { ...input, title })).status, "needs-approval");
  await c.hooks["agent.turn.after"]({ agent: c.agent, turnId: "one", outcome: { kind: "completed" } }, { paseo: { agents: { ref: () => c.agent } } });
  c.agent.lastUserMessageAt = new Date(Date.now() + 1000).toISOString();
  assert.equal((await c.call(create, input)).status, "saved");
  assert.equal((await c.call(create, { ...input, request: "other" })).status, "needs-approval");
});

test("one yes covers each offered import, also when the files share a name", async (t) => {
  const c = await chat(t, { automatic: false });
  const tool = (c.session().tools as AgentToolDefinition[]).find((item) => item.name === "paseo_artifacts_import_spreadsheet")!;
  const workspace = { directory: c.directory, projectId: c.directory, refresh: async () => ({}) };
  const paseo = { workspaces: { ref: () => workspace }, agents: { ref: () => c.agent } };
  const run = async (path: string) => JSON.parse((await tool.execute({ path } as never, { agent: c.agent, paseo } as never)).text!);
  for (const folder of ["may", "june"]) {
    await mkdir(join(c.directory, folder));
    await writeFile(join(c.directory, folder, "costs.csv"), "Item,Cost\nTram,3\n");
  }
  for (const path of ["may/costs.csv", "may/costs.csv", "june/costs.csv"]) assert.equal((await run(path)).status, "needs-approval", path);
  await c.hooks["agent.turn.after"]({ agent: c.agent, turnId: "one", outcome: { kind: "completed" } }, { paseo });
  c.agent.lastUserMessageAt = new Date(Date.now() + 1000).toISOString();
  for (const path of ["may/costs.csv", "june/costs.csv"]) assert.equal((await run(path)).title, "costs", path);
  assert.equal((await run("may/costs.csv")).status, "needs-approval");
});

test("only interactive workspace chats get the tools, with one line on when to use them", async (t) => {
  const c = await chat(t);
  const names = (result: { tools?: AgentToolDefinition[] } | undefined) => (result?.tools ?? []).map((tool) => tool.name);
  assert.ok(names(c.session()).includes(create));
  assert.match(c.session().appendSystemPrompt.join("\n"), /paseo_artifacts_create/);
  for (const extra of [
    { background: true }, { purpose: "structured" }, { workspaceId: null },
    { capabilities: { tools: false, disabledTools: [], appendSystemPrompt: true } },
    { capabilities: { tools: true, disabledTools: [create], appendSystemPrompt: true } },
  ])
    assert.ok(!names(await c.open(extra)).includes(create), JSON.stringify(extra));
  const plain = await c.open({ capabilities: { tools: true, disabledTools: [], appendSystemPrompt: false } });
  assert.equal(plain.appendSystemPrompt, undefined);
  assert.match(plain.tools.find((tool: AgentToolDefinition) => tool.name === create).description, /names what to make/);
});

const slides = (...ids: string[]) => ids.map((id) => ({ id, title: "Slide " + id, notes: "Say " + id, html: page(id) }));
const codes = (result: { problems: { code: string }[] }) => result.problems.map((p) => p.code);

test("one ordinary chat makes and revises every format, each by its own ID, without a reload", async (t) => {
  const c = await chat(t);
  const design = await c.call(create, { request: "d", format, title: "Mockup", screens: [screen("one"), screen("two")] });
  const doc = await c.call(create, { request: "p", format: "document", markdown: "# Launch plan\n\nWe start in May.\n" });
  const deck = await c.call(create, { request: "s", format: "slides", title: "Pitch", screens: slides("intro", "ask") });
  const sheet = await c.call(create, {
    request: "b", format: "spreadsheet", title: "Budget",
    sheets: [
      { name: "Costs", rows: [["Item", "Amount"], ["Ferry", 40], [], ["Total", "=SUM(B2:B3)*Rates!A1"]], formats: { B: "0.00" } },
      { name: "Rates", rows: [[2]] },
    ],
  });
  for (const made of [design, doc, deck, sheet]) assert.equal(made.status, "saved", JSON.stringify(made));
  assert.match(doc.artifact, /^document\/launch-plan-[a-f0-9]{12}\.md$/);
  assert.equal(doc.title, "Launch plan");
  assert.equal(sheet.formulaErrors, undefined);
  assert.deepEqual((await c.call(inspect, {})).artifacts.map((a: { format: string }) => a.format).sort(), [format, "document", "slides", "spreadsheet"]);
  // The most recent artifact is the sheet. Every revision still goes to the one it names.
  const edits = [
    [design, [{ op: "element", screen: "two", element: "title", outerHTML: '<h1 data-art-id="title">Changed</h1>' }]],
    [doc, [{ op: "replace", find: "in May", replace: "in June" }]],
    [deck, [{ op: "notes", screen: "ask", text: "Pause here" }, { op: "move", screen: "ask", to: 1 }, { op: "replace", screen: "intro", find: ">intro<", replace: ">Hello<" }]],
    [sheet, [{ op: "set", sheet: "Costs", cell: "B2", values: [[50]] }, { op: "insertRows", sheet: "Costs", before: 3, rows: [["Hotel", 10]] }]],
  ] as const;
  for (const [made, changes] of edits) {
    const result = await c.call(revise, { artifact: made.artifact, revision: made.revision, summary: "Adjusted", changes });
    assert.equal(result.status, "saved", JSON.stringify(result));
    assert.equal(result.artifact, made.artifact);
    assert.notEqual(result.revision, made.revision);
    assert.equal((await c.call(inspect, { artifact: made.artifact })).revision, result.revision);
  }
  assert.match((await c.call(inspect, { artifact: design.artifact, screen: "two" })).html, /Changed/);
  assert.equal((await c.call(inspect, { artifact: design.artifact, screen: "one" })).html, page("one"));
  assert.match((await c.call(inspect, { artifact: doc.artifact })).markdown, /in June/);
  const read = await c.call(inspect, { artifact: deck.artifact });
  assert.deepEqual(read.screens.map((s: { id: string; notes: string }) => [s.id, s.notes]), [["ask", "Pause here"], ["intro", "Say intro"]]);
  const rows = (await c.call(inspect, { artifact: sheet.artifact, sheet: "Costs" })).rows;
  assert.deepEqual(rows.at(-1).values, { B: "120.00" });
  // One agent turn's design edits undo together, like edits from Ask.
  const shown = await c.rpc("artifacts.preview", { key: key(design.artifact) });
  assert.equal(shown.undoAgent, true);
});

test("a retry of any format, or of a revision, never saves twice", async (t) => {
  const c = await chat(t);
  const inputs = [
    { request: "p", format: "document", markdown: "# Plan\n\nText\n" },
    { request: "s", format: "slides", title: "Pitch", screens: slides("a") },
    { request: "b", format: "spreadsheet", title: "Budget", sheets: [{ name: "Costs", rows: [["A", 1]] }] },
  ];
  for (const input of inputs) {
    const [first, second] = await Promise.all([c.call(create, input), c.call(create, input)]);
    assert.equal(first.status, "saved", JSON.stringify(first));
    await c.restart();
    const third = await c.call(create, input);
    for (const again of [second, third]) assert.deepEqual([again.artifact, again.repeated], [first.artifact, true]);
  }
  const { artifacts } = await c.call(inspect, {});
  assert.equal(artifacts.length, 3);
  const { artifact } = artifacts.find((a: { format: string }) => a.format === "spreadsheet");
  const { revision } = await c.call(inspect, { artifact });
  const insert = { artifact, revision, changes: [{ op: "insertRows", sheet: "Costs", before: 1, rows: [["New", 2]] }] };
  // Either call may arrive first.
  const both = await Promise.all([c.call(revise, insert), c.call(revise, insert)]);
  assert.deepEqual(both.map((result) => result.status), ["saved", "saved"]);
  assert.deepEqual(both.map((result) => result.repeated).sort(), [true, undefined]);
  assert.equal(both[0].revision, both[1].revision);
  assert.equal((await c.call(inspect, { artifact })).rows.length, 2);
});

test("a revision based on an old version keeps the person's edit and must read it before replacing it", async (t) => {
  const c = await chat(t);
  const doc = await c.call(create, { request: "p", format: "document", markdown: "# Plan\n\nOurs\n" });
  const mine = "# Plan\n\nThe person's words\n";
  const saved = await c.rpc("artifacts.document.save", { key: key(doc.artifact), base: doc.revision, markdown: mine });
  const change = (revision: string, markdown = "# Plan\n\nAgent\n") => c.call(revise, { artifact: doc.artifact, revision, changes: [{ op: "markdown", markdown }] });
  const conflict = await change(doc.revision);
  assert.equal(conflict.isError, true);
  assert.deepEqual([conflict.status, conflict.revision], ["conflict", saved.revision]);
  // Copying the new revision out of the refusal isn't enough to write over what it holds.
  assert.deepEqual(codes(await change(conflict.revision)), ["read-first"]);
  assert.equal((await c.call(inspect, { artifact: doc.artifact })).markdown, mine);
  assert.equal((await change(conflict.revision, mine + "\nAgent\n")).status, "saved");

  const design = await c.call(create, { request: "d", format, title: "Mockup", screens: [screen("one"), screen("two")] });
  const edited = await c.rpc("artifacts.edit", { key: key(design.artifact), revision: design.revision, edit: { kind: "text", board: "one", element: "title", text: "Mine" } });
  assert.equal(edited.status, "saved");
  const redo = (revision: string) => c.call(revise, { artifact: design.artifact, revision, changes: [{ op: "screen", ...screen("one", page("Agent")) }] });
  const refused = await redo(design.revision);
  assert.equal(refused.status, "conflict");
  await c.call(inspect, { artifact: design.artifact, screen: "two" });
  assert.deepEqual(codes(await redo(refused.revision)), ["read-first"]);
  assert.match((await c.call(inspect, { artifact: design.artifact, screen: "one" })).html, /Mine/);
  assert.equal((await redo(refused.revision)).status, "saved");

  const sheet = await c.call(create, { request: "b", format: "spreadsheet", title: "Budget", sheets: [{ name: "Costs", rows: [["A", 1]] }] });
  await c.rpc("artifacts.spreadsheet.edit", { key: key(sheet.artifact), base: sheet.revision, sheet: "Costs", cell: "B1", input: "9" });
  const cell = await c.call(revise, { artifact: sheet.artifact, revision: sheet.revision, changes: [{ op: "set", sheet: "Costs", cell: "B1", values: [[2]] }] });
  assert.equal(cell.status, "conflict");
  assert.equal((await c.call(inspect, { artifact: sheet.artifact })).rows[0].cells.B, "9");
});

test("a deck sent in parts says which slides are saved and that it isn't finished", async (t) => {
  const c = await chat(t);
  const first = await c.call(create, { request: "s", format: "slides", title: "Pitch", planned: 4, screens: slides("a", "b") });
  assert.deepEqual(first.screens, ["a", "b"]);
  assert.deepEqual([first.unfinished.saved, first.unfinished.planned], [2, 4]);
  const [good, bad] = slides("c", "d");
  const add = (...screens: object[]) => c.call(revise, { artifact: first.artifact, revision: first.revision, changes: screens.map((s) => ({ op: "screen", ...s })) });
  const failed = await add(good, { ...bad, html: page("d", '<img src="d.png">') });
  assert.equal(failed.status, "rejected");
  assert.deepEqual([failed.saved, failed.notSaved], [["a", "b"], ["c", "d"]]);
  assert.deepEqual([failed.unfinished.saved, failed.unfinished.planned], [2, 4]);
  assert.deepEqual(failed.problems.map((p: { code: string; change: number; screen: string }) => [p.code, p.change, p.screen]), [["external-asset", 2, "d"]]);
  assert.deepEqual((await c.call(inspect, { artifact: first.artifact })).unfinished.saved, 2);
  const third = await add(good);
  assert.deepEqual([third.screens, third.unfinished.saved], [["a", "b", "c"], 3]);
  // The person settles for three.
  const done = await c.call(revise, { artifact: first.artifact, revision: third.revision, planned: 3 });
  assert.deepEqual([done.status, done.unfinished], ["saved", undefined]);
  const wrong = await c.call(revise, { artifact: first.artifact, revision: done.revision, changes: [{ op: "screen", ...screen("e") }] });
  assert.deepEqual(codes(wrong), ["slide-size"]);
});

test("formula errors are reported on a saved workbook, apart from formulas that can't be saved", async (t) => {
  const c = await chat(t);
  const input = (rows: unknown[][]) => ({ request: "b", format: "spreadsheet", title: "Budget", sheets: [{ name: "Costs", rows }] });
  const broken = await c.call(create, input([["=(1+", "=1+"], ["ok"]]));
  assert.equal(broken.status, "rejected");
  assert.deepEqual(broken.problems.map((p: { code: string; cell: string }) => [p.code, p.cell]), [["invalid-formula", "Costs!A1"], ["invalid-formula", "Costs!B1"]]);
  assert.deepEqual((await c.call(inspect, {})).artifacts, []);
  const saved = await c.call(create, input([["=1/0", 4], ["=NOPE(B1)", "=B1*2"]]));
  assert.equal(saved.status, "saved");
  assert.deepEqual(saved.formulaErrors.map((e: { cell: string; value: string }) => [e.cell, e.value]), [["Costs!A1", "#DIV/0!"], ["Costs!A2", "#NAME?"]]);
  const fixed = await c.call(revise, { artifact: saved.artifact, revision: saved.revision, changes: [{ op: "set", sheet: "Costs", cell: "A1", values: [["=B1/2"], ["=B1"]] }] });
  assert.deepEqual([fixed.status, fixed.formulaErrors], ["saved", undefined]);
  const missing = await c.call(revise, { artifact: saved.artifact, revision: fixed.revision, changes: [{ op: "set", sheet: "Nope", cell: "A1", values: [[1]] }] });
  assert.match(missing.problems[0].fix, /Costs/);
});

test("a revision that can't apply changes nothing and says where", async (t) => {
  const c = await chat(t);
  const design = await c.call(create, { request: "d", format, title: "Mockup", screens: [screen("one"), screen("two")] });
  const doc = await c.call(create, { request: "p", format: "document", markdown: "# Plan\n\nyes yes\n" });
  const send = (made: { artifact: string; revision: string }, ...changes: object[]) => c.call(revise, { artifact: made.artifact, revision: made.revision, changes });
  const mixed = await send(design,
    { op: "element", screen: "one", element: "title", outerHTML: '<h1 data-art-id="title">New</h1>' },
    { op: "element", screen: "two", element: "gone", outerHTML: "<p></p>" },
    { op: "replace", screen: "three", find: "a", replace: "b" });
  assert.deepEqual(mixed.problems.map((p: { code: string; change: number }) => [p.code, p.change]), [["no-match", 2], ["unknown-screen", 3]]);
  assert.equal((await c.call(inspect, { artifact: design.artifact })).revision, design.revision);
  assert.deepEqual(codes(await send(doc, { op: "replace", find: "yes", replace: "no" })), ["no-match"]);
  assert.deepEqual(codes(await send(doc, { op: "notes", screen: "one", text: "x" })), ["wrong-change"]);
  assert.deepEqual(codes(await send(design, { op: "move", screen: "one", to: 2 })), ["wrong-change"]);
  assert.deepEqual(codes(await send(doc)), ["no-changes"]);
  assert.deepEqual(codes(await c.call(create, { request: "x", format: "document", title: "Plan" })), ["missing-field"]);
  assert.deepEqual(codes(await c.call(create, { request: "x", format, title: "A", markdown: "# A", screens: [screen("one")] })), ["unexpected-field"]);
  assert.deepEqual(codes(await c.call(create, { request: "x", format: "document", markdown: "No heading" })), ["missing-title"]);
  assert.deepEqual(codes(await send({ artifact: "document/none.md", revision: doc.revision }, { op: "markdown", markdown: "# A" })), ["unknown-artifact"]);
});

test("every remote address in a page’s styles is listed at once", async (t) => {
  const c = await chat(t);
  const styled = (css: string, body = "") => page("Styled", body).replace("<body>", `<head><style>${css}</style></head><body>`);
  const found = async (name: string, html: string) => {
    const result = await c.call(create, { request: name, format, title: name, screens: [screen("a", html)] });
    assert.equal(result.status, "rejected", name);
    return result.problems.map((p: { code: string; problem: string }) => [p.code, p.problem.replace("This page can’t use ", "")]);
  };
  const asset = (text: string) => ["external-asset", text];
  const font = "@import url('https://f.test/a.css?w=400;700')";
  const photo = "url('https://f.test/b.jpg')";
  assert.deepEqual(await found("One block", styled(`${font};h1{background:${photo}}`)), [asset(font), asset(photo)]);
  assert.deepEqual(await found("Two blocks", styled(`${font};</style><style>h1{background:${photo}}`)), [asset(font), asset(photo)]);
  assert.deepEqual(await found("Repeated", styled(`h1{background:${photo}}p{background:${photo}}a{fill:url(#ink)}`)), [asset(photo)]);
  const set = "image-set(url(https://f.test/1.png) 1x, url(https://f.test/2.png) 2x)";
  assert.deepEqual(await found("Set", styled(`h1{background:${set}}p{background:${photo}}`)), [asset(set), asset(photo)]);
  assert.deepEqual(await found("Escape", styled(`h1::before{content:"\\201C"}p{background:${photo}}`)), [asset(photo)]);
  assert.deepEqual(
    (await found("Mixed", styled(`h1{background:${photo}}`, `<p data-art-id="p" style="background:url(https://f.test/d.png)" onclick="x()">Q</p>`))).map(([code]: string[]) => code),
    ["external-asset", "external-asset", "event-handler"],
  );
  assert.deepEqual(await c.designs(), []);
});

test("a save beside a refused artifact says which one is still missing, until it’s made", async (t) => {
  const c = await chat(t);
  const landing = { request: "page", format, title: "Bakery page", screens: [screen("home", page("Home", '<img src="https://f.test/a.png">'))] };
  const budget = (request: string) => ({ request, format: "spreadsheet", title: "Budget " + request, sheets: [{ name: "Costs", rows: [["A", 1], ["B", 2]] }] });
  const fixed = { ...landing, screens: [screen("home")] };
  // One after the other, and both at once in either order: the slower one is waited for.
  const [refused, saved] = [await c.call(create, landing), await c.call(create, budget("one"))];
  assert.deepEqual([refused.status, saved.status], ["rejected", "saved"]);
  assert.match(saved.missing, /^You aren’t done.*"Bakery page" \(design, request "page"\).*send it again/s);
  assert.deepEqual(Object.keys(saved).slice(1, 3), ["status", "missing"]);
  const change = await c.call(revise, { artifact: saved.artifact, revision: saved.revision, changes: [{ op: "set", sheet: "Costs", cell: "B2", values: [[3]] }] });
  assert.match(change.missing, /Bakery page/);
  assert.equal((await c.call(create, fixed)).missing, undefined);
  assert.equal((await c.call(create, budget("two"))).missing, undefined);
  for (const [at, order] of [[landing, budget("three")], [budget("four"), landing]].entries()) {
    const request = "again " + at;
    const both = await Promise.all(order.map((input) => c.call(create, "screens" in input ? { ...input, request } : input)));
    assert.match(both.find(({ status }) => status === "saved")!.missing, /Bakery page/);
    // Made under a new request instead, it isn't missing either.
    const made = await c.call(create, { ...fixed, request: request + " fixed" });
    assert.deepEqual([made.status, made.missing], ["saved", undefined]);
  }
  // Two good ones at once don't warn about each other, and the next turn starts clean.
  for (const good of await Promise.all([c.call(create, budget("five")), c.call(create, budget("six"))])) assert.deepEqual([good.status, good.missing], ["saved", undefined]);
  await c.call(create, { ...landing, request: "last" });
  await c.hooks["agent.turn.after"]({ agent: c.agent, turnId: "one", outcome: { kind: "completed" } }, { paseo: { agents: { ref: () => c.agent } } });
  assert.equal((await c.call(create, budget("seven"))).missing, undefined);
});

test("a save beside a workbook with a formula that can't be read names that workbook", async (t) => {
  const c = await chat(t);
  const budget = { request: "b", format: "spreadsheet", title: "Budget", sheets: [{ name: "Costs", rows: [["=(1+"]] }] };
  assert.equal((await c.call(create, budget)).status, "rejected");
  const saved = await c.call(create, { request: "logo", format, title: "Logo", screens: [screen("mark")] });
  assert.match(saved.missing ?? "", /"Budget" \(spreadsheet, request "b"\)/);
});

test("a save doesn't wait long for another create from the chat that hangs", async (t) => {
  const c = await chat(t);
  const tool = (c.session().tools as AgentToolDefinition[]).find((item) => item.name === create)!;
  const stalled = { workspaces: { ref: () => ({ refresh: () => new Promise(() => {}) }) }, agents: { ref: () => c.agent } };
  void tool.execute(tool.input.parse({ request: "stuck", format, title: "Stuck", screens: [screen("home")] }), { agent: c.agent, paseo: stalled } as never);
  const budget = (request: string) => ({ request, format: "spreadsheet", title: "Budget", sheets: [{ name: "Costs", rows: [["A", 1]] }] });
  const started = Date.now();
  assert.equal((await c.call(create, budget("one"))).status, "saved");
  // The same call again, as after a timeout, isn't held up either.
  assert.equal((await c.call(create, budget("one"))).status, "saved");
  assert.ok(Date.now() - started < 6000, "replied without waiting for the stalled create");
});

test("a long list of problems is cut short and says so", async (t) => {
  const c = await chat(t);
  const bad = page("x", '<img src="photo.png">'.repeat(20));
  const one = await c.call(create, { request: "one", format, title: "Logo", screens: [screen("s1", bad)] });
  assert.equal(one.problems.length, 13);
  assert.deepEqual([one.problems[12].code, one.problems[12].screen], ["more-problems", "s1"]);
  assert.match(one.problems[12].problem, /8 more/);
  const many = await c.call(create, {
    request: "many", format, title: "Logo", screens: Array.from({ length: 24 }, (_, i) => screen("s" + i, bad)),
  });
  assert.equal(many.problems.length, 41);
  assert.match(many.problems[40].problem, /stops at 40.*s23/);
  assert.ok(JSON.stringify(many).length < 20_000);
});

test("too many screen links name the limit, and a link to a missing screen is a warning", async (t) => {
  const c = await chat(t);
  const links = (count: number, to: string) =>
    page("x", Array.from({ length: count }, (_, i) => `<button data-art-id="b${i}" data-art-to="${to}">Go</button>`).join(""));
  const input = { request: "links", format, title: "Links" };
  const over = await c.call(create, { ...input, screens: [screen("one", links(257, "two")), screen("two")] });
  assert.deepEqual(over.problems.map((p: { code: string; screen: string }) => [p.code, p.screen]), [["too-many-links", "one"]]);
  assert.match(over.problems[0].problem, /257.*256/);
  const most = await c.call(create, { ...input, screens: [screen("one", links(256, "two")), screen("two")] });
  assert.equal(most.status, "saved");
  assert.doesNotMatch(JSON.stringify(most.warnings), /A link/);
  const dead = await c.call(create, { ...input, request: "dead", screens: [screen("one", links(2, "nowhere"))] });
  assert.equal(dead.status, "saved");
  assert.equal(dead.warnings.length, 1);
  assert.match(dead.warnings[0].warning, /"nowhere"/);
  const fixed = await c.call(revise, {
    artifact: dead.artifact, revision: dead.revision, changes: [{ op: "screen", ...screen("nowhere") }],
  });
  assert.equal(fixed.warnings, undefined);
});

test("a read stays within its limit and never ignores what it was asked for", async (t) => {
  const c = await chat(t);
  const saved = await c.call(create, { request: "big", format, title: "Big", screens: [screen("one")] });
  const dir = join(c.directory, "artifacts/designs");
  const manifest = await readFile(join(dir, key(saved.artifact), "design.json"), "utf8");
  await writeFile(join(dir, key(saved.artifact), "one.html"), page("y".repeat(400_000)));
  for (const input of [{}, { element: "title" }, { find: "y".repeat(500), element: "title" }]) {
    const read = await c.call(inspect, { artifact: saved.artifact, screen: "one", ...input });
    assert.equal(read.isError, true);
    assert.ok(JSON.stringify(read).length < 2000);
  }
  for (const input of [{ element: "title" }, { screen: "one" }, { end: 3 }, { artifact: saved.artifact, element: "title" }])
    assert.equal((await c.call(inspect, input)).problems[0].code, "missing-field");

  await Promise.all(Array.from({ length: 250 }, async (_, i) => {
    await mkdir(join(dir, "copy-" + i));
    await writeFile(join(dir, "copy-" + i, "design.json"), manifest);
  }));
  const seen = new Set<string>();
  let shown = await c.call(inspect, {});
  assert.deepEqual([shown.total, shown.artifacts.length], [251, 100]);
  for (;;) {
    assert.ok(JSON.stringify(shown).length < 20_000);
    for (const { artifact } of shown.artifacts) seen.add(artifact);
    if (!shown.next) break;
    shown = await c.call(inspect, { start: shown.next });
  }
  assert.equal(seen.size, 251);
});

test("a yes that interrupts the turn that asked counts, and a message before the question doesn't", async (t) => {
  const c = await chat(t, { automatic: false });
  const input = { request: "logos", format, title: "Logo concepts", screens: [screen("mark")] };
  const end = (kind: string) =>
    c.hooks["agent.turn.after"]({ agent: c.agent, turnId: "one", outcome: { kind } }, { paseo: { agents: { ref: () => c.agent } } });
  const pause = () => new Promise((done) => setTimeout(done, 3));
  const say = async () => { await pause(); c.agent.lastUserMessageAt = new Date().toISOString(); await pause(); };
  await say();
  assert.equal((await c.call(create, input)).status, "needs-approval");
  // Stopped without an answer.
  await end("canceled");
  assert.equal((await c.call(create, input)).status, "needs-approval");
  // The next message arrives first and ends the turn that asked.
  await say();
  await end("canceled");
  assert.equal((await c.call(create, input)).status, "saved");
  // A message added to a turn that went on to ask and finish isn't an answer.
  assert.equal((await c.call(create, { ...input, request: "two" })).status, "needs-approval");
  await say();
  await end("completed");
  assert.equal((await c.call(create, { ...input, request: "two" })).status, "needs-approval");
});

// A real 2×1 PNG, and room to make it as large as a test needs.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4zwAE/wEHAAH/4iOeWQAAAABJRU5ErkJggg==", "base64");
const importImage = "paseo_artifacts_import_image";
const check = "paseo_artifacts_check";

test("a workspace picture is imported by its real type and used on a page by reference", async (t) => {
  const c = await chat(t);
  const put = (name: string, bytes: string | Buffer) => writeFile(join(c.directory, name), bytes);
  await put("logo.jpg", png); // The name is wrong about the type.
  const image = await c.call(importImage, { path: "logo.jpg" });
  assert.equal(image.status, "imported");
  assert.match(image.src, /^artifact-image:[0-9a-f]{64}\.png$/);
  assert.deepEqual([image.type, image.width, image.height], ["png", 2, 1]);
  assert.equal((await c.call(importImage, { path: join(c.directory, "logo.jpg") })).src, image.src);

  const outside = await mkdtemp(join(tmpdir(), "submission-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "secret.png"), png);
  await symlink(join(outside, "secret.png"), join(c.directory, "link.png"));
  await symlink(outside, join(c.directory, "folder"));
  await put("text.png", "not a picture");
  await put("drawing.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>");
  await put("cut.png", png.subarray(0, 12));
  await put("huge.png", Buffer.concat([png, Buffer.alloc(5_000_000)]));
  for (const path of [
    join(outside, "secret.png"), "../secret.png", "link.png", "folder/secret.png", "none.png", ".", "text.png", "drawing.svg", "cut.png", "huge.png",
  ]) {
    const refused = await c.call(importImage, { path });
    assert.equal(refused.status, "rejected", path);
    assert.equal(refused.problems[0].code, "image", path);
    assert.ok(!JSON.stringify(refused).includes(outside), path);
  }

  const shows = (src: string) => page("Logo", `<img data-art-id="mark" src="${src}" alt="Mark">`);
  const input = { request: "logo", format, title: "Logo" };
  const file = await c.call(create, { ...input, screens: [screen("one", shows("logo.jpg"))] });
  assert.match(file.problems[0].fix, /import_image/);
  const missing = "artifact-image:" + "0".repeat(64) + ".png";
  const unknown = await c.call(create, { ...input, screens: [screen("one", shows(missing))] });
  assert.equal(unknown.problems[0].code, "missing-image");
  const odd = await c.call(create, { ...input, screens: [screen("one", shows("artifact-image:../../x.png"))] });
  assert.equal(odd.problems[0].code, "external-asset");
  assert.deepEqual(await c.designs(), []);

  const saved = await c.call(create, { ...input, screens: [screen("one", shows(image.src))] });
  assert.equal(saved.status, "saved");
  const swap = await c.call(revise, {
    artifact: saved.artifact, revision: saved.revision, changes: [{ op: "replace", screen: "one", find: image.src, replace: missing }],
  });
  assert.equal(swap.problems[0].code, "missing-image");
  // The page and what the agent reads hold only the name. The viewer's own request returns the bytes.
  assert.equal((await c.call(inspect, { artifact: saved.artifact, screen: "one" })).html, shows(image.src));
  const { loadImage, withImages } = await import("../shared/images");
  const read = (input: { image: string; offset: number }) => c.handlers["artifacts.image"](input) as Promise<{ data: string }>;
  const data = await loadImage(read, image.src);
  assert.equal(data, png.toString("base64"));
  assert.match(withImages(shows(image.src), { [image.src]: data }), /src="data:image\/png;artifact=[0-9a-f]{64}\.png;base64,iVBOR/);
  assert.equal(await loadImage(read, missing), null);
  await assert.rejects(read({ image: "artifact-image:../../log.json", offset: 0 }));
  // A picture over one message's size arrives whole.
  const large = Buffer.concat([png, Buffer.alloc(2_000_000, 7)]);
  await put("large.png", large);
  assert.equal(await loadImage(read, (await c.call(importImage, { path: "large.png" })).src), large.toString("base64"));
});

test("a check without a browser says what it didn't see, and a stale one verifies nothing", async (t) => {
  const before = process.env.CHROME_PATH;
  process.env.CHROME_PATH = join(home, "no-browser");
  t.after(() => { if (before === undefined) delete process.env.CHROME_PATH; else process.env.CHROME_PATH = before; });
  const c = await chat(t);
  const saved = await c.call(create, { request: "logo", format, title: "Logo", screens: [screen("one")] });
  const result = await c.call(check, { artifact: saved.artifact, revision: saved.revision });
  assert.deepEqual([result.status, result.screens, result.revision], ["validated", undefined, saved.revision]);
  assert.match(result.preview, /^preview unavailable: Chrome/);
  assert.deepEqual(await readdir(join(c.directory, "artifacts")), ["designs"]);
  const plan = await c.call(create, { request: "plan", format: "document", markdown: "# Plan\n\nText\n" });
  const text = await c.call(check, { artifact: plan.artifact, revision: plan.revision });
  assert.deepEqual([text.status, text.preview.startsWith("preview unavailable")], ["validated", true]);
  const next = await c.call(revise, { artifact: saved.artifact, revision: saved.revision, changes: [{ op: "screen", ...screen("two") }] });
  const stale = await c.call(check, { artifact: saved.artifact, revision: saved.revision });
  assert.deepEqual([stale.status, stale.isError, stale.revision], ["stale", true, next.revision]);
});

test("a check gives full paths to open, and forgets a screen that fails later on the same revision", async (t) => {
  const zone = process.env.TZ;
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  const c = await chat(t);
  // Its own clock makes this page misbehave, so the saved revision stays the same.
  const html = page("One").replace("</body>", '<script>if (new Date().getTimezoneOffset() === -540) location = "http://example.com/"</script></body>');
  const saved = await c.call(create, { request: "a", format, title: "A", screens: [{ ...screen("one", html), mode: "interactive" }] });
  const input = { artifact: saved.artifact, revision: saved.revision };
  process.env.TZ = "UTC";
  const first = await c.call(check, input);
  assert.equal(first.status, "preview-checked", JSON.stringify(first));
  assert.ok(first.screens[0].image.startsWith(join(c.directory, "artifacts/.previews/")), first.screens[0].image);
  await stat(first.screens[0].image);
  assert.equal(Object.keys(first).indexOf("next"), 1, "the instruction comes before the status");
  assert.match(first.next, /nobody has looked.*open the image.*image viewing tool.*searches skip/);
  process.env.TZ = "Asia/Tokyo";
  const later = await c.call(check, input);
  assert.deepEqual([later.status, later.notChecked, later.screens[0].status], ["validated", ["one"], "failed"]);
  assert.doesNotMatch(later.next, /image viewing tool/);
});

test("checks of different screens at the same time count together", async (t) => {
  const c = await chat(t);
  const saved = await c.call(create, { request: "a", format, title: "A", screens: [screen("one"), screen("two")] });
  const results = await Promise.all(["one", "two"].map((id) => c.call(check, { artifact: saved.artifact, revision: saved.revision, screens: [id] })));
  for (const { screens } of results) assert.equal(screens?.[0].status, "preview-checked", JSON.stringify(results));
  assert.ok(results.some(({ status }) => status === "preview-checked"), JSON.stringify(results));
});

test("an overflow warning names tools that the chat has", async (t) => {
  const c = await chat(t);
  const tall = page("Tall", '<div data-art-id="tall" style="height:900px">Tall</div>');
  const { warnings } = await c.call(create, { request: "a", format, title: "A", screens: [screen("one", tall)] });
  const names = [...warnings[0].warning.matchAll(/paseo_artifacts_\w+/g)].map(([name]) => name);
  assert.deepEqual(names, [inspect, revise]);
});

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, sum]);
};
// A black picture. `seed` makes its bytes, and so its name, its own.
function picture(width: number, height: number, seed = 0, rows = height) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  head[8] = 8; // 8 bits of grey
  const pixels = Buffer.alloc((width + 1) * rows);
  if (pixels.length > 1) pixels[1] = seed;
  return Buffer.concat([png.subarray(0, 8), chunk("IHDR", head), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}
test("a picture has to decode, and its pixels are limited for each picture and each design", async (t) => {
  const c = await chat(t);
  const bring = async (name: string, bytes: Buffer) => {
    await writeFile(join(c.directory, name), bytes);
    return c.call(importImage, { path: name });
  };
  const good = picture(300, 300);
  const jpeg = Buffer.from("ffd8ffe000104a46494600010100000100010000ffc0000b080001000101011100ffda0008010100003f00d2cf20ffd9", "hex");
  const gif = Buffer.from("R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==", "base64");
  const webp = Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");
  for (const [name, bytes] of Object.entries({ good, jpeg, gif, webp })) {
    assert.equal((await bring(name, bytes)).status, "imported", name);
    const cut = await bring("cut-" + name, bytes.subarray(0, bytes.length - (name === "good" ? 24 : 4)));
    assert.match(cut.problems?.[0].fix ?? "", /damaged/, name);
  }
  // A browser grows a GIF to its first frame, whatever size the header gives. Later frames count too.
  const wide = Buffer.from(gif);
  wide.writeUInt16LE(16000, gif.indexOf(0x2c) + 5);
  assert.match((await bring("wide", wide)).problems[0].fix, /larger than it says/);
  const frames = (second: Buffer) => Buffer.concat([gif.subarray(0, -1), second.subarray(gif.indexOf(0x21))]);
  assert.equal((await bring("animated", frames(gif))).status, "imported");
  assert.match((await bring("wide-later", frames(wide))).problems[0].fix, /larger than it says/);
  const flipped = Buffer.from(good);
  flipped[60] ^= 1;
  assert.match((await bring("flipped", flipped)).problems[0].fix, /damaged/);
  assert.match((await bring("short", picture(300, 300, 0, 200))).problems[0].fix, /damaged/);

  assert.match((await bring("big", picture(8000, 8000))).problems[0].fix, /8000×8000.*megapixels/);
  // Each page is within the limits. Together they aren't.
  const made = await Promise.all([1, 2, 3, 4, 5].map(async (seed) => (await bring("large" + seed, picture(6000, 4000, seed))).src as string));
  const shows = (id: string, ...from: string[]) => screen(id, page(id, from.map((src, i) => `<img data-art-id="p${i}" src="${src}" alt="">`).join("")));
  const all = [shows("one", ...made.slice(0, 3)), shows("two", ...made.slice(3))];
  const refused = await c.call(create, { request: "a", format, title: "A", screens: all });
  assert.deepEqual(codes(refused), ["too-many-pixels"]);
  // The same picture twice counts once.
  const saved = await c.call(create, { request: "a", format, title: "A", screens: [all[0], shows("two", made[0], made[3])] });
  assert.equal(saved.status, "saved", JSON.stringify(saved));
  const added = await c.call(revise, { artifact: saved.artifact, revision: saved.revision, changes: [{ op: "screen", ...shows("three", made[4]) }] });
  assert.deepEqual(codes(added), ["too-many-pixels"]);
});

// Each of these once let an agent write over an edit it had never seen.
const heading = (text: string) => `<h1 data-art-id="title">${text}</h1>`;
async function edited(t: TestContext) {
  const c = await chat(t);
  const { artifact, revision } = await c.call(create, { request: "d", format, title: "Mockup", screens: [screen("one"), screen("two")] });
  let now = revision;
  return {
    ...c, artifact, revision,
    look: (part: object = {}) => c.call(inspect, { artifact, ...part }),
    change: (base: string, ...changes: object[]) => c.call(revise, { artifact, revision: base, changes }),
    person: async (board: string, text = "Mine") => {
      now = (await c.rpc("artifacts.preview", { key: key(artifact) })).revision;
      const saved = await c.rpc("artifacts.edit", { key: key(artifact), revision: now, edit: { kind: "text", board, element: "title", text } });
      assert.equal(saved.status, "saved");
    },
    html: async (id: string) => (await c.rpc("artifacts.preview", { key: key(artifact) })).boards.find((b: { id: string }) => b.id === id).html as string,
  };
}
const whole = (id: string) => ({ op: "screen", ...screen(id, page("Agent")) });
const part = (id: string) => ({ op: "element", screen: id, element: "title", outerHTML: heading("Agent") });

test("the revision from an overview isn't enough to replace an edited screen or element", async (t) => {
  const c = await edited(t);
  await c.person("one");
  const { revision } = await c.look();
  for (const change of [whole("one"), part("one"), { op: "replace", screen: "one", find: "</h1>", replace: "!</h1>" }]) {
    const refused = await c.change(revision, change);
    assert.deepEqual([codes(refused), refused.problems?.[0].screen], [["read-first"], "one"]);
  }
  assert.match(await c.html("one"), /Mine/);
  // The other screen is still as the agent made it, so it needs no reading.
  assert.equal((await c.change(revision, whole("two"))).status, "saved");
});

test("a page whose manifest has a source field of its own is still read, guarded and drawn as a page", async (t) => {
  const c = await edited(t);
  const manifest = join(c.directory, "artifacts/designs", key(c.artifact), "design.json");
  const saved = JSON.parse(await readFile(manifest, "utf8"));
  saved.boards[0].source = "imported from a site";
  await writeFile(manifest, JSON.stringify(saved));
  const first = await c.look({ screen: "one" });
  assert.deepEqual([first.html, first.source], [await c.html("one"), undefined]);
  assert.match((await c.look({ screen: "one", element: "title" })).outerHTML, /<h1/);
  await c.person("one");
  const { revision } = await c.look();
  assert.deepEqual(codes(await c.change(revision, whole("one"))), ["read-first"]);
  assert.match(await c.html("one"), /Mine/);
  const before = process.env.CHROME_PATH;
  process.env.CHROME_PATH = join(home, "no-browser");
  t.after(() => { if (before === undefined) delete process.env.CHROME_PATH; else process.env.CHROME_PATH = before; });
  const checked = await c.call(check, { artifact: c.artifact, revision, screens: ["one"] });
  assert.match(checked.preview, /^preview unavailable: Chrome/);
});

test("saving one screen doesn't unlock another that was edited", async (t) => {
  const c = await edited(t);
  await c.person("two");
  const refused = await c.change(c.revision, whole("one"));
  assert.equal(refused.status, "conflict");
  await c.look({ screen: "one" });
  const saved = await c.change(refused.revision, whole("one"));
  assert.equal(saved.status, "saved");
  assert.deepEqual(codes(await c.change(saved.revision, whole("two"))), ["read-first"]);
  assert.match(await c.html("two"), /Mine/);
  await c.look({ screen: "two" });
  assert.equal((await c.change(saved.revision, whole("two"))).status, "saved");
});

test("reading an excerpt unlocks only that excerpt", async (t) => {
  const c = await edited(t);
  await c.person("one");
  const { revision } = await c.look({ screen: "one", element: "title" });
  assert.deepEqual(codes(await c.change(revision, whole("one"))), ["read-first"]);
  const root = { op: "element", screen: "one", element: "root", outerHTML: '<main data-art-id="root">Agent</main>' };
  assert.deepEqual(codes(await c.change(revision, root)), ["read-first"]);
  const saved = await c.change(revision, part("one"));
  assert.equal(saved.status, "saved");
  // Its own change is known, and the rest of the screen still isn't.
  assert.deepEqual(codes(await c.change(saved.revision, root)), ["read-first"]);
  assert.equal((await c.change(saved.revision, { op: "element", screen: "one", element: "title", outerHTML: heading("Again") })).status, "saved");

  const rows = Array.from({ length: 6 }, (_, i) => ["Item " + i, i]);
  const sheet = await c.call(create, { request: "s", format: "spreadsheet", title: "Budget", sheets: [{ name: "Costs", rows }] });
  const edit = await c.rpc("artifacts.spreadsheet.edit", { key: key(sheet.artifact), base: sheet.revision, sheet: "Costs", cell: "B3", input: "99" });
  assert.equal(edit.status, "saved");
  const first = await c.call(inspect, { artifact: sheet.artifact, start: 1, end: 1 });
  const set = (base: string, cell: string) =>
    c.call(revise, { artifact: sheet.artifact, revision: base, changes: [{ op: "set", sheet: "Costs", cell, values: [[7]] }] });
  const cell = await set(first.revision, "B3");
  assert.deepEqual(codes(cell), ["read-first"]);
  assert.match(cell.problems[0].fix, /Costs.*3/);
  // Rows nobody touched stay known, also after the agent moves them.
  const moved = await c.call(revise, {
    artifact: sheet.artifact, revision: first.revision,
    changes: [{ op: "insertRows", sheet: "Costs", before: 2, rows: [["New", 1]] }, { op: "set", sheet: "Costs", cell: "B2", values: [[2]] }],
  });
  assert.equal(moved.status, "saved");
  assert.deepEqual(codes(await set(moved.revision, "B4")), ["read-first"]);
  const shifted = await c.call(revise, {
    artifact: sheet.artifact, revision: moved.revision,
    changes: [{ op: "insertRows", sheet: "Costs", before: 2, rows: [["More", 1]] }, { op: "set", sheet: "Costs", cell: "B5", values: [[7]] }],
  });
  assert.deepEqual(codes(shifted), ["read-first"]);
  assert.match(shifted.problems[0].fix, /start 4/);
  const next = await set(moved.revision, "B5");
  assert.equal(next.status, "saved");
  assert.equal((await c.call(inspect, { artifact: sheet.artifact, start: 4, end: 4 })).rows[0].cells.B, "99");
  assert.equal((await set(next.revision, "B4")).status, "saved");

  const text = (middle: string) => ["# Plan", "", ...Array.from({ length: 30 }, (_, i) => `Line ${i} ` + "x".repeat(40)), middle, "", "The end", ""].join("\n");
  const doc = await c.call(create, { request: "p", format: "document", markdown: text("Ours") });
  const mine = await c.rpc("artifacts.document.save", { key: key(doc.artifact), base: doc.revision, markdown: text("Theirs") });
  const write = (...changes: object[]) => c.call(revise, { artifact: doc.artifact, revision: mine.revision, changes });
  await c.call(inspect, { artifact: doc.artifact, find: "# Plan" });
  await c.call(inspect, { artifact: doc.artifact, start: 1, end: 3 });
  assert.deepEqual(codes(await write({ op: "markdown", markdown: "# Agent\n" })), ["read-first"]);
  assert.deepEqual(codes(await write({ op: "replace", find: "The end", replace: "Done" })), ["read-first"]);
  assert.deepEqual(codes(await write({ op: "replace", find: "Line 0", replace: "Theirs" }, { op: "replace", find: "Theirs", replace: "x" })), ["read-first"]);
  // Reading the rest in parts is as good as reading it at once.
  await c.call(inspect, { artifact: doc.artifact, start: 4 });
  assert.equal((await write({ op: "markdown", markdown: "# Agent\n" })).status, "saved");
});

test("a restart doesn't make an edit look read, and doesn't forget what was", async (t) => {
  const c = await edited(t);
  await c.person("one");
  const refused = await c.change(c.revision, whole("one"));
  assert.equal(refused.status, "conflict");
  await c.restart();
  assert.deepEqual(codes(await c.change(refused.revision, whole("one"))), ["read-first"]);
  await c.look({ screen: "one" });
  await c.restart();
  assert.equal((await c.change(refused.revision, whole("one"))).status, "saved");
});

test("notes and slide order need a read of their own after someone changed them", async (t) => {
  const c = await chat(t);
  const deck = await c.call(create, { request: "s", format: "slides", title: "Pitch", screens: slides("a", "b") });
  const edit = { kind: "slide", board: "a", change: { op: "notes", text: "Mine" } };
  assert.equal((await c.rpc("artifacts.edit", { key: key(deck.artifact), revision: deck.revision, edit })).status, "saved");
  await c.call(inspect, { artifact: deck.artifact, screen: "a" });
  const { revision } = await c.rpc("artifacts.preview", { key: key(deck.artifact) });
  const change = (...changes: object[]) => c.call(revise, { artifact: deck.artifact, revision, changes });
  assert.deepEqual(codes(await change({ op: "notes", screen: "a", text: "Agent" })), ["read-first"]);
  assert.deepEqual(codes(await change({ op: "screen", ...slides("a")[0], notes: "Agent" })), ["read-first"]);
  await c.call(inspect, { artifact: deck.artifact });
  assert.equal((await change({ op: "notes", screen: "a", text: "Agent" })).status, "saved");
});

test("a deck is finished once its last slide is there, whichever tool saved it", async (t) => {
  const c = await chat(t);
  const deck = await c.call(create, { request: "s", format: "slides", title: "Pitch", planned: 3, screens: slides("a", "b") });
  assert.equal(deck.unfinished.planned, 3);
  const { html, ...last } = slides("c")[0];
  await publish(c.directory, key(deck.artifact), html, undefined, { ...last, width: 1920, height: 1080 });
  const seen = await c.call(inspect, { artifact: deck.artifact });
  assert.deepEqual([seen.screens.length, seen.unfinished], [3, undefined]);
  assert.doesNotMatch(await readFile(join(c.directory, "artifacts/designs", key(deck.artifact), "design.json"), "utf8"), /planned/);
});

test("adding a slide and rewriting another take two calls, so the rewrite can be undone", async (t) => {
  const c = await chat(t);
  const deck = await c.call(create, { request: "s", format: "slides", title: "Pitch", screens: slides("a", "b") });
  const change = (revision: string, ...changes: object[]) => c.call(revise, { artifact: deck.artifact, revision, changes });
  const add = { op: "screen", ...slides("c")[0] };
  const rewrite = { op: "screen", ...slides("a")[0], html: page("Rewritten") };
  for (const other of [rewrite, { op: "notes", screen: "a", text: "New" }, { op: "replace", screen: "a", find: "</h1>", replace: "!</h1>" }])
    for (const both of [[add, other], [other, add]]) {
      const refused = await change(deck.revision, ...both);
      assert.deepEqual(codes(refused), ["two-calls"]);
      assert.match(refused.problems[0].fix, /two calls/);
    }
  // A new slide may get its place in the same call.
  const added = await change(deck.revision, add, { op: "move", screen: "c", to: 1 });
  assert.equal(added.status, "saved");
  assert.equal((await change(added.revision, rewrite)).status, "saved");
  assert.equal((await c.rpc("artifacts.preview", { key: key(deck.artifact) })).undo, true);
});

test("an uppercase accent is accepted, in the published schema too", async (t) => {
  const c = await chat(t);
  const controls = { accent: "#0B6E69", spacing: 16 };
  const saved = await c.call(create, { request: "d", format, title: "Mockup", controls, screens: [screen("one")] });
  assert.equal(saved.status, "saved");
  assert.equal((await c.call(inspect, { artifact: saved.artifact })).controls.accent, controls.accent);
  const tool = (c.session().tools as AgentToolDefinition[]).find(({ name }) => name === create)!;
  const { properties } = z.toJSONSchema(tool.input as never, { io: "input" }) as any;
  assert.match(controls.accent, new RegExp(properties.controls.properties.accent.pattern));
});

test("a spreadsheet that never got a file doesn't block its own retry", async (t) => {
  const c = await chat(t);
  const input = { request: "s", format: "spreadsheet", title: "Budget", sheets: [{ name: "Costs", rows: [["Tea", 2]] }] };
  const { artifact } = await c.call(create, input);
  const folder = join(c.directory, "artifacts/spreadsheets", key(artifact));
  await rm(folder, { recursive: true });
  await mkdir(folder);
  const again = await c.call(create, input);
  assert.deepEqual([again.status, again.artifact], ["saved", artifact]);
  // Anything in it is left alone.
  await rm(join(folder, "spreadsheet.json"));
  const kept = await readdir(folder);
  const stuck = await c.call(create, input);
  assert.deepEqual(codes(stuck), ["interrupted"]);
  assert.match(stuck.problems[0].fix, /new request/);
  assert.deepEqual(await readdir(folder), kept);
});

test("a revision can't take a document's title away", async (t) => {
  const c = await chat(t);
  const doc = await c.call(create, { request: "p", format: "document", markdown: "# Plan\n\nText\n" });
  const change = (...changes: object[]) => c.call(revise, { artifact: doc.artifact, revision: doc.revision, changes });
  assert.deepEqual(codes(await change({ op: "markdown", markdown: "No title\n" })), ["missing-title"]);
  assert.deepEqual(codes(await change({ op: "replace", find: "# Plan", replace: "Plan" })), ["missing-title"]);
  assert.equal((await change({ op: "replace", find: "# Plan", replace: "# New plan" })).status, "saved");
});

// Real agents stopped at a refusal, and called a picture they drew in the chat an artifact.
test("a refusal says to go on, and a picture drawn in the chat doesn't count as an artifact", async (t) => {
  const c = await chat(t);
  const refused = await c.call(create, { request: "d", format, title: "Mockup", screens: [screen("one", page("One", '<img src="https://example.com/a.png">'))] });
  assert.match(refused.next, /send it again/);
  // One agent sent a revision in the shape of a create call.
  const made = await c.call(create, { request: "m", format, title: "Mockup", screens: [screen("one")] });
  const empty = await c.call(revise, { artifact: made.artifact, revision: made.revision, screens: [screen("one")] });
  assert.deepEqual(codes(empty), ["no-changes"]);
  assert.match(empty.problems[0].fix, /in changes, such as \{"op":"screen"/);
  assert.match(empty.next, /as it was/);
  const policy = c.session().appendSystemPrompt.join("\n");
  assert.match(policy, /Draw logos.*inline SVG.*never as a link/s);
  assert.match(policy, /rejected.*send it again until it’s saved/);
  assert.match(policy, /isn’t finished when it’s saved.*paseo_artifacts_check.*open every picture/);
  assert.match(policy, /picture you generate.*isn’t an artifact.*Copy.*paseo_artifacts_import_image/s);
  const { guide } = await c.call(inspect, { guide: format });
  assert.match(guide, /copy its file into the workspace/);
});

// An ordinary chat has only these guides to learn how a page keeps what someone enters.
for (const kind of [format, "slides"] as const)
  test(`the ${kind} guide says how a page remembers what a person enters`, async (t) => {
    const c = await chat(t);
    const { guide } = await c.call(inspect, { guide: kind });
    assert.match(guide, /await boardData\.get\(.*await boardData\.set\(/);
    assert.match(guide, /set mode interactive.*inline classic scripts/);
    assert.match(guide, /remember, save or track what a person enters counts as an interactive prototype/);
    assert.match(guide, /static page can’t remember anything/);
    assert.match(guide, /No [^.]*browser storage/);
    assert.match(guide, /Show an error if saving fails/);
  });

test("the design guide points to the App guide, and the slides guide doesn't", async (t) => {
  const c = await chat(t);
  const { guide } = await c.call(inspect, { guide: format });
  assert.match(guide, /Mockups.*tracker, use format app.*Read the app guide first/s);
  assert.doesNotMatch(guide, /mode component|recharts/);
  assert.doesNotMatch((await c.call(inspect, { guide: "slides" })).guide, /app guide|format app|mode component|recharts/);
});

const readSheet = "paseo_artifacts_read_spreadsheet";
const editSheet = "paseo_artifacts_edit_spreadsheet";
// The older spreadsheet tools answer some errors in plain text.
async function sheets(t: TestContext) {
  const c = await chat(t);
  const text = async (name: string, input: object) => {
    const tool = (c.session().tools as AgentToolDefinition[]).find((item) => item.name === name)!;
    const result = await tool.execute(tool.input.parse(input), { agent: c.agent, paseo: { workspaces: { ref: () => ({ directory: c.directory, projectId: c.directory, refresh: async () => ({}) }) } } } as never);
    return { isError: !!result.isError, text: result.text! };
  };
  const rows = Array.from({ length: 120 }, (_, i) => ["Item " + (i + 1), i]);
  const made = await c.call(create, { request: "s", format: "spreadsheet", title: "Workshop inventory", sheets: [{ name: "Stock", rows }] });
  const sheet = key(made.artifact);
  const set = (base: string, cell: string) => text(editSheet, { key: sheet, base, summary: "Change", ops: [{ op: "set", sheet: "Stock", cell, values: [["7"]] }] });
  const person = async (base: string, cell: string) => {
    const saved = await c.rpc("artifacts.spreadsheet.edit", { key: sheet, base, sheet: "Stock", cell, input: "999" });
    assert.equal(saved.status, "saved");
    return saved.revision as string;
  };
  return { ...c, text, made, sheet, set, person };
}
test("the older spreadsheet tools can't write over a row the chat hasn't seen either", async (t) => {
  const c = await sheets(t);
  const now = await c.person(c.made.revision, "B2");
  const conflict = await c.call(revise, { artifact: c.made.artifact, revision: c.made.revision, changes: [{ op: "set", sheet: "Stock", cell: "B2", values: [[7]] }] });
  assert.deepEqual([conflict.status, conflict.revision], ["conflict", now]);
  const refused = await c.set(conflict.revision, "B2");
  assert.equal(refused.isError, true);
  assert.match(refused.text, /^read-first: Sheet "Stock", row 2: it changed.*paseo_artifacts_read_spreadsheet/s);
  // Either tool's read is enough for the other's change.
  await c.call(inspect, { artifact: c.made.artifact, start: 2, end: 2 });
  const saved = await c.set(now, "B2");
  assert.equal(saved.isError, false);
  // Its own change counts as seen, and the next one by a person doesn't.
  const again = await c.set(JSON.parse(saved.text).revision, "B2");
  assert.equal(again.isError, false);
  const later = await c.person(JSON.parse(again.text).revision, "B111");
  assert.equal((await c.text(readSheet, { key: c.sheet, fromRow: 1, toRow: 50 })).isError, false);
  assert.match((await c.set(later, "B111")).text, /^read-first: .*row 111/);
  assert.equal((await c.text(readSheet, { key: c.sheet, fromRow: 111, toRow: 111 })).isError, false);
  const change = await c.call(revise, { artifact: c.made.artifact, revision: later, changes: [{ op: "set", sheet: "Stock", cell: "B111", values: [[7]] }] });
  assert.equal(change.status, "saved");
});

test("a chat learns to find a spreadsheet by its title", async (t) => {
  const c = await sheets(t);
  await c.restart();
  const policy = c.session().appendSystemPrompt.join("\n");
  assert.match(policy, /spreadsheet.*title.*paseo_artifacts_inspect.*paseo_artifacts_revise/s);
  assert.doesNotMatch(policy, /paseo_artifacts_(read|edit)_spreadsheet/);
  for (const wrong of ["Workshop inventory", "workshop-inventory"]) {
    assert.match((await c.text(readSheet, { key: wrong })).text, /by its title with paseo_artifacts_inspect/);
    const edit = await c.text(editSheet, { key: wrong, base: c.made.revision, summary: "Change", ops: [{ op: "set", sheet: "Stock", cell: "A1", values: [["x"]] }] });
    assert.match(edit.text, /by its title with paseo_artifacts_inspect/);
  }
});

// Two chats and a person on one sheet, everyone starting from the same revision.
async function shared(t: TestContext) {
  const c = await chat(t);
  const rows = [["Item", "Price", "Count", "Sum"], ...Array.from({ length: 8 }, (_, i) => ["Item " + (i + 2), 10, 1, `=B${i + 2}*C${i + 2}`]), ["Total", null, null, "=SUM(D2:D9)"]];
  const made = await c.call(create, { request: "s", format: "spreadsheet", title: "Stall", sheets: [{ name: "Costs", rows }, { name: "Rates", rows: [["Name", "Rate"], ["Tax", 2], ["Tip", 3]] }] });
  const name = key(made.artifact);
  const as = async (id: string, tool: string, input: object) => {
    const found = (c.session().tools as AgentToolDefinition[]).find((item) => item.name === tool)!;
    const paseo = { workspaces: { ref: () => ({ directory: c.directory, projectId: c.directory, refresh: async () => ({}) }) }, agents: { ref: () => c.agent } };
    const result = await found.execute(found.input.parse(input), { agent: { ...c.agent, id: c.agent.id + id }, paseo } as never);
    try { return JSON.parse(result.text!); } catch { return { status: "refused", text: result.text }; }
  };
  const read = (id = "a") => as(id, inspect, { artifact: made.artifact });
  for (const id of ["a", "b"]) for (const sheet of ["Costs", "Rates"]) await as(id, inspect, { artifact: made.artifact, sheet });
  const change = (id: string, revision: string, ...changes: object[]) =>
    as(id, revise, { artifact: made.artifact, revision, changes: changes.map((item) => ({ sheet: "Costs", ...item })) });
  const set = (cell: string, ...line: unknown[]) => ({ op: "set", cell, values: [line] });
  const person = (base: string, cell: string, input: string, sheet = "Costs") => c.rpc("artifacts.spreadsheet.edit", { key: name, base, sheet, cell, input });
  const undo = (base: string) => c.rpc("artifacts.spreadsheet.undo", { key: name, base, action: "undo" });
  const value = async (cell: string) => (await c.rpc("artifacts.spreadsheet", { key: name, fromRow: 1, toRow: 50 })).rows.find((row: { row: number }) => row.row === Number(cell.slice(1)))?.cells[cell[0]]?.value;
  return { ...c, name, start: made.revision as string, as, read, change, set, person, undo, value };
}

test("edits to different rows of a sheet both land, with the right total and an undo of their own", async (t) => {
  const c = await shared(t);
  const [a, b] = await Promise.all([c.change("a", c.start, c.set("B2", 20)), c.change("b", c.start, c.set("B3", 40))]);
  assert.deepEqual([a.status, b.status], ["saved", "saved"]);
  assert.equal(await c.value("D10"), "120");
  // Whoever came second hears that the values it read may be old.
  assert.deepEqual([a, b].map(({ others }) => !!others).sort(), [false, true]);
  // The person too, from what they had open, and the older tool.
  const mine = await c.person(c.start, "B4", "30");
  assert.equal(mine.status, "saved");
  const old = await c.as("a", editSheet, { key: c.name, base: c.start, summary: "Change", ops: [{ sheet: "Costs", ...c.set("B5", 50) }] });
  assert.ok(old.others);
  assert.equal(await c.value("D10"), "180");
  // Each undo takes back one write and leaves the others.
  const undone = await c.undo(old.revision);
  assert.deepEqual([await c.value("B5"), await c.value("B4"), await c.value("B2"), await c.value("D10")], ["10", "30", "20", "140"]);
  assert.equal((await c.undo(undone.revision)).status, "saved");
  assert.deepEqual([await c.value("B4"), await c.value("B3"), await c.value("D10")], ["10", "40", "120"]);
});

test("a chat that saved over others' rows still knows its own rows and not theirs", async (t) => {
  const c = await shared(t);
  await c.change("a", c.start, c.set("B2", 20));
  const b = await c.change("b", c.start, c.set("B3", 40));
  assert.equal((await c.change("b", b.revision, c.set("B3", 41))).status, "saved");
  const { revision } = await c.as("b", inspect, { artifact: "spreadsheet/" + c.name, start: 5, end: 6 });
  assert.deepEqual(codes(await c.change("b", revision, c.set("B2", 1))), ["read-first"]);
});

test("a stale edit of a row someone changed is refused, whoever changed it", async (t) => {
  const c = await shared(t);
  const a = await c.change("a", c.start, c.set("B2", 20));
  assert.equal((await c.change("b", c.start, c.set("C2", 5))).status, "conflict");
  assert.equal((await c.change("b", c.start, c.set("B3", 5), c.set("C2", 5))).status, "conflict");
  assert.equal((await c.person(c.start, "C2", "5")).status, "conflict");
  assert.equal((await c.read()).revision, a.revision);
  // Two chats that add a row at the same place.
  assert.equal((await c.change("a", c.start, c.set("A11", "Extra"))).status, "saved");
  assert.equal((await c.change("b", c.start, c.set("A11", "Another"))).status, "conflict");
  // A lost reply is still recognized, and changes nothing.
  const again = await c.change("a", c.start, c.set("A11", "Extra"));
  assert.deepEqual([again.status, again.repeated], ["saved", true]);
});

test("rows that moved, a new header, undo and a restart are never merged over", async (t) => {
  const insert = { op: "insertRows", before: 2, rows: [["New", 1, 1]] };
  const moved = await shared(t);
  await moved.change("a", moved.start, insert);
  assert.equal((await moved.change("b", moved.start, moved.set("B5", 5))).status, "conflict");
  assert.equal((await moved.change("b", moved.start, moved.set("B20", 5))).status, "conflict");

  const inserting = await shared(t);
  await inserting.change("a", inserting.start, inserting.set("B8", 5));
  assert.equal((await inserting.change("b", inserting.start, insert)).status, "conflict");

  const header = await shared(t);
  await header.change("a", header.start, header.set("B1", "Price in cents"));
  assert.equal((await header.change("b", header.start, header.set("B5", 5))).status, "conflict");
  const renaming = await shared(t);
  await renaming.change("a", renaming.start, renaming.set("B5", 5));
  assert.equal((await renaming.change("b", renaming.start, renaming.set("B1", "Cost"))).status, "conflict");

  // An insert that was undone leaves the very same sheet, so the revision counts again.
  const undone = await shared(t);
  const added = await undone.change("a", undone.start, insert);
  await undone.undo(added.revision);
  assert.equal((await undone.change("b", added.revision, undone.set("B5", 5))).status, "conflict");
  assert.equal((await undone.change("b", undone.start, undone.set("B5", 5))).status, "saved");

  const disk = await shared(t);
  const file = join(disk.directory, "artifacts/spreadsheets", disk.name, "sheet1.jsonl");
  await writeFile(file, (await readFile(file, "utf8")).replace("Item 8", "Item eight"));
  assert.equal((await disk.change("b", disk.start, disk.set("B5", 5))).status, "conflict");
});

test("a stale formula is refused when a row it refers to changed", async (t) => {
  const c = await shared(t);
  await c.change("a", c.start, c.set("B3", 40));
  await c.person(c.start, "B3", "4", "Rates");
  const attempt = async (formula: string) => (await c.change("b", c.start, c.set("F12", formula))).status;
  for (const formula of ["=B3", "=sum($b$2:$b$9)", "=SUM(B:B)", "=SUM(2:4)", "=Rates!B3*2", "=SUM('Rates'!B2:B3)", '=INDIRECT("B"&3)', "=SUM(B4:INDEX(B1:B2,2))", "=OFFSET(B5,-2,0)"])
    assert.equal(await attempt(formula), "conflict", formula);
  for (const [i, formula] of ["=B4+B5", "=SUM(B4:B9)", "=Rates!B2", '=LOG10(B5)&"B3"', "=1+1"].entries())
    assert.equal((await c.change("b", c.start, c.set("F" + (13 + i), formula))).status, "saved", formula);
});

test("a stale edit can't change the rows another's new formula points at", async (t) => {
  // One chat adds a VAT line for row 3 while another, from the older revision, puts a different item in row 3.
  const sorted = await shared(t);
  assert.equal((await sorted.change("a", sorted.start, sorted.set("A12", "Item 3 incl. VAT", "=B3*1.2"))).status, "saved");
  assert.equal((await sorted.change("b", sorted.start, sorted.set("A3", "Item 9", 10, 1, "=B3*C3"))).status, "conflict");
  assert.equal((await sorted.person(sorted.start, "B3", "99")).status, "conflict");
  // A row that no new formula names still merges.
  assert.equal((await sorted.change("b", sorted.start, sorted.set("B5", 5))).status, "saved");
  // On another sheet too, and a formula whose rows can't be read holds back every stale edit.
  const rates = await shared(t);
  await rates.change("a", rates.start, rates.set("F12", "=Rates!B2*2"));
  assert.equal((await rates.change("b", rates.start, { sheet: "Rates", ...rates.set("B2", 9) })).status, "conflict");
  assert.equal((await rates.change("b", rates.start, { sheet: "Rates", ...rates.set("B3", 9) })).status, "saved");
  // A new header on the sheet a formula reads can change what its columns mean.
  const relabeled = await shared(t);
  await relabeled.change("a", relabeled.start, { sheet: "Rates", ...relabeled.set("B1", "Rate in %") });
  assert.equal((await relabeled.change("b", relabeled.start, relabeled.set("F12", "=Rates!B3*2"))).status, "conflict");
  assert.equal((await relabeled.change("b", relabeled.start, relabeled.set("F13", "=B5*2"))).status, "saved");
  const unknown = await shared(t);
  await unknown.change("a", unknown.start, unknown.set("F12", '=INDIRECT("B"&5)'));
  assert.equal((await unknown.change("b", unknown.start, unknown.set("B7", 5))).status, "conflict");
});

test("a header someone cleared still counts for a stale edit", async (t) => {
  // A title, two headings and rows whose second column is still empty.
  const titled = async () => {
    const c = await shared(t);
    const { revision } = await c.change("a", c.start, { op: "set", sheet: "Rates", cell: "A1", values: [["Rates", null], ["Name", "Rate"], ["Tip", null], ["Tax", null], ["Fee", null]] });
    for (const id of ["a", "b"]) await c.as(id, inspect, { artifact: "spreadsheet/" + c.name, sheet: "Rates" });
    return { ...c, base: revision as string };
  };
  const c = await titled();
  const wide = await c.rpc("artifacts.spreadsheet.width", { key: c.name, sheet: "Rates", column: "A", width: 30 });
  assert.equal((await c.change("a", wide.revision, { sheet: "Rates", ...c.set("B2", null) })).status, "saved");
  assert.equal((await c.change("b", c.base, { sheet: "Rates", ...c.set("B3", 5) })).status, "conflict");
  assert.equal((await c.person(c.base, "B3", "5", "Rates")).status, "conflict");
  assert.equal((await c.change("b", c.base, c.set("F12", "=Rates!B4*2"))).status, "conflict");
  assert.equal((await c.change("b", c.base, c.set("F12", "=B4*2"))).status, "saved");
  // Under a header nobody touched, both still merge.
  const same = await titled();
  assert.equal((await same.change("a", same.base, { sheet: "Rates", ...same.set("A5", "Fees") })).status, "saved");
  assert.equal((await same.change("b", same.base, { sheet: "Rates", ...same.set("B3", 5) })).status, "saved");
  assert.equal((await same.change("b", same.base, same.set("F12", "=Rates!B4*2"))).status, "saved");
});

test("a width someone sets doesn't hold up an edit", async (t) => {
  const c = await shared(t);
  const wide = await c.rpc("artifacts.spreadsheet.width", { key: c.name, sheet: "Costs", column: "A", width: 30 });
  assert.equal(wide.status, "saved");
  const saved = await c.change("b", c.start, c.set("B3", 5));
  assert.deepEqual([saved.status, saved.others], ["saved", undefined]);
  assert.equal((await c.rpc("artifacts.spreadsheet", { key: c.name, fromRow: 1, toRow: 5 })).widths.A, 30);
});

const appSource = (label: string) =>
  `import { useBoardData } from "artifacts";\nexport default function App() {\n  const [count, setCount] = useBoardData("count", 0);\n  return <button data-art-id="add" onClick={() => setCount((n) => n + 1)}>${label} {count}</button>;\n}`;
const appFormat = formatSchema.enum.app;

test("an ordinary chat makes an App, checks its source and changes it", async (t) => {
  const c = await chat(t);
  const { guide } = await c.call(inspect, { guide: appFormat });
  assert.match(guide, /useBoardData/);
  assert.match(guide, /op replace/);
  assert.doesNotMatch(guide, /paseo_artifacts_(?:render|patch)|screen\.mode/);
  const ask = (source: string, more: object = {}) =>
    c.call(create, { request: "tally", format: appFormat, title: "Tally", screens: [{ id: "tally", title: "Tally", source, ...more }] });
  const broken = await ask(appSource("Add").replace("</button>", ""));
  assert.deepEqual([broken.status, codes(broken), broken.problems[0].screen], ["rejected", ["app"], "tally"]);
  assert.deepEqual(codes(await ask(appSource("Add").replace('"artifacts"', '"lodash"'))), ["app"]);
  assert.deepEqual(codes(await ask(appSource("Add"), { html: page("Add") })), ["html-or-source"]);
  assert.deepEqual(await c.designs(), []);

  const saved = await ask(appSource("Add"));
  assert.equal(saved.status, "saved", JSON.stringify(saved));
  assert.equal(saved.format, appFormat);
  assert.match(saved.preview, /paseo_artifacts_check/);
  assert.equal((await ask(appSource("Add"))).repeated, true);
  const [item] = await c.rpc("artifacts.list", {});
  assert.deepEqual([item.title, item.app], ["Tally", true]);
  const read = await c.call(inspect, { artifact: saved.artifact, screen: "tally" });
  assert.equal(read.source, appSource("Add"));
  const { sourceRevision } = (await c.rpc("artifacts.preview", { key: key(saved.artifact) })).boards[0];
  assert.ok((await c.rpc("artifacts.app.open", { key: key(saved.artifact), board: "tally", sourceRevision })).code);

  const change = (revision: string, ...changes: object[]) => c.call(revise, { artifact: saved.artifact, revision, changes });
  const small = await change(saved.revision, { op: "replace", screen: "tally", find: "Add {", replace: "Plus {" });
  assert.equal(small.status, "saved", JSON.stringify(small));
  // A whole new source keeps the App's file, so the user can undo it.
  const whole = await change(small.revision, { op: "screen", id: "tally", title: "Tally", source: appSource("More") });
  assert.equal(whole.status, "saved", JSON.stringify(whole));
  assert.equal((await c.call(inspect, { artifact: saved.artifact, screen: "tally" })).source, appSource("More"));
  assert.deepEqual(codes(await change(whole.revision, { op: "screen", id: "tally", title: "Tally", html: page("Page") })), ["app-source"]);
});

test("an App joins a design as a new screen, never over a page or in a deck", async (t) => {
  const c = await chat(t);
  const made = await c.call(create, { request: "site", format, title: "Site", screens: [screen("home")] });
  const add = (artifact: string, revision: string, id: string) =>
    c.call(revise, { artifact, revision, changes: [{ op: "screen", id, title: "Tally", source: appSource("Add") }] });
  assert.deepEqual(codes(await add(made.artifact, made.revision, "home")), ["app-source"]);
  const both = await add(made.artifact, made.revision, "tally");
  assert.equal(both.status, "saved", JSON.stringify(both));
  assert.deepEqual(both.screens, ["home", "tally"]);
  assert.equal(both.format, format);
  const nothing = await c.call(revise, { artifact: made.artifact, revision: both.revision, changes: [{ op: "screen", id: "empty", title: "Empty" }] });
  assert.deepEqual(codes(nothing), ["html-or-source"]);

  const slides = { request: "deck", format: "slides", title: "Deck" };
  assert.deepEqual(codes(await c.call(create, { ...slides, screens: [{ id: "one", title: "One", source: appSource("Add") }] })), ["app-in-slides"]);
  const deck = await c.call(create, { ...slides, screens: [{ id: "one", title: "One", html: page("One") }] });
  assert.equal(deck.status, "saved", JSON.stringify(deck));
  assert.deepEqual(codes(await add(deck.artifact, deck.revision, "two")), ["app-in-slides"]);
});
