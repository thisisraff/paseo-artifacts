import { randomUUID } from "node:crypto";
import "./home";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PluginRpcContract } from "@getpaseo/plugin";
// @ts-expect-error Plain JS fixture script shared with QA.
import { writeLisbonBudget } from "../scripts/spreadsheet.mjs";
import contribute from "../index.server";
import { spreadsheetTools, stopWorking } from "../server/spreadsheet-tools";
import { askNotice } from "../shared/spreadsheet";
import { archive } from "../server/revisions";
import { dragWidth, historyKey, rebaseCell, settleCell, sheetStatus, typedWidth } from "../client/sheet-state";

async function studio(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "sheet-editor-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir: string = await writeLisbonBudget(root, 20);
  const handlers: Record<string, Function> = {};
  const hooks: Record<string, Function> = {};
  // A session opens with the tools the open hook offers at that moment.
  const open = (cwd: string) =>
    hooks["agent.open.before"]({
      request: {
        agentId: agent.id,
        purpose: "interactive",
        background: false,
        workspaceId: "studio",
        cwd,
        metadata: {},
        tools: [],
        capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true },
      },
    });
  const agent = {
    id: "chat",
    workspaceId: "studio",
    status: "idle",
    activeTurn: null as object | null,
    metadata: {},
    reloads: 0,
    refresh: async () => ({}),
    reload: async () => {
      agent.reloads++;
      await open(root);
      return {};
    },
    current: () => ({ background: false, nextTurnPending: false }),
  };
  const paseo = {
    workspaces: {
      ref: () => ({
        refresh: async () => ({}),
        directory: root,
        projectId: "trip",
        current: () => ({}),
      }),
      list: async () => ({
        entries: [{ id: "studio", workspaceDirectory: root, projectId: "trip" }],
        pageInfo: { hasMore: false },
      }),
    },
    agents: { ref: () => agent },
  };
  contribute({
    registerSettings: () => ({ read: async () => ({ status: "ready", values: { automatic: true } }) }),
    addHook: (name: string, handler: Function) => {
      hooks[name] = handler;
      return () => {};
    },
    handle(contract: PluginRpcContract, handler: Function) {
      handlers[contract.name] = async (input: unknown) =>
        contract.output.parse(await handler(contract.input.parse(input), { paseo }));
    },
  } as unknown as PluginServerContext);
  const at = { workspaceId: "studio", key: "lisbon-budget" };
  const writer = { agent: { id: "writer", workspaceId: "studio" }, paseo } as never;
  t.after(() => stopWorking("writer"));
  const agentRead = () => spreadsheetTools[0].execute({ key: "lisbon-budget" } as never, writer);
  const call = (name: string, input: object) => handlers[name]({ ...at, ...input });
  return {
    root,
    dir,
    agent,
    handlers,
    hooks,
    open,
    view: (input: object = {}) => call("artifacts.spreadsheet", { fromRow: 1, toRow: 40, ...input }),
    edit: (base: string, cell: string, input: string) =>
      call("artifacts.spreadsheet.edit", { base, sheet: "Budget", cell, input }),
    resize: (column: string, width: number | null, sheet = "Budget") =>
      call("artifacts.spreadsheet.width", { sheet, column, width }),
    undo: (base: string, action: "undo" | "redo") => call("artifacts.spreadsheet.undo", { base, action }),
    ask: (base: string, range: string) =>
      call("artifacts.spreadsheet.ask", { base, agentId: "chat", sheet: "Budget", range }),
    export: () => call("artifacts.spreadsheet.export", {}),
    list: () => handlers["artifacts.list"]({ workspaceId: "studio" }),
    file: (name: string) => readFile(join(dir, name), "utf8"),
    // An agent has to read rows before it replaces them.
    agentEdit: async (base: string, ops: object[]) =>
      (await agentRead(), spreadsheetTools[1]).execute(
        spreadsheetTools[1].input.parse({ key: "lisbon-budget", base, ops }) as never,
        writer,
      ),
    agentEditWith: async (summary: string | undefined, base: string) =>
      (await agentRead(), spreadsheetTools[1]).execute(
        spreadsheetTools[1].input.parse({
          key: "lisbon-budget",
          base,
          ops: [{ op: "set", sheet: "Budget", cell: "D2", values: [[summary ? "3" : "4"]] }],
          summary,
        }) as never,
        writer,
      ),
  };
}
type Row = { row: number; cells: Record<string, { input: string; value: string }> };
const cell = (view: { rows: Row[] }, ref: string) => {
  const [, col, row] = /^([A-Z]+)(\d+)$/.exec(ref)!;
  return view.rows.find((r) => r.row === Number(row))?.cells[col];
};

test("the grid shows typed inputs with calculated, formatted values", async (t) => {
  const f = await studio(t);
  const view = await f.view();
  assert.equal(view.title, "Lisbon trip budget");
  assert.equal(view.sheet, "Budget");
  assert.deepEqual(
    view.sheets.map((s: { name: string; lastRow: number }) => [s.name, s.lastRow]),
    [
      ["Budget", 24],
      ["Rates", 5],
    ],
  );
  assert.deepEqual(cell(view, "D22"), { input: "=SUM(D2:D21)", value: "110.30 €" });
  assert.equal(cell(view, "C2")?.value, "Pastel de nata at the bakery");
  assert.equal(view.widths.C, 32);
  const rates = await f.view({ sheet: "Rates" });
  assert.deepEqual(cell(rates, "B2"), { input: "45", value: "45.00 €" });
  const window = await f.view({ fromRow: 21, toRow: 22 });
  assert.deepEqual(
    window.rows.map((r: Row) => r.row),
    [21, 22],
  );
  await assert.rejects(f.view({ fromRow: 1, toRow: 600 }));
});

test("a formula-bar edit persists and undoes byte for byte", async (t) => {
  const f = await studio(t);
  const original = await f.file("budget.jsonl");
  const { revision } = await f.view();
  const saved = await f.edit(revision, "D2", "=10+5");
  assert.equal(saved.status, "saved");
  const after = await f.view();
  assert.equal(after.revision, saved.revision);
  assert.deepEqual(cell(after, "D2"), { input: "=10+5", value: "15.00 €" });
  assert.equal(cell(after, "D22")?.value, "123.30 €", "the total recalculates");
  assert.equal(after.undo, true);
  assert.equal(after.changeSource, "studio");
  const lines = (await f.file("budget.jsonl")).split("\n");
  assert.deepEqual(
    lines.filter((line, i) => line !== original.split("\n")[i]),
    ['{"A":"2027-05-01","B":"Food","C":"Pastel de nata at the bakery","D":"=10+5","E":"=XLOOKUP(B2,Rates!A:A,Rates!B:B)","F":"=IF(D2>E2,\\"over\\",\\"ok\\")"}'],
  );

  const undone = await f.undo(after.revision, "undo");
  assert.equal(undone.status, "saved");
  assert.equal(await f.file("budget.jsonl"), original);
  const back = await f.view();
  assert.equal(back.redo, true);
  assert.equal(cell(back, "D22")?.value, "110.30 €");
  const redone = await f.undo(back.revision, "redo");
  assert.equal(redone.revision, saved.revision);
  assert.equal(cell(await f.view(), "D2")?.input, "=10+5");

  // Clearing a cell removes it from its row line.
  const cleared = await f.edit(redone.revision, "D2", "");
  assert.equal(cleared.status, "saved");
  assert.equal(cell(await f.view(), "D2"), undefined);
});

test("a stale base is refused and the input is kept", async (t) => {
  const f = await studio(t);
  const { revision } = await f.view();
  await f.edit(revision, "C3", "Bifana at the market");
  const source = await f.file("budget.jsonl");
  const stale = await f.edit(revision, "D3", "99");
  assert.equal(stale.status, "conflict");
  assert.match(stale.message, /changed/);
  assert.equal(await f.file("budget.jsonl"), source);
  const draft = { sheet: "Budget", cell: "D3", base: revision, text: "99" };
  assert.deepEqual(settleCell(draft, draft, stale), { ...draft, failure: stale.message });
  const ok = { status: "saved" as const, revision: "f".repeat(64) };
  assert.equal(settleCell(draft, draft, ok), undefined);
  const typedOn = { ...draft, text: "991" };
  assert.deepEqual(settleCell(typedOn, draft, ok), { ...typedOn, base: ok.revision });
  assert.equal((await f.undo(revision, "undo")).status, "conflict");
  // A formula that doesn't parse is refused, like Excel, and the typed input stays.
  const current = (await f.view()).revision;
  const malformed: { status: "failed"; message: string } = await f.edit(current, "D3", "=SUM(");
  assert.deepEqual(malformed, {
    status: "failed",
    message: "=SUM( isn't a complete formula. Check its brackets, quotes and operators, or start with ' to keep it as text.",
  });
  assert.equal(await f.file("budget.jsonl"), source);
  const typed = { ...draft, base: current, text: "=SUM(" };
  assert.deepEqual(settleCell(typed, typed, malformed), { ...typed, failure: malformed.message });
  const agent = await f.agentEdit(current, [{ op: "set", sheet: "Budget", cell: "D3", values: [["=1+"]] }]);
  assert.deepEqual([agent.isError, agent.text], [true, "Budget!D3: =1+ isn't a complete formula. Check its brackets, quotes and operators, or start with ' to keep it as text."]);
  assert.equal((await f.edit(current, "D3", "'=SUM(")).status, "saved", "an apostrophe keeps it as text");
  const bad = await f.edit((await f.view()).revision, "A1", "x".repeat(40_000)).catch((e: Error) => e);
  assert.ok(bad instanceof Error, "an oversized input never reaches the file");
});

test("an agent edit refreshes the grid and its totals", async (t) => {
  const f = await studio(t);
  const before = await f.view();
  const result = await f.agentEdit(before.revision, [
    { op: "set", sheet: "Budget", cell: "D2", values: [["52"]] },
  ]);
  assert.equal(result.isError, undefined, result.text);
  const after = await f.view();
  assert.notEqual(after.revision, before.revision);
  assert.equal(after.changeSource, "agent");
  assert.equal(cell(after, "D2")?.value, "52.00 €");
  assert.equal(cell(after, "D22")?.value, "160.30 €");
  assert.equal(cell(after, "F2")?.value, "over");
});

test("a range Ask produces the right reference", async (t) => {
  const f = await studio(t);
  const { revision } = await f.view();
  const item = await f.ask(revision, "C21:D22");
  assert.equal(item.title, "Budget!C21:D22 · Lisbon trip budget");
  assert.equal(item.subtitle, "lisbon-budget");
  assert.equal(item.resourceType, "spreadsheet");
  assert.match(item.url, /^paseo-artifacts:\/\/spreadsheet\/lisbon-budget\/Budget!C21:D22$/);
  assert.match(item.text, /paseo_artifacts_read_spreadsheet/);
  assert.match(item.text, new RegExp("revision " + revision));
  assert.match(item.text, /D22: =SUM\(D2:D21\) → 110\.30 €/);
  assert.match(item.text, /C22: Total/);
  assert.doesNotMatch(item.text, /C20/);
  const one = await f.ask(revision, "D22");
  assert.equal(one.title, "Budget!D22 · Lisbon trip budget");
  await assert.rejects(f.ask("e".repeat(64), "D22"), /changed/);
  await assert.rejects(f.ask(revision, "D22:C21"), /top-left/);
  f.agent.workspaceId = "elsewhere";
  await assert.rejects(f.ask(revision, "D22"), /chat/);
});

test("Export writes the xlsx, and a failure explains how to retry", async (t) => {
  const f = await studio(t);
  // The sheet's own recorded export name is now a folder.
  assert.equal((await f.export()).status, "exported");
  await rm(join(f.dir, "lisbon-trip-budget.xlsx"));
  await mkdir(join(f.dir, "lisbon-trip-budget.xlsx"));
  const failed = await f.export();
  assert.equal(failed.status, "failed");
  assert.match(failed.message, /Remove lisbon-trip-budget\.xlsx/);
  await rm(join(f.dir, "lisbon-trip-budget.xlsx"), { recursive: true });
  assert.deepEqual(await f.export(), {
    status: "exported",
    file: "artifacts/spreadsheets/lisbon-budget/lisbon-trip-budget.xlsx",
  });
});

test("compact sheet previews show fewer columns and keep a total beside its value", async () => {
  const { previewColumns } = await import("../client/sheet-preview");
  const rows = [
    ["Service", "Depart", "Destination", "Seats"],
    ["Sat 12 Jun", "08:15", "Pine Bay", "120"],
  ];
  assert.deepEqual(previewColumns(rows, 335), rows);
  assert.deepEqual(previewColumns(rows, 170), [
    ["Service", "Depart"],
    ["Sat 12 Jun", "08:15"],
  ]);
  assert.deepEqual(previewColumns([...rows, ["", "", "Total", "120"]], 170), [
    ["Destination", "Seats"],
    ["Pine Bay", "120"],
    ["Total", "120"],
  ]);
});

test("a sheet poster fills spare summary rows with the next data rows", async (t) => {
  const f = await studio(t);
  await f.edit((await f.view()).revision, "C23", "Typical cost");
  const [partial] = await f.list();
  assert.equal(partial.still.length, 5);
  assert.equal(partial.still[4][0], "Total");
  await f.edit((await f.view()).revision, "C22", "All expenses");
  const [plain] = await f.list();
  assert.deepEqual(
    plain.still.map((row: string[]) => row[1]),
    ["Category", "Food", "Transport", "Lodging", "Activities"],
  );
});

test("the library lists spreadsheets with a legible still of their totals", async (t) => {
  const f = await studio(t);
  const [item] = await f.list();
  assert.equal(item.type, "spreadsheet");
  assert.equal(item.title, "Lisbon trip budget");
  assert.deepEqual(item.still, [
    ["Item", "Amount"],
    ["Pastel de nata at the b…", "2.00 €"],
    ["Metro to the airport", "2.37 €"],
    ["Total", "110.30 €"],
    ["Average", "5.52 €"],
  ]);
  const exact = "Pastel de nata at the ba";
  await f.edit((await f.view()).revision, "C2", exact);
  assert.equal((await f.list())[0].still[1][0], exact);
  // The still follows sheet edits even though spreadsheet.json is unchanged.
  await f.edit((await f.view()).revision, "C2", "Bica at the kiosk");
  assert.equal((await f.list())[0].still[1][0], "Bica at the kiosk");
  await mkdir(join(f.root, "artifacts/spreadsheets/broken"));
  assert.deepEqual(
    (await f.list()).map((i: { key: string; broken?: true }) => [i.key, !!i.broken]),
    [
      ["broken", true],
      ["lisbon-budget", false],
    ],
  );
});

test("archived spreadsheets are listed and restore as a copy", async (t) => {
  const f = await studio(t);
  const { revision } = await f.view();
  const saved = await f.edit(revision, "C2", "Ferry to Cacilhas");
  await archive("trip", f.root, "Lisbon worktree");
  const items = (await f.handlers["artifacts.archived"]({})).filter(
    (i: { title: string }) => i.title === "Lisbon trip budget",
  );
  assert.equal(items.length, 1);
  assert.equal(items[0].type, "spreadsheet");
  assert.equal(items[0].snapshot, saved.revision);
  const preview = await f.handlers["artifacts.archive.preview"]({ item: items[0], board: 0 });
  assert.match(preview.markdown, /\| 2 \| 2027-05-01 \| Food \| Ferry to Cacilhas \| 2\.00 € \|/);
  const found = await f.handlers["artifacts.gallery.search"]({ query: "cacilhas" });
  assert.ok(found.some((h: { artifactId: string }) => h.artifactId === items[0].artifactId));
  const { key } = await f.handlers["artifacts.restore"]({ workspaceId: "studio", item: items[0] });
  // The original is still live here, so the copy gets its own name and identity.
  assert.equal(key, "lisbon-budget-2");
  const copy = await readFile(join(f.root, "artifacts/spreadsheets", key, "budget.jsonl"), "utf8");
  assert.equal(copy, await f.file("budget.jsonl"));
});

test("Library previews, searches and deletes a spreadsheet with its export", async (t) => {
  const f = await studio(t);
  await f.export();
  const { artifactId } = JSON.parse(await f.file("spreadsheet.json"));
  const item = { key: "lisbon-budget", artifactId };
  const source = { workspaceId: "studio", type: "spreadsheet", ...item };
  const look = await f.handlers["artifacts.gallery.preview"]({ source, previous: false, board: 0 });
  assert.match(look.markdown, /^# Lisbon trip budget\n\n## Budget\n/);
  assert.match(look.markdown, /\n\| 22 \|  \|  \| Total \| 110\.30 € \|  \|  \|\n/);
  assert.match(look.markdown, /## Rates/);
  const hits = await f.handlers["artifacts.gallery.search"]({ workspaceId: "studio", query: "pastel" });
  assert.deepEqual(
    hits.map((h: { field: string; artifactId: string }) => [h.field, h.artifactId]),
    [["Text", item.artifactId]],
  );
  assert.deepEqual(await f.handlers["artifacts.gallery.search"]({ workspaceId: "studio", query: "XLOOKUP" }), []);
  const { ticket } = await f.handlers["artifacts.delete.prepare"]({ source });
  await f.handlers["artifacts.delete.confirm"]({ ticket, confirm: "delete-copy" });
  await assert.rejects(readFile(join(f.dir, "spreadsheet.json")), { code: "ENOENT" });
  assert.deepEqual(await f.list(), []);
});

test("a chat opened before spreadsheets existed already has their tools, so Ask and import need no reload", async (t) => {
  const f = await studio(t);
  f.agent.id = "opened-early-" + randomUUID();
  const empty = await mkdtemp(join(tmpdir(), "no-sheets-"));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const before = await f.open(empty);
  assert.deepEqual(before.tools.map((tool: { name: string }) => tool.name), [
    "paseo_artifacts_create",
    "paseo_artifacts_revise",
    "paseo_artifacts_inspect",
    "paseo_artifacts_import_image",
    "paseo_artifacts_check",
    "paseo_artifacts_read_spreadsheet",
    "paseo_artifacts_edit_spreadsheet",
    "paseo_artifacts_export_spreadsheet",
    "paseo_artifacts_import_spreadsheet",
  ]);
  await f.ask((await f.view()).revision, "D22");
  await writeFile(join(f.root, "trip.csv"), "Item,Amount\nFerry,4\n");
  const imported = await spreadsheetTools[3].execute({ path: "trip.csv" } as never, {
    agent: { id: f.agent.id, workspaceId: "studio" },
    paseo: { workspaces: { ref: () => ({ refresh: async () => ({}), directory: f.root, projectId: "trip" }) } },
  } as never);
  assert.equal(imported.isError, undefined, imported.text);
  await f.hooks["agent.turn.after"]({ agent: { id: f.agent.id, workspaceId: "studio", metadata: {} }, outcome: { kind: "completed" } }, { paseo: { agents: { ref: () => f.agent } } });
  assert.equal(f.agent.reloads, 0);
});

test("a chat this plugin never saw open (before a plugin reload) gets the tools on reload when idle", async (t) => {
  const f = await studio(t);
  f.agent.id = "before-reload-" + randomUUID();
  const { revision } = await f.view();
  // A busy chat is never reloaded: Reload would interrupt its turn.
  f.agent.status = "running";
  await assert.rejects(f.ask(revision, "D22"), /busy/);
  assert.equal(f.agent.reloads, 0);
  f.agent.status = "idle";
  await f.ask(revision, "D22");
  assert.equal(f.agent.reloads, 1, "Ask reloads the idle chat so it can read and edit");
  await f.ask(revision, "D21");
  assert.equal(f.agent.reloads, 1, "a chat that already has the tools is left alone");

  // Such a chat that imports a spreadsheet reloads once its turn ends, if nothing is queued.
  f.agent.id = "before-reload-" + randomUUID();
  await writeFile(join(f.root, "trip.csv"), "Item,Amount\nFerry,4\n");
  const imported = await spreadsheetTools[3].execute({ path: "trip.csv" } as never, {
    agent: { id: f.agent.id, workspaceId: "studio" },
    paseo: { workspaces: { ref: () => ({ refresh: async () => ({}), directory: f.root, projectId: "trip" }) } },
  } as never);
  assert.equal(imported.isError, undefined, imported.text);
  f.agent.status = "running";
  await f.hooks["agent.turn.after"]({ agent: { id: f.agent.id, workspaceId: "studio", metadata: {} }, outcome: { kind: "completed" } }, { paseo: { agents: { ref: () => f.agent } } });
  assert.equal(f.agent.reloads, 1, "a chat that is still running is left alone");
  f.agent.status = "idle";
  await f.hooks["agent.turn.after"]({ agent: { id: f.agent.id, workspaceId: "studio", metadata: {} }, outcome: { kind: "completed" } }, { paseo: { agents: { ref: () => f.agent } } });
  assert.equal(f.agent.reloads, 2);
});

test("Quick look describes a redone change by its own summary", async (t) => {
  const f = await studio(t);
  const { artifactId } = JSON.parse(await f.file("spreadsheet.json"));
  const source = { workspaceId: "studio", type: "spreadsheet", key: "lisbon-budget", artifactId };
  const look = async () =>
    (await f.handlers["artifacts.gallery.preview"]({ source, previous: false, board: 0 })).summary;
  const redo = async () => {
    const undone = await f.undo((await f.view()).revision, "undo");
    assert.equal((await f.undo(undone.revision, "redo")).status, "saved");
  };
  const base = async () => (await f.view()).revision;
  assert.equal((await f.agentEditWith("Raised the bakery cost", await base())).isError, undefined);
  await redo();
  assert.equal(await look(), "Raised the bakery cost");
  assert.equal((await f.agentEditWith(undefined, await base())).isError, undefined);
  await redo();
  assert.equal(await look(), "Restored a change");
});

test("the spreadsheet Ask notice shows each server refusal, not a connection hint", async (t) => {
  const f = await studio(t);
  // A chat this plugin never saw open may lack the sheet tools, so a busy Ask must refuse.
  f.agent.id = "before-reload-" + randomUUID();
  const { revision } = await f.view();
  const notice = (p: Promise<unknown>) => p.then(() => assert.fail("expected a refusal"), (e: Error) => askNotice(e.message));
  // The RPC layer may wrap the message; the notice still finds the reason.
  const wrapped = (p: Promise<unknown>) => p.catch((e: Error) => Promise.reject(Error("Request failed: " + e.message + " code=handler_error")));
  assert.match(await notice(f.ask("e".repeat(64), "D22")), /changed/);
  assert.match(await notice(f.ask(revision, "D22:C21")), /top-left/);
  f.agent.status = "running";
  assert.equal(await notice(wrapped(f.ask(revision, "D22"))), "This chat is busy, and it needs a reload to work on spreadsheets. Wait for it to finish, then retry Ask.");
  f.agent.status = "idle";
  f.agent.workspaceId = "elsewhere";
  assert.equal(await notice(wrapped(f.ask(revision, "D22"))), "Choose a chat in this workspace, then retry Ask.");
  assert.equal(askNotice("socket closed"), "Check the chat connection, then retry Ask.");
});

test("only a turn that worked on this sheet shows Agent editing; another busy turn shows the busy reason", async (t) => {
  const f = await studio(t);
  assert.deepEqual((await f.view()).agents, []);
  const idle = { saving: false, draft: undefined, note: "" };
  assert.equal(sheetStatus({ ...idle, running: true, editing: false }), "Wait for this chat to finish.");
  const read = spreadsheetTools[0];
  await read.execute(read.input.parse({ key: "lisbon-budget" }) as never, {
    agent: { id: "chat", workspaceId: "studio" },
    paseo: { workspaces: { ref: () => ({ refresh: async () => ({}), directory: f.root, projectId: "trip" }) } },
  } as never);
  assert.deepEqual((await f.view()).agents, ["chat"]);
  assert.equal(sheetStatus({ ...idle, running: true, editing: true }), "Agent editing…");
  await f.hooks["agent.turn.after"](
    { agent: { id: "chat", workspaceId: "studio", metadata: {} }, outcome: { kind: "completed" } },
    { paseo: { workspaces: { ref: () => ({ refresh: async () => ({}), directory: f.root }) }, agents: { ref: () => f.agent } } },
  );
  assert.deepEqual((await f.view()).agents, []);
  assert.equal(sheetStatus({ ...idle, running: false, editing: false }), "Saved");
});

test("the grid's undo and redo shortcuts follow the platform", () => {
  const key = (key: string, mods: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean } = {}) =>
    historyKey({ key, metaKey: false, ctrlKey: false, shiftKey: false, ...mods });
  assert.equal(key("z", { metaKey: true }), "undo");
  assert.equal(key("z", { ctrlKey: true }), "undo");
  assert.equal(key("Z", { metaKey: true, shiftKey: true }), "redo");
  assert.equal(key("z", { ctrlKey: true, shiftKey: true }), "redo");
  assert.equal(key("y", { ctrlKey: true }), "redo");
  assert.equal(key("z"), undefined);
  assert.equal(key("c", { metaKey: true }), undefined);
});

test("the Library deletes a broken sheet through RPC after listing exactly its files", async (t) => {
  const f = await studio(t);
  await writeFile(join(f.dir, "spreadsheet.json"), "{");
  assert.equal((await f.list()).find((item: { key: string }) => item.key === "lisbon-budget")?.broken, true);
  const broken = { workspaceId: "studio", key: "lisbon-budget", type: "spreadsheet" };
  const { ticket, files } = await f.handlers["artifacts.delete.prepare"]({ broken });
  assert.deepEqual(files, (await readdir(f.dir)).sort());
  assert.ok(files.includes("spreadsheet.json"));
  await f.handlers["artifacts.delete.confirm"]({ ticket, confirm: "delete-copy" });
  await assert.rejects(readdir(f.dir), { code: "ENOENT" });
});

test("a column width saves as one history entry, keeps its format, and Fit content clears it", async (t) => {
  const f = await studio(t);
  const original = await f.file("spreadsheet.json");
  const before = await f.view();
  const wide = await f.resize("D", 30);
  assert.equal(wide.status, "saved");
  assert.equal(wide.previous, before.revision);
  const view = await f.view();
  assert.equal(view.revision, wide.revision);
  assert.equal(view.widths.D, 30);
  assert.equal(view.changeSource, "studio");
  assert.equal(cell(view, "D22")?.value, "110.30 €");

  // Saving the same width again adds nothing to undo.
  assert.equal((await f.resize("D", 30)).revision, wide.revision);
  const undone = await f.undo(wide.revision, "undo");
  assert.deepEqual(JSON.parse(await f.file("spreadsheet.json")).sheets, JSON.parse(original).sheets);
  assert.equal((await f.view()).undo, false);
  await f.undo(undone.revision, "redo");
  assert.equal((await f.view()).widths.D, 30);

  // C ships with width 32. Cleared, it fits its longest text.
  assert.equal((await f.resize("C", null)).status, "saved");
  assert.equal(JSON.parse(await f.file("spreadsheet.json")).sheets[0].columns.C?.width, undefined);
  assert.equal(JSON.parse(await f.file("spreadsheet.json")).sheets[0].columns.D.width, 30);
  const fitted = await f.view();
  assert.equal((await f.resize("C", null)).revision, fitted.revision);
  // A column without any settings leaves none behind.
  await f.resize("H", 20);
  await f.resize("H", null);
  assert.equal("H" in JSON.parse(await f.file("spreadsheet.json")).sheets[0].columns, false);

  for (const width of [5, 256, 7.5]) await assert.rejects(f.resize("D", width));
  await assert.rejects(f.resize("XFE", 20)); // Excel ends at XFD.
  assert.match((await f.resize("D", 20, "Gone")).message, /No sheet named "Gone"/);
});

test("a resize during an agent edit loses neither the agent's values nor the width", async (t) => {
  const f = await studio(t);
  const base = (await f.view()).revision; // The agent read this revision.
  assert.equal((await f.resize("C", 50)).status, "saved");
  const ops = [{ op: "set", sheet: "Budget", cell: "C2", values: [["Agent text"]] }];
  const refused = await f.agentEdit(base, ops);
  assert.equal(refused.isError, true);
  assert.match(refused.text ?? "", /changed.*again/);
  let view = await f.view();
  assert.equal(cell(view, "C2")?.value, "Pastel de nata at the bakery");
  assert.ok(!(await f.agentEdit(view.revision, ops)).isError);
  view = await f.view();
  assert.equal(cell(view, "C2")?.value, "Agent text");
  assert.equal(view.widths.C, 50);

  // The grid may still show the version from before an agent edit: the width goes on top of it.
  await f.agentEdit(view.revision, [{ op: "set", sheet: "Budget", cell: "C3", values: [["Second"]] }]);
  assert.equal((await f.resize("C", 18)).status, "saved");
  // Both at the same moment: whichever is first, the width is kept and no value is half-written.
  const now = (await f.view()).revision;
  const [edit] = await Promise.all([
    f.agentEdit(now, [{ op: "set", sheet: "Budget", cell: "C4", values: [["Third"]] }]),
    f.resize("C", 22),
  ]);
  view = await f.view();
  assert.equal(view.widths.C, 22);
  assert.equal(cell(view, "C3")?.value, "Second");
  assert.equal(cell(view, "C4")?.value === "Third", !edit.isError);
});

test("a drag rounds to whole characters within the limits, and an unmoved one saves nothing", () => {
  assert.equal(dragWidth(160, 0), undefined);
  assert.equal(dragWidth(160, 3), undefined);
  assert.equal(dragWidth(160, 41), 25);
  assert.equal(dragWidth(160, -500), 6);
  assert.equal(dragWidth(160, 99_999), 255);
  assert.equal(dragWidth(118, 2), undefined); // An imported 14.71 stays exact until it moves.
  assert.equal(dragWidth(48, -10), undefined); // An imported 3 already draws at the minimum.
  assert.equal(typedWidth(" 24 "), 24);
  for (const text of ["", "5", "256", "7.5", "wide"]) assert.equal(typedWidth(text), undefined);
});

test("input typed while a width saves moves to the new revision only if nothing else changed", () => {
  const draft = { sheet: "Budget", cell: "A1", base: "old", text: "x" };
  assert.equal(rebaseCell(draft, { previous: "old", revision: "new" })?.base, "new");
  // An agent edit came in between, so the cell save must still report the conflict.
  assert.equal(rebaseCell(draft, { previous: "agent", revision: "new" })?.base, "old");
  assert.equal(rebaseCell(undefined, { previous: "old", revision: "new" }), undefined);
});
