import { home } from "./home";
import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, readFile, realpath, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import ExcelJS from "exceljs";
import { strFromU8, unzipSync } from "fflate";
import { spreadsheetOp } from "../shared/spreadsheet";
import type { PluginServerContext } from "@getpaseo/plugin/server";
// @ts-expect-error Plain JS fixture script shared with QA.
import { writeLisbonBudget } from "../scripts/spreadsheet.mjs";
import {
  exportSpreadsheet,
  initializeSpreadsheet,
  readSpreadsheet,
  spreadsheetFolder,
  spreadsheetStill,
  undoSpreadsheet,
  viewSpreadsheet,
  editSpreadsheet,
} from "../server/spreadsheet";
import { archive, previewHistory } from "../server/revisions";
import { ChangedDesign, sourceRevision } from "../server/files";
import { confirmDelete, prepareDelete } from "../server/delete";
import { gallery } from "../server/gallery";
import { continueIn, readArchive } from "../server/library";
import { spreadsheetTools, withSpreadsheetTools } from "../server/spreadsheet-tools";

// Paseo 0.21.5 rejects MCP request bodies over 100 KiB with HTTP 413 (measured, see report).
const requestLimit = 102_400;

async function workspace(t: TestContext, rows = 20) {
  const root = await mkdtemp(join(tmpdir(), "sheet-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir: string = await writeLisbonBudget(root, rows);
  const paseo = {
    workspaces: { ref: () => ({ refresh: async () => ({}), directory: root, projectId: "trip" }) },
  };
  const context = { agent: { id: "chat", workspaceId: "studio" }, paseo } as never;
  const [read, edit, exporter] = spreadsheetTools;
  const call = async (tool: typeof read, input: object) => {
    assert.ok(JSON.stringify(input).length < requestLimit);
    const result = await tool.execute(tool.input.parse(input) as never, context);
    const text = result.text ?? "";
    return { ...result, text, json: result.isError ? undefined : JSON.parse(text) };
  };
  return {
    root,
    dir,
    read: (input: object) => call(read, { key: "lisbon-budget", ...input }),
    edit: (input: object) => call(edit, { key: "lisbon-budget", ...input }),
    export: () => call(exporter, { key: "lisbon-budget" }),
    file: (name: string) => readFile(join(dir, name), "utf8"),
    xlsx: () => readFile(join(dir, "lisbon-trip-budget.xlsx")),
  };
}
async function workbook(path: string) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(path);
  return book;
}
// Lines Git reports as added and removed between two versions of a file.
async function gitDiff(t: TestContext, a: string, b: string) {
  const dir = await mkdtemp(join(tmpdir(), "sheet-diff-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "a"), a);
  await writeFile(join(dir, "b"), b);
  const out = spawnSync("git", ["diff", "--no-index", "--numstat", "a", "b"], { cwd: dir, encoding: "utf8" });
  const [added = 0, removed = 0] = out.stdout.trim().split(/\s+/).map(Number);
  return { added, removed };
}

test("the export reopens in a second library with formulas, values and formats", async (t) => {
  const { root, dir } = await workspace(t);
  const path = await exportSpreadsheet(root, "lisbon-budget");
  assert.equal(path, join(await realpath(dir), "lisbon-trip-budget.xlsx"));
  const book = await workbook(path);
  assert.deepEqual(
    book.worksheets.map((s) => s.name),
    ["Budget", "Rates"],
  );
  const budget = book.getWorksheet("Budget")!;
  assert.deepEqual(budget.getCell("A2").value, new Date(Date.UTC(2027, 4, 1)));
  assert.equal(budget.getCell("A2").numFmt, "yyyy-mm-dd");
  assert.deepEqual(budget.getCell("E2").value, {
    formula: "_xlfn.XLOOKUP(B2,Rates!A:A,Rates!B:B)",
    result: 45,
  });
  assert.equal(budget.getCell("E2").numFmt, '#,##0.00 "€"');
  assert.deepEqual(budget.getCell("F2").value, { formula: 'IF(D2>E2,"over","ok")', result: "ok" });
  const total = budget.getCell("D22").value as { formula: string; result: number };
  assert.equal(total.formula, "SUM(D2:D21)");
  const expected = Array.from({ length: 20 }, (_, i) => ((i * 37) % 9000) / 100 + 2);
  assert.equal(total.result.toFixed(2), expected.reduce((a, b) => a + b).toFixed(2));
  assert.equal((budget.getCell("D23").value as { result: number }).result, total.result / 20);
  assert.equal((budget.getCell("D24").value as { result: number }).result, 45);
});

test("one source gives the same export bytes, also after moving the folder", async (t) => {
  const { root, dir } = await workspace(t);
  const first = await readFile(await exportSpreadsheet(root, "lisbon-budget"));
  await unlink(join(dir, "lisbon-trip-budget.xlsx"));
  const second = await readFile(await exportSpreadsheet(root, "lisbon-budget"));
  assert.ok(first.equals(second));
  const other = await mkdtemp(join(tmpdir(), "sheet-moved-"));
  t.after(() => rm(other, { recursive: true, force: true }));
  await cp(dir, join(other, "artifacts/spreadsheets/lisbon-budget"), { recursive: true });
  for (const name of await readdir(dir))
    if (!name.endsWith(".xlsx")) assert.doesNotMatch(await readFile(join(dir, name), "utf8"), /\/(Users|tmp|var|private)\//);
  const moved = await readFile(await exportSpreadsheet(other, "lisbon-budget"));
  assert.ok(first.equals(moved));
  assert.equal(
    (await readSpreadsheet(other, "lisbon-budget")).revision,
    (await readSpreadsheet(root, "lisbon-budget")).revision,
  );
});

test("an agent edits one cell and adds a row of a sheet over the request limit", async (t) => {
  const f = await workspace(t, 2000);
  const source = await f.file("budget.jsonl");
  const rates = await f.file("rates.jsonl");
  assert.ok(Buffer.byteLength(source) > 2.5 * requestLimit, "source well over the limit");

  const page = await f.read({ sheet: "Budget", fromRow: 1990, toRow: 2004 });
  assert.equal(page.json.sheets[0].lastRow, 2004);
  assert.deepEqual(
    page.json.rows.map((r: { row: number }) => r.row),
    [1990, 1991, 1992, 1993, 1994, 1995, 1996, 1997, 1998, 1999, 2000, 2001, 2002, 2003, 2004],
  );
  assert.equal(page.json.rows.at(-3).cells.D, "=SUM(D2:D2001)");
  assert.ok(page.text.length < 10_000);
  const all = await f.read({ fromRow: 1, toRow: 2004 });
  assert.equal(all.text, "Too many cells for one read. Request fewer rows and retry.");

  const set = await f.edit({
    base: page.json.revision,
    ops: [{ op: "set", sheet: "Budget", cell: "D2001", values: [[999]] }],
  });
  assert.equal(set.isError, undefined, set.text);
  assert.equal(set.json.cells[0].value, "999.00 €");
  const afterSet = await f.file("budget.jsonl");
  const original = JSON.parse(source.split("\n")[2000]);
  original.D = "999";
  assert.equal(afterSet.split("\n")[2000], JSON.stringify(original));
  assert.deepEqual(await gitDiff(t, source, afterSet), { added: 1, removed: 1 });

  const added = await f.edit({
    base: set.json.revision,
    ops: [
      {
        op: "insertRows",
        sheet: "Budget",
        before: 2001,
        rows: [["2027-05-30", "Food", "Custard tarts to take home", 12.5, "=XLOOKUP(B2001,Rates!A:A,Rates!B:B)", '=IF(D2001>E2001,"over","ok")']],
      },
    ],
  });
  assert.equal(added.isError, undefined, added.text);
  const tail = await f.read({ fromRow: 2000, toRow: 2005 });
  const rows = Object.fromEntries(tail.json.rows.map((r: { row: number }) => [r.row, r]));
  assert.equal(rows[2001].cells.C, "Custard tarts to take home");
  assert.equal(rows[2002].cells.F, '=IF(D2002>E2002,"over","ok")');
  assert.equal(rows[2003].cells.D, "=SUM(D2:D2002)", "the total expands");
  assert.equal(rows[2001].values.F, "ok");
  assert.equal(await f.file("rates.jsonl"), rates);
  await assert.rejects(readFile(join(f.dir, "lisbon-trip-budget.xlsx")), { code: "ENOENT" });

  const exported = await f.export();
  assert.equal(exported.isError, undefined, exported.text);
  assert.equal(exported.json.file, "lisbon-trip-budget.xlsx");
  const book = await workbook(join(f.dir, "lisbon-trip-budget.xlsx"));
  assert.deepEqual(book.getWorksheet("Budget")!.getCell("C2001").value, "Custard tarts to take home");
  assert.equal(
    (book.getWorksheet("Budget")!.getCell("D2003").value as { formula: string }).formula,
    "SUM(D2:D2002)",
  );
});

test("save never touches the xlsx; Export writes the same bytes for the same source", async (t) => {
  const f = await workspace(t);
  const { json } = await f.read({});
  await writeFile(join(f.dir, "lisbon-trip-budget.xlsx"), "edited in another app");
  const first = await f.edit({ base: json.revision, ops: [{ op: "set", sheet: "Budget", cell: "D2", values: [["3"]] }] });
  assert.equal(first.isError, undefined, first.text);
  assert.equal(first.json.export, undefined);
  assert.equal(await f.file("lisbon-trip-budget.xlsx"), "edited in another app", "a changed export is no conflict");

  await unlink(join(f.dir, "lisbon-trip-budget.xlsx"));
  const second = await f.edit({ base: first.json.revision, ops: [{ op: "set", sheet: "Budget", cell: "D3", values: [["4"]] }] });
  assert.equal(second.isError, undefined, "a deleted export is no conflict");
  await assert.rejects(readFile(join(f.dir, "lisbon-trip-budget.xlsx")), { code: "ENOENT" });

  assert.equal((await f.export()).json.file, "lisbon-trip-budget.xlsx");
  const once = await f.xlsx();
  await unlink(join(f.dir, "lisbon-trip-budget.xlsx"));
  await f.export();
  assert.ok((await f.xlsx()).equals(once), "byte-identical");
  assert.equal((await f.read({})).json.revision, second.json.revision, "the export is not part of the revision");
});

test("a stale base or bad input keeps the source and explains how to recover", async (t) => {
  const f = await workspace(t);
  const { json } = await f.read({});
  const before = await f.file("budget.jsonl");
  await f.edit({ base: json.revision, ops: [{ op: "set", sheet: "Budget", cell: "C2", values: [["Coffee"]] }] });
  const stale = await f.edit({ base: json.revision, ops: [{ op: "set", sheet: "Budget", cell: "C3", values: [["Tea"]] }] });
  assert.equal(stale.isError, true);
  assert.match(stale.text, /read_spreadsheet again/);
  const fresh = (await f.read({})).json.revision;
  const sheet = await f.edit({ base: fresh, ops: [{ op: "set", sheet: "Costs", cell: "C3", values: [["x"]] }] });
  assert.equal(sheet.text, 'No sheet named "Costs". Sheets: Budget, Rates.');
  assert.deepEqual(await gitDiff(t, before, await f.file("budget.jsonl")), { added: 1, removed: 1 });
});

test("every interactive workspace chat gets all spreadsheet tools, even before the first sheet", async (t) => {
  const { root } = await workspace(t);
  let hook: Function | undefined;
  const server = withSpreadsheetTools({
    addHook: (_: string, handler: Function) => ((hook = handler), () => {}),
  } as unknown as PluginServerContext);
  server.addHook("agent.open.before", async ({ request }) => ({ ...request, tools: [...request.tools, "design-tool" as never] }));
  const request = {
    purpose: "interactive",
    workspaceId: "studio",
    background: false,
    tools: [],
    capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true },
  };
  const names = async (cwd: string, extra = {}) =>
    ((await hook!({ request: { ...request, cwd, ...extra } }, {})).tools as (string | { name: string })[]).map(
      (tool) => (typeof tool === "string" ? tool : tool.name),
    );
  assert.deepEqual(await names(root), [
    "design-tool",
    "paseo_artifacts_read_spreadsheet",
    "paseo_artifacts_edit_spreadsheet",
    "paseo_artifacts_export_spreadsheet",
    "paseo_artifacts_import_spreadsheet",
  ]);
  // A chat opened before the first sheet can still edit one imported or created later.
  assert.deepEqual(await names(tmpdir()), await names(root));
  assert.deepEqual(await names(tmpdir(), { workspaceId: null }), ["design-tool"]);
  assert.deepEqual(await names(tmpdir(), {
    capabilities: { tools: true, disabledTools: ["paseo_artifacts_import_spreadsheet"] },
  }), [
    "design-tool",
    "paseo_artifacts_read_spreadsheet",
    "paseo_artifacts_edit_spreadsheet",
    "paseo_artifacts_export_spreadsheet",
  ]);
  assert.deepEqual(await names(root, { background: true }), ["design-tool"]);
  await spreadsheetFolder(root, "lisbon-budget");
});

test("with no spreadsheet yet, the tools say so and how to get one", async () => {
  const root = await mkdtemp(join(tmpdir(), "no-sheets-"));
  const paseo = {
    workspaces: { ref: () => ({ directory: root, projectId: "trip", refresh: async () => true }) },
  };
  const context = { agent: { id: "chat-l16", workspaceId: "studio" }, paseo } as never;
  const tool = (name: string) => spreadsheetTools.find((t) => t.name === name)!;
  const inputs: Record<string, object> = {
    paseo_artifacts_read_spreadsheet: { key: "market-stalls" },
    paseo_artifacts_edit_spreadsheet: {
      key: "market-stalls",
      base: "0".repeat(64),
      ops: [{ op: "set", sheet: "Sheet1", cell: "A1", values: [["x"]] }],
    },
    paseo_artifacts_export_spreadsheet: { key: "market-stalls" },
  };
  for (const [name, input] of Object.entries(inputs)) {
    const result = (await tool(name).execute(input as never, context)) as { isError?: boolean; text: string };
    assert.equal(result.isError, true, name);
    assert.equal(
      result.text,
      "This workspace has no Artifacts spreadsheets yet. Import a .csv or .xlsx, or create a spreadsheet in Artifacts, then retry.",
      name,
    );
  }
  assert.deepEqual(await readdir(root), [], "nothing is created");
});

const id = "5b0f2a52-3c1e-4d8a-9a51-6f1e2d3c4b5a";
const sources = (f: { file: (name: string) => Promise<string> }) =>
  Promise.all(["spreadsheet.json", "budget.jsonl", "rates.jsonl"].map(f.file));

test("undo restores the exact source without touching the xlsx, and Export matches", async (t) => {
  const f = await workspace(t);
  await exportSpreadsheet(f.root, "lisbon-budget");
  const original = { source: await sources(f), xlsx: await f.xlsx() };
  await writeFile(join(f.dir, "lisbon-trip-budget.xlsx"), "stale copy");
  const { json } = await f.read({});
  const edited = await f.edit({
    base: json.revision,
    ops: [
      { op: "set", sheet: "Budget", cell: "D2", values: [["500"]] },
      { op: "insertRows", sheet: "Budget", before: 5, rows: [["2027-05-30", "Food", "Market lunch", "9"]] },
    ],
  });
  assert.equal(edited.isError, undefined, edited.text);
  const changed = { source: await sources(f) };
  assert.notDeepEqual(changed.source, original.source);

  const undone = await undoSpreadsheet(f.root, "trip", "lisbon-budget", edited.json.revision, "undo");
  assert.deepEqual(await sources(f), original.source);
  assert.equal(await f.file("lisbon-trip-budget.xlsx"), "stale copy", "undo leaves the export alone");
  await f.export();
  assert.ok((await f.xlsx()).equals(original.xlsx), "byte-identical export after undo");
  assert.equal(undone.revision, json.revision);
  assert.equal(undone.undo, false);
  assert.equal(undone.redo, true);

  await undoSpreadsheet(f.root, "trip", "lisbon-budget", undone.revision, "redo");
  assert.deepEqual(await sources(f), changed.source);
});

test("undo refuses a stale base and leaves files alone", async (t) => {
  const f = await workspace(t);
  const { json } = await f.read({});
  const first = await f.edit({ base: json.revision, ops: [{ op: "set", sheet: "Budget", cell: "C2", values: [["Coffee"]] }] });
  const second = await f.edit({ base: first.json.revision, ops: [{ op: "set", sheet: "Budget", cell: "C3", values: [["Tea"]] }] });
  const now = await sources(f);
  await assert.rejects(
    undoSpreadsheet(f.root, "trip", "lisbon-budget", first.json.revision, "undo"),
    ChangedDesign,
  );
  assert.deepEqual(await sources(f), now);
  await f.export();
  await unlink(join(f.dir, "lisbon-trip-budget.xlsx"));
  const undone = await undoSpreadsheet(f.root, "trip", "lisbon-budget", second.json.revision, "undo");
  assert.equal(undone.revision, first.json.revision, "a deleted export is no conflict");
  await assert.rejects(f.xlsx(), { code: "ENOENT" });
});

test("history holds only the readable source, never the xlsx", async (t) => {
  const f = await workspace(t);
  const { json } = await f.read({});
  await f.edit({ base: json.revision, ops: [{ op: "set", sheet: "Budget", cell: "D2", values: [["3"]] }] });
  await f.export();
  const store = join(home, "plugin-data", "paseo-artifacts");
  const objects: string[] = [];
  for (const project of await readdir(store))
    for (const name of await readdir(join(store, project, id, "objects")).catch(() => []))
      objects.push(await readFile(join(store, project, id, "objects", name), "utf8"));
  assert.ok(objects.length > 0);
  assert.ok(objects.every((o) => !o.startsWith("PK")), "no binary in the revision store");
  const names = new Set(
    objects.flatMap((o) => {
      try {
        const index = JSON.parse(o);
        return index && typeof index === "object" && !("artifactId" in index) ? Object.keys(index) : [];
      } catch {
        return [];
      }
    }),
  );
  assert.deepEqual([...names].sort(), ["budget.jsonl", "rates.jsonl", "spreadsheet.json"]);
});

test("a spreadsheet restores after its workspace is archived", async (t) => {
  const f = await workspace(t);
  const { json } = await f.read({});
  const edited = await f.edit({ base: json.revision, ops: [{ op: "set", sheet: "Budget", cell: "C2", values: [["Ferry to Cacilhas"]] }] });
  await f.export();
  const saved = { source: await sources(f), xlsx: await f.xlsx() };
  const still = await spreadsheetStill(await realpath(f.dir));
  await archive("trip", f.root, "Lisbon worktree");
  await rm(join(f.root, "artifacts"), { recursive: true });

  const other = await mkdtemp(join(tmpdir(), "sheet-restore-"));
  t.after(() => rm(other, { recursive: true, force: true }));
  const item = {
    type: "spreadsheet" as const,
    edited: Date.now(),
    project: "trip",
    name: "Lisbon worktree",
    workspace: sourceRevision(f.root),
    artifactId: id,
    title: "Lisbon trip budget",
    snapshot: edited.json.revision,
  };
  const { inspectArchive } = await import("../shared/library");
  const preview = inspectArchive.output.parse(await readArchive(item, 0, true));
  assert.deepEqual(preview.still, still);
  const dest = { root: other, project: "trip" };
  const { key, artifactId } = await continueIn({ archive: item }, dest, async () => false);
  assert.deepEqual([key, artifactId], ["lisbon-budget", id], "the archived name and identity return");
  const dir = await spreadsheetFolder(other, key);
  const restored = (name: string) => readFile(join(dir, name), "utf8");
  assert.deepEqual(await sources({ file: restored }), saved.source);
  await assert.rejects(readFile(join(dir, key + ".xlsx")), { code: "ENOENT" });
  assert.ok((await readFile(await exportSpreadsheet(other, key))).equals(saved.xlsx));
  await assert.rejects(continueIn({ archive: { ...item, snapshot: json.revision } }, dest, async () => false), ChangedDesign);
  // Restoring again while the first copy is live makes a renamed copy with its own identity.
  const again = await continueIn({ archive: item }, dest, async () => true);
  assert.equal(again.key, "lisbon-budget-2");
  assert.notEqual(again.artifactId, id);
  const manifest = JSON.parse(await readFile(join(await spreadsheetFolder(other, again.key), "spreadsheet.json"), "utf8"));
  assert.equal(manifest.artifactId, again.artifactId);
});

test("an oversized sheet says so with the limit", async (t) => {
  const f = await workspace(t);
  const big = await f.file("budget.jsonl");
  await writeFile(join(f.dir, "budget.jsonl"), big.repeat(Math.ceil(2_000_001 / big.length)));
  const read = await f.read({});
  assert.equal(read.text, "Spreadsheet too large: budget.jsonl is over the 2 MB limit per sheet. Split it into more sheets.");
});

test("an insert adds lines without rewriting unrelated rows", async (t) => {
  const f = await workspace(t);
  const dir = await spreadsheetFolder(f.root, "lisbon-budget");
  // A values-only log: only references that really move may change.
  const log = ['{"A":"Stop","B":"Minutes"}', ...Array.from({ length: 2000 }, (_, i) => JSON.stringify({ A: "Stop " + (i + 1), B: String(i % 60) })), "", '{"A":"Total","B":"=SUM(B2:B2001)"}'].join("\n") + "\n";
  const manifest = JSON.parse(await f.file("spreadsheet.json"));
  manifest.sheets.push({ name: "Walks", file: "walks.jsonl" });
  await writeFile(join(dir, "spreadsheet.json"), JSON.stringify(manifest, null, 2) + "\n");
  await writeFile(join(dir, "walks.jsonl"), log);
  await f.read({ sheet: "Walks", fromRow: 3, toRow: 3 });
  const { json } = await f.read({ sheet: "Walks", fromRow: 2000, toRow: 2010 });
  assert.equal(json.sheets[2].lastRow, 2003);
  const added = await f.edit({ base: json.revision, ops: [{ op: "insertRows", sheet: "Walks", before: 3, rows: [["Miradouro", "25"]] }] });
  assert.equal(added.isError, undefined, added.text);
  const after = await f.file("walks.jsonl");
  assert.deepEqual(await gitDiff(t, log, after), { added: 2, removed: 1 }, "the new row and the total");
  assert.equal(after.split("\n")[2003], '{"A":"Total","B":"=SUM(B2:B2002)"}');
  assert.equal(after.split("\n")[2002], "", "an empty row stays a blank line");
});

test("results report final addresses, and engine errors pass through", async (t) => {
  const f = await workspace(t);
  const { json } = await f.read({});
  const both = await f.edit({
    base: json.revision,
    ops: [
      { op: "set", sheet: "Budget", cell: "D5", values: [[999]] },
      { op: "insertRows", sheet: "Budget", before: 5, rows: [["2027-05-30", "Food", "Tarts", 12.5]] },
    ],
  });
  assert.deepEqual(
    both.json.cells.filter((c: { cell: string }) => c.cell.startsWith("D")),
    [
      { sheet: "Budget", cell: "D6", value: "999.00 €" },
      { sheet: "Budget", cell: "D5", value: "12.50 €" },
    ],
  );
  const wide = await f.edit({ base: both.json.revision, ops: [{ op: "set", sheet: "Budget", cell: "ZZZ1", values: [["x"]] }] });
  assert.equal(wide.text, "Op 1 (set on Budget): Invalid column");
  const deep = await f.edit({ base: both.json.revision, ops: [{ op: "set", sheet: "Budget", cell: "A2000000", values: [["x"]] }] });
  assert.equal(deep.text, "Op 1 (set on Budget): Invalid row");
});

test("spreadsheet set and insertRows save one summary per revision", async (t) => {
  const f = await workspace(t);
  const base = (await f.read({})).json.revision;
  const set = await f.edit({
    base,
    summary: "Updated ferry costs",
    ops: [{ op: "set", sheet: "Budget", cell: "D2", values: [[19]] }],
  });
  assert.ok(!set.isError, set.text);
  const insert = await f.edit({
    base: set.json.revision,
    summary: "Added a museum visit",
    ops: [{ op: "insertRows", sheet: "Budget", before: 3, rows: [["2027-05-01", "Visit", "Museum", 10]] }],
  });
  assert.ok(!insert.isError, insert.text);
  const history = await previewHistory("trip", id, sourceRevision(f.root));
  assert.deepEqual(history?.entries.slice(-2).map(e => [e.after, e.summary]), [
    [set.json.revision, "Updated ferry costs"],
    [insert.json.revision, "Added a museum visit"],
  ]);
});

test("a sheet created from a brief takes the agent's short title on its first edit only", async (t) => {
  const { root } = await workspace(t);
  const brief = "Create a small synthetic budget spreadsheet for a weekend in Porto with transport, stay and food rows";
  const key = await initializeSpreadsheet(root, brief.slice(0, 63) + "…");
  const paseo = { workspaces: { ref: () => ({ refresh: async () => ({}), directory: root, projectId: "trip" }) } };
  const context = { agent: { id: "chat", workspaceId: "studio" }, paseo } as never;
  const edit = spreadsheetTools[1];
  const title = async () => JSON.parse(await readFile(join(await spreadsheetFolder(root, key), "spreadsheet.json"), "utf8")).title;
  const revision = async () => JSON.parse((await spreadsheetTools[0].execute({ key } as never, context)).text!).revision;
  const first = await edit.execute(
    edit.input.parse({ key, base: await revision(), title: "Porto budget", ops: [{ op: "set", sheet: "Sheet1", cell: "A1", values: [["Item"]] }] }) as never,
    context,
  );
  assert.equal(first.isError, undefined);
  assert.equal(await title(), "Porto budget");
  const later = await edit.execute(
    edit.input.parse({ key, base: await revision(), title: "Renamed later", ops: [{ op: "set", sheet: "Sheet1", cell: "A2", values: [["Train"]] }] }) as never,
    context,
  );
  assert.equal(await title(), "Porto budget", "a later edit keeps the title");
  // The agent is told, so it doesn't report a rename that didn't happen.
  assert.match(later.text!, /Title unchanged: this sheet is already named "Porto budget"\./);
  assert.doesNotMatch(first.text!, /Title unchanged/);
  assert.match(JSON.parse(first.text!).open, /^"Porto budget" opens in the Artifacts tab under that title\. Name it by title; don't write links or URLs to it\./);
  // Emptying the sheet doesn't make it new again.
  for (const cell of ["A1", "A2"])
    await edit.execute(
      edit.input.parse({ key, base: await revision(), ops: [{ op: "set", sheet: "Sheet1", cell, values: [[null]] }] }) as never,
      context,
    );
  await edit.execute(
    edit.input.parse({ key, base: await revision(), title: "Renamed after clearing", ops: [{ op: "set", sheet: "Sheet1", cell: "A1", values: [["Item"]] }] }) as never,
    context,
  );
  assert.equal(await title(), "Porto budget", "a cleared sheet keeps its title");
});

test("a sheet renamed after an export exports under its new title, and Delete takes both", async (t) => {
  const { root } = await workspace(t);
  const key = await initializeSpreadsheet(root, "A budget for a weekend in Porto with transport and food…");
  const paseo = { workspaces: { ref: () => ({ refresh: async () => ({}), directory: root, projectId: "trip" }) } };
  const context = { agent: { id: "chat", workspaceId: "studio" }, paseo } as never;
  const [read, edit] = spreadsheetTools;
  const dir = await spreadsheetFolder(root, key);
  const before = await exportSpreadsheet(root, key);
  assert.equal(basename(before), "a-budget-for-a-weekend-in-porto-with.xlsx");
  const bytes = await readFile(before);
  assert.equal((await stat(before)).mode & 0o777, 0o644 & ~process.umask(), "shareable");
  const base = JSON.parse((await read.execute({ key } as never, context)).text!).revision;
  await edit.execute(edit.input.parse({ key, base, title: "Porto budget", ops: [{ op: "set", sheet: "Sheet1", cell: "A1", values: [["Train"]] }] }) as never, context);
  assert.equal(basename(await exportSpreadsheet(root, key)), "porto-budget.xlsx");
  assert.deepEqual(await readFile(before), bytes, "the earlier export is untouched");
  const artifactId = (await gallery(root, root)).find((item) => item.key === key)!.artifactId!;
  await confirmDelete(await prepareDelete({ root, project: "trip", type: "spreadsheet", key, artifactId }), true, async () => false);
  await assert.rejects(readdir(dir), { code: "ENOENT" });
});

test("the <key>.xlsx an earlier build wrote unrecorded is adopted by Export and Delete, nothing else", async (t) => {
  for (const action of ["export", "delete"] as const) {
    const { root, dir } = await workspace(t);
    const artifactId = (await gallery(root, root)).find((item) => item.key === "lisbon-budget")!.artifactId!;
    const source = { root, project: root, type: "spreadsheet" as const, key: "lisbon-budget", artifactId };
    // a8b736f named the export after the key: exportName = (key) => key + ".xlsx".
    await writeFile(join(dir, "lisbon-budget.xlsx"), "written by the earlier build");
    if (action === "export") {
      assert.equal(basename(await exportSpreadsheet(root, "lisbon-budget")), "lisbon-trip-budget.xlsx");
      assert.equal(await readFile(join(dir, "lisbon-budget.xlsx"), "utf8"), "written by the earlier build");
    }
    // Only that exact name: a near miss, or a title-named file the old build never wrote, is the user's.
    for (const mine of ["lisbon-budget-old.xlsx", ...(action === "delete" ? ["lisbon-trip-budget.xlsx"] : [])]) {
      await writeFile(join(dir, mine), "mine");
      await assert.rejects(
        async () => confirmDelete(await prepareDelete(source), true, async () => false),
        new RegExp(mine.replace(/\./g, "\\.")),
      );
      await unlink(join(dir, mine));
    }
    await confirmDelete(await prepareDelete(source), true, async () => false);
    await assert.rejects(readdir(dir), { code: "ENOENT" });
  }
});

test("two sheets with one title each export the plain name into their own folder", async (t) => {
  const { root } = await workspace(t);
  const first = await initializeSpreadsheet(root, "Porto budget");
  const second = await initializeSpreadsheet(root, "Porto budget");
  assert.notEqual(await spreadsheetFolder(root, first), await spreadsheetFolder(root, second));
  assert.equal(basename(await exportSpreadsheet(root, first)), "porto-budget.xlsx");
  assert.equal(basename(await exportSpreadsheet(root, second)), "porto-budget.xlsx");
});

test("#7: a spreadsheet exports under its title, and Delete takes only that export with it", async (t) => {
  const { root, dir } = await workspace(t);
  const artifactId = (await gallery(root, root)).find((item) => item.key === "lisbon-budget")!.artifactId!;
  const source = { root, project: root, type: "spreadsheet" as const, key: "lisbon-budget", artifactId };
  const path = await exportSpreadsheet(root, "lisbon-budget");
  assert.equal(path, join(await realpath(dir), "lisbon-trip-budget.xlsx"));
  // Delete refuses, naming the user's workbook, and leaves everything.
  await writeFile(join(dir, "My own budget (from Excel).xlsx"), "mine");
  await assert.rejects(
    async () => confirmDelete(await prepareDelete(source), true, async () => false),
    /My own budget \(from Excel\)\.xlsx/,
  );
  assert.equal(await readFile(join(dir, "My own budget (from Excel).xlsx"), "utf8"), "mine");
  await unlink(join(dir, "My own budget (from Excel).xlsx"));
  await confirmDelete(await prepareDelete(source), true, async () => false);
  await assert.rejects(readdir(dir), { code: "ENOENT" });
});

test("columns fit their content on the grid and in Excel, from the default up to 40 characters", async (t) => {
  const { root } = await workspace(t);
  const key = await initializeSpreadsheet(root, "Ferry costs");
  const view = (from = 1) => viewSpreadsheet(root, "trip", key, undefined, from, from + 49);
  // An empty sheet keeps the default width everywhere.
  const empty = await view();
  assert.deepEqual(empty.widths, {});
  const header = "Estimated cost per person (EUR)"; // 31 characters, header only
  const long = "Pastéis de nata at the bakery by the tram stop, the best in the whole city";
  await editSpreadsheet(root, "trip", key, empty.revision, [
    { op: "set", sheet: "Sheet1", cell: "A1", values: [[header, "Cost", "Notes"], [null, 240, "Short"], [null, 1234.5, null]] },
    { op: "set", sheet: "Sheet1", cell: "C120", values: [[long]] },
  ].map((op) => spreadsheetOp.parse(op)));
  // The fit covers the whole sheet, not just the rows on screen.
  const widths = { A: header.length + 2, C: 40 };
  assert.deepEqual((await view()).widths, widths, "numbers and short text keep the default");
  assert.deepEqual((await view(100)).widths, widths);
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(await exportSpreadsheet(root, key));
  const sheet = book.worksheets[0]!;
  const excel = (n: number) => sheet.getColumn(n).width;
  assert.ok(Math.abs(excel(1)! - widths.A) <= 1, `A is ${excel(1)} wide in Excel`);
  assert.ok(Math.abs(excel(3)! - 40) <= 1, `C is ${excel(3)} wide in Excel`);
  assert.equal(Math.round(excel(2)!), 12, "the numeric column gets the grid's default in Excel");
});

test("every used column opens in Excel at least as wide as the grid's 12-character default", async (t) => {
  const { root } = await workspace(t);
  const key = await initializeSpreadsheet(root, "Festival");
  const { revision } = await viewSpreadsheet(root, "trip", key, undefined, 1, 50);
  await editSpreadsheet(root, "trip", key, revision, [
    { op: "set", sheet: "Sheet1", cell: "A1", values: [["Day", "Act", "Date", "Price"], ["Fri", "Band", "2027-05-01", 18]] },
  ].map((op) => spreadsheetOp.parse(op)));
  for (const name of [key, "lisbon-budget"]) {
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile(await exportSpreadsheet(root, name));
    const sheet = book.worksheets[0]!;
    for (let n = 1; n <= sheet.actualColumnCount; n++)
      assert.ok((sheet.getColumn(n).width ?? 0) >= 11.9, `${name} column ${n} is ${sheet.getColumn(n).width} wide in Excel`);
  }
});

// What the grid shows for 1235.5 in a column stored with each format, and what the export stores.
async function shownAs(root: string, formats: string[]) {
  const key = await initializeSpreadsheet(root, "Rates " + formats.length);
  const { revision } = await viewSpreadsheet(root, "trip", key, undefined, 1, 50);
  await editSpreadsheet(root, "trip", key, revision, [
    spreadsheetOp.parse({ op: "set", sheet: "Sheet1", cell: "A1", values: formats.map(() => [1235.5]) }),
  ]);
  const path = join(root, "artifacts/spreadsheets", key, "spreadsheet.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.sheets[0].cellFormats = Object.fromEntries(formats.map((format, i) => ["A" + (i + 1), format]));
  const stored = JSON.stringify(manifest);
  await writeFile(path, stored);
  const { rows } = await viewSpreadsheet(root, "trip", key, undefined, 1, 200);
  assert.equal(await readFile(path, "utf8"), stored, "opening a sheet must not rewrite it");
  return { key, path, stored, values: formats.map((_, i) => rows.find((r) => r.row === i + 1)!.cells.A.value) };
}

test("the grid shows amounts whose stored format has a bare currency symbol or code", async (t) => {
  const { root } = await workspace(t);
  const cases = {
    "£#,##0": ["£1,236", '"£"#,##0'],
    "¥#,##0.00": ["¥1,235.50", '"¥"#,##0.00'],
    "#,##0.00 ₹": ["1,235.50 ₹", '#,##0.00 "₹"'],
    "#,##0.00 kr": ["1,235.50 kr", '#,##0.00 "kr"'],
    "kr. #,##0.00": ["kr. 1,235.50", '"kr." #,##0.00'],
    "#,##0.00 zł": ["1,235.50 zł", '#,##0.00 "zł"'],
    "CHF #,##0.00": ["CHF 1,235.50", '"CHF" #,##0.00'],
    "SGD #,##0.00": ["SGD 1,235.50", '"SGD" #,##0.00'],
    "R$#,##0.00": ["R$1,235.50", '"R"$#,##0.00'],
    "0.0 °C": ["1235.5 °C", '0.0 "°C"'],
    "£#,##0;[Red]-£#,##0": ["£1,236", '"£"#,##0;[Red]-"£"#,##0'],
  };
  const { key, path, stored, values } = await shownAs(root, Object.keys(cases));
  assert.deepEqual(values, Object.values(cases).map(([value]) => value));
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(await exportSpreadsheet(root, key));
  assert.deepEqual(
    Object.keys(cases).map((_, i) => book.worksheets[0]!.getCell("A" + (i + 1)).numFmt),
    Object.values(cases).map(([, format]) => format),
  );
  assert.equal(await readFile(path, "utf8"), stored);
});

test("amounts with Excel's bracketed currency codes show in the grid, and the export keeps the codes", async (t) => {
  const { root } = await workspace(t);
  const cases = {
    "[$CHF] 0": "CHF 1236",
    "[$kr-41D] 0": "kr 1236",
    "#,##0.00 [$zł-415]": "1,235.50 zł",
    "[$R$-416]#,##0.00": "R$1,235.50",
    "#,##0.00\\ [$kr.-406]": "1,235.50 kr.",
    "#,##0.00[$ €-40C]": "1,235.50 €",
    "[$CHF-807] #,##0.00;[Red][$CHF-807] -#,##0.00": "CHF 1,235.50",
    '"net"[$CHF]0': "netCHF1236",
    "[$-409]#,##0": "1,236",
    "[$-409]d mmm yyyy": "19 May 1903",
    // These already worked.
    "[$£-809]#,##0": "£1,236",
    "[$€-407] 0": "€ 1236",
    "[Red]0": "1236",
    "[>100]0;[Red]0": "1236",
    "[h]:mm": "29652:00",
  };
  const formats = Object.keys(cases);
  const { key, path, stored, values } = await shownAs(root, formats);
  assert.deepEqual(values, Object.values(cases));
  const file = await exportSpreadsheet(root, key);
  const styles = strFromU8(unzipSync(new Uint8Array(await readFile(file)))["xl/styles.xml"]!);
  const codes = [...styles.matchAll(/formatCode="([^"]*)"/g)].map(([, code]) =>
    code!.replaceAll("&quot;", '"').replaceAll("&gt;", ">"));
  for (const format of formats) assert.ok(codes.includes(format), format + " is missing from the export");
  assert.equal(await readFile(path, "utf8"), stored);
});

test("a long or hostile format can't slow a sheet down", async (t) => {
  const { root } = await workspace(t);
  // The longest format a sheet can store, in shapes that make a careless pattern retry.
  const formats = ['"', "[", "[$", "[$a-", "kr", "£", "s", '"" ', "_", ";", "[$kr-41D]", "a/p", '"£', "0kr.", " "].map(
    (part) => part.repeat(255).slice(0, 255),
  );
  const start = performance.now();
  const { key } = await shownAs(root, Array.from({ length: 150 }, (_, i) => formats[i % formats.length]!));
  await exportSpreadsheet(root, key);
  const took = performance.now() - start;
  assert.ok(took < 2000, `150 formats took ${Math.round(took)} ms`);
});

test("formats that already worked keep showing the same", async (t) => {
  const { root } = await workspace(t);
  const cases = {
    "€#,##0.00": "€1,235.50",
    '"total h" 0 "d"': "total h 1236 d",
    "$#,##0.00": "$1,235.50",
    "0.0%": "123550.0%",
    "0.00E+00": "1.24E+03",
    General: "1235.5",
    "General €": "1235.5",
    "yyyy-mm-dd": "1903-05-19",
    "dddd, mmmm d": "Tuesday, May 19",
    "h:mm AM/PM": "12:00 PM",
    "h:mmAM/PM": "12:00PM",
    '€"net "0': "€net 1236",
    '0"net".0': "1235net.5",
    "€.00": "€.1236",
    "0.0_€": "1235.5 ",
    "[h]:mm:ss": "29652:00:00",
    'yyyy"年"m"月"': "1903年5月",
    "[$£-809]#,##0": "£1,236",
    "0\\x": "1236x",
    "@": "1236",
  };
  const { values } = await shownAs(root, Object.keys(cases));
  assert.deepEqual(values, Object.values(cases));
});

test("a width stored in the sheet wins over the fit", async (t) => {
  const { root } = await workspace(t);
  const { widths } = await viewSpreadsheet(root, "trip", "lisbon-budget", undefined, 1, 50);
  assert.equal(widths.A, 12);
  assert.equal(widths.C, 32);
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(await exportSpreadsheet(root, "lisbon-budget"));
  assert.equal(Math.round(book.worksheets[0]!.getColumn(3).width!), 32, "Excel gets the same characters");
});
