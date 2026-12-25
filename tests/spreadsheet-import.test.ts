import { home } from "./home";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, open, readFile, readdir, realpath, symlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { spreadsheetTools } from "../server/spreadsheet-tools";
import { columnLetters, spreadsheetOp } from "../shared/spreadsheet";
import { sourceRevision } from "../server/files";
import { continueIn } from "../server/library";
import { quickLook } from "../server/quick-look";
import {
  editSpreadsheet,
  initializeSpreadsheet,
  viewSpreadsheet,
  undoSpreadsheet,
  exportSpreadsheet,
  readSpreadsheet,
  spreadsheetFolder,
} from "../server/spreadsheet";
import { importSpreadsheet } from "../server/spreadsheet-import";

const project = "orchard";
const workspace = () => mkdtemp(join(home, "copy-"));
async function exported(root: string, key: string) {
  const result = new ExcelJS.Workbook();
  await result.xlsx.readFile(await exportSpreadsheet(root, key));
  return result;
}

test("CSV makes independent copies, keeps literal formulas and positional rows, and records just the file origin in history", async () => {
  const root = await workspace();
  await mkdir(join(root, "incoming"));
  const path = "incoming/August sales.csv";
  const bytes = Buffer.from(
    '\uFEFFCode,Value,Note\r\n0012,14.5,"pear, ""green"""\r\n\r\n=2+3,0,"two\nlines"\r\n',
  );
  await writeFile(join(root, path), bytes);
  const { key, artifactId, warnings } = await importSpreadsheet(root, project, path);
  assert.deepEqual(warnings, []);
  const dir = await spreadsheetFolder(root, key);
  const manifest = JSON.parse(await readFile(join(dir, "spreadsheet.json"), "utf8"));
  assert.equal(manifest.artifactId, artifactId);
  assert.deepEqual(
    (await readdir(dir)).sort(),
    [manifest.sheets[0].file, "spreadsheet.json"].sort(),
  );
  const { rows } = await readSpreadsheet(root, key);
  assert.deepEqual(
    rows.map((r) => r.row),
    [1, 2, 4],
  );
  assert.equal(rows[2].cells.A, "'=2+3");
  const sheet = (await exported(root, key)).worksheets[0];
  assert.deepEqual(
    ["A2", "B2", "C2"].map((ref) => sheet.getCell(ref).value),
    ["0012", 14.5, 'pear, "green"'],
  );
  assert.deepEqual(
    ["A4", "B4", "C4"].map((ref) => sheet.getCell(ref).value),
    ["=2+3", 0, "two\nlines"],
  );
  const log = JSON.parse(
    await readFile(
      join(home, "plugin-data/paseo-artifacts", sourceRevision(project), artifactId, "log.json"),
      "utf8",
    ),
  );
  assert.deepEqual(log.importedFrom, {
    name: "August sales.csv",
    digest: createHash("sha256").update(bytes).digest("hex"),
  });
  assert.ok(!JSON.stringify([log, manifest]).includes("incoming"));
  assert.ok(!manifest.importedFrom);
  const again = await importSpreadsheet(root, project, path);
  assert.notEqual(again.key, key);
  assert.notEqual(again.artifactId, artifactId);
  assert.deepEqual(await readFile(join(root, path)), bytes);
});

test("CSV imports __proto__ as a literal header without changing object prototypes", async () => {
  const root = await workspace();
  const before = Object.getOwnPropertyDescriptors(Object.prototype);
  await writeFile(join(root, "headers.csv"), "__proto__,constructor,prototype\npear,apple,plum\n");
  const { key } = await importSpreadsheet(root, project, "headers.csv");
  const { rows } = await readSpreadsheet(root, key);
  assert.deepEqual(rows.map(({ cells }) => [cells.A, cells.B, cells.C]), [
    ["__proto__", "constructor", "prototype"],
    ["pear", "apple", "plum"],
  ]);
  assert.deepEqual(Object.getOwnPropertyDescriptors(Object.prototype), before);
});

test("Excel import preserves typed text, dates, mixed formats, forward sheet references and recalculated caches", async () => {
  const root = await workspace();
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Expenses");
  sheet.addRow(["Account", "Amount", "Total", "Label"]);
  sheet.addRow([
    "0012",
    12.5,
    { formula: "B2*'Tax rates'!A1", result: 99 },
    { formula: '"Note"', result: "Note" },
  ]);
  sheet.addRow(["=2+3", new Date("2026-12-18T12:00:00Z"), true, "'leading"]);
  sheet.getCell("B2").numFmt = "$0.00";
  sheet.getCell("B3").numFmt = "yyyy-mm-dd";
  sheet.getCell("C2").numFmt = "0.00";
  const rates = book.addWorksheet("Tax rates");
  rates.getCell("A1").value = 0.2;
  rates.getCell("A1").numFmt = "0%";
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  await writeFile(join(root, "Book.xlsx"), bytes);
  const { key, sheets } = await importSpreadsheet(root, project, "Book.xlsx");
  assert.deepEqual(sheets, ["Expenses", "Tax rates"]);
  const view = await readSpreadsheet(root, key);
  assert.equal(view.rows[1].cells.C, "=B2*'Tax rates'!A1");
  assert.equal(view.rows[1].values?.C, "2.50");
  assert.equal(view.rows[1].cells.A, "'0012");
  assert.equal(view.rows[2].cells.A, "'=2+3");
  const out = await exported(root, key);
  const result = out.worksheets[0];
  assert.equal(result.getCell("A2").value, "0012");
  assert.equal(result.getCell("A3").value, "=2+3");
  assert.equal(result.getCell("B2").value, 12.5);
  assert.equal(result.getCell("B2").numFmt, "$0.00");
  assert.equal(result.getCell("B3").numFmt, "yyyy-mm-dd");
  assert.deepEqual(result.getCell("B3").value, new Date("2026-12-18T12:00:00Z"));
  assert.equal(result.getCell("C3").value, true);
  assert.deepEqual(result.getCell("C2").value, { formula: "B2*'Tax rates'!A1", result: 2.5 });
  assert.deepEqual(result.getCell("D2").value, { formula: '"Note"', result: "Note" });
  assert.equal(result.getCell("D3").value, "'leading");
  assert.equal(out.worksheets[1].getCell("A1").numFmt, "0%");
  assert.deepEqual(await readFile(join(root, "Book.xlsx")), bytes);
});

test("per-cell formats move with an inserted row and undo restores them", async () => {
  const root = await workspace(),
    book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Travel");
  sheet.addRow([10]);
  sheet.addRow([0.4]);
  sheet.getCell("A1").numFmt = "$0.00";
  sheet.getCell("A2").numFmt = "0.0%";
  await book.xlsx.writeFile(join(root, "Fees.xlsx"));
  const { key, revision } = await importSpreadsheet(root, project, "Fees.xlsx");
  const edit = await editSpreadsheet(root, project, key, revision, [
    { op: "insertRows", sheet: "Travel", before: 2, rows: [["14"]] },
  ]);
  assert.equal((await exported(root, key)).worksheets[0].getCell("A3").numFmt, "0.0%");
  await undoSpreadsheet(root, project, key, edit.revision, "undo");
  assert.equal((await exported(root, key)).worksheets[0].getCell("A2").numFmt, "0.0%");
});

async function invoke(root: string, path: string) {
  const tool = spreadsheetTools.find((t) => t.name === "paseo_artifacts_import_spreadsheet");
  assert.ok(tool, "Import tool is registered");
  const context = {
    agent: { id: "chat", workspaceId: "test" },
    paseo: {
      workspaces: {
        ref: (id: string) => {
          assert.equal(id, "test");
          return { refresh: async () => ({}), directory: root, projectId: project };
        },
      },
    },
  } as never;
  return tool.execute(tool.input.parse({ path }) as never, context);
}

test("the workspace tool explicitly warns about every unsupported Excel feature in the copy", async () => {
  const root = await workspace();
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Data");
  sheet.addRow([12, 34]);
  book.addWorksheet("Background", { state: "hidden" }).addRow([5]);
  sheet.addConditionalFormatting({
    ref: "A1:B1",
    rules: [
      {
        type: "cellIs",
        operator: "greaterThan",
        formulae: [0],
        priority: 1,
        style: { font: { bold: true } },
      },
    ],
  });
  const zip = unzipSync(new Uint8Array(await book.xlsx.writeBuffer()));
  for (const file of [
    "charts/chart1.xml",
    "pivotTables/pivotTable1.xml",
    "vbaProject.bin",
    "media/image1.png",
  ])
    zip["xl/" + file] = strToU8("synthetic");
  const bytes = Buffer.from(zipSync(zip));
  await writeFile(join(root, "Source.xlsx"), bytes);
  const result = await invoke(root, "Source.xlsx");
  assert.ok(!result.isError, result.text);
  assert.match(JSON.parse(result.text!).open, /^"Source" opens in the Artifacts tab under that title\. Name it by title; don't write links or URLs to it\./);
  const { warnings, key } = JSON.parse(result.text!);
  for (const feature of [
    "charts",
    "pivot tables",
    "macros",
    "images",
    "conditional formatting",
    "hidden sheets",
  ])
    assert.match(warnings.join(" "), new RegExp(feature, "i"));
  assert.equal((await readSpreadsheet(root, key)).rows[0].cells.B, "34");
  assert.deepEqual(await readFile(join(root, "Source.xlsx")), bytes);
});

test("import refuses redirected paths, malformed data and traversal without creating an artifact", async () => {
  const root = await workspace(),
    other = await workspace();
  const file = join(other, "Sales.csv");
  await writeFile(file, "secret,1");
  await symlink(other, join(root, "other"));
  await symlink(file, join(root, "link.csv"));
  await link(file, join(root, "hard.csv"));
  await writeFile(join(root, "bad.csv"), '"unterminated,1');
  await writeFile(join(root, "bad.xlsx"), "invalid");
  for (const path of [
    "../Sales.csv",
    "other/Sales.csv",
    "link.csv",
    "hard.csv",
    "C:\\Sales.csv",
    file,
    "bad.csv",
    "bad.xlsx",
    "missing.csv",
    "bad.txt",
  ]) {
    const result = await invoke(root, path);
    assert.ok(result.isError, path);
    assert.doesNotMatch(result.text!, /secret/);
  }
  assert.ok(!(await readdir(root)).includes("artifacts"));
  assert.equal(await readFile(file, "utf8"), "secret,1");
});

test("the 2 MB limit applies to expanded sheet rows and a failure leaves no partial copy", async () => {
  const root = await workspace();
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Small").addRow(["small"]);
  const big = book.addWorksheet("Big");
  for (let i = 0; i < 80; i++) big.addRow(["a".repeat(26000)]);
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  assert.ok(bytes.length < 2000000);
  await writeFile(join(root, "over.xlsx"), bytes);
  await writeFile(join(root, "over.csv"), "x".repeat(2000001));
  await writeFile(join(root, "expanded.csv"), "1\n".repeat(210000));
  for (const path of ["over.xlsx", "over.csv", "expanded.csv"]) {
    const result = await invoke(root, path);
    assert.ok(result.isError, path);
    assert.match(result.text!, /Spreadsheet too large.*2 MB/, path);
  }
  assert.ok(!(await readdir(root)).includes("artifacts"));
  assert.deepEqual(await readFile(join(root, "over.xlsx")), bytes);
});

test("an Excel file over the 128 MB package limit says so, on disk or unpacked", async () => {
  const root = await workspace();
  // A sparse file: refused from its size before any byte is read.
  const big = await open(join(root, "big.xlsx"), "w");
  await big.truncate(128_000_001);
  await big.close();
  // A small package that unpacks past the limit.
  await writeFile(
    join(root, "bomb.xlsx"),
    zipSync({ "xl/media/blank.bin": new Uint8Array(128_000_001) }, { level: 1 }),
  );
  for (const path of ["big.xlsx", "bomb.xlsx"]) {
    const result = await invoke(root, path);
    assert.ok(result.isError, path);
    assert.equal(
      result.text,
      `Excel file too large: ${path} is over the 128 MB limit for a workbook, including its unpacked contents. Save a copy without images or unused sheets, or export the data as CSV, then import again.`,
      path,
    );
  }
  assert.ok(!(await readdir(root)).includes("artifacts"));
});

test("opening a copy of an S1 export preserves literal text without doubling the quote prefix", async () => {
  const root = await workspace();
  await writeFile(join(root, "Codes.csv"), "0012,=3+4,Hello");
  const original = await importSpreadsheet(root, project, "Codes.csv");
  const path = await exportSpreadsheet(root, original.key);
  const { key } = await importSpreadsheet(root, project, relative(await realpath(root), path));
  const [sheet] = (await exported(root, key)).worksheets;
  assert.equal(sheet.getCell("A1").value, "0012");
  assert.equal(sheet.getCell("B1").value, "=3+4");
  assert.equal(sheet.getCell("C1").value, "Hello");
});

test("exported currency symbols are quoted under free format ids, and re-import keeps them", async () => {
  const root = await workspace();
  await writeFile(join(root, "Costs.csv"), "Rent,880.5,0.5,12,7\nTotal,,,3,8");
  const { key } = await importSpreadsheet(root, project, "Costs.csv");
  const { revision } = await viewSpreadsheet(root, project, key, undefined, 1, 50);
  await editSpreadsheet(root, project, key, revision, [
    spreadsheetOp.parse({ op: "set", sheet: "Sheet1", cell: "B2", values: [["=SUM(B1:B1)"]] }),
  ]);
  const path = join(root, "artifacts/spreadsheets", key, "spreadsheet.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.sheets[0].columns = { A: { width: 22 }, B: { format: "€#,##0.00" }, C: { format: "0.0%" }, D: { format: "#,##0" } };
  manifest.sheets[0].cellFormats = { E1: '"€ & "0_€;[Red]-£0\\€', E2: "$#,##0.00" };
  await writeFile(path, JSON.stringify(manifest));
  const file = await exportSpreadsheet(root, key);
  const styles = strFromU8(unzipSync(new Uint8Array(await readFile(file)))["xl/styles.xml"]);
  const ids = [...styles.matchAll(/<numFmt numFmtId="(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(ids, [164, 165, 166, 167]);
  assert.doesNotMatch(styles, /numFmtId="(?:[5-9]\d|1[0-5]\d|16[0-3])"/, "Excel reserves ids below 164");
  assert.match(styles, /&quot;£&quot;0\\€"/, "an escaped symbol stays escaped");
  const check = (sheet: ExcelJS.Worksheet) => {
    const format = (cell: string) => sheet.getCell(cell).numFmt;
    assert.deepEqual(["B1", "B2", "C1", "D1", "E1", "E2"].map(format), [
      '"€"#,##0.00', '"€"#,##0.00', "0.0%", "#,##0", '"€ & "0_€;[Red]-"£"0€', "$#,##0.00", // ExcelJS drops the backslash
    ]);
    assert.deepEqual(sheet.getCell("B2").value, { formula: "SUM(B1:B1)", result: 880.5 });
  };
  const [sheet] = (await exported(root, key)).worksheets;
  check(sheet);
  assert.equal(Math.round(sheet.getColumn(1).width!), 22);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), manifest, "the stored formats stay as written");
  const copy = await importSpreadsheet(root, project, relative(await realpath(root), file));
  check((await exported(root, copy.key)).worksheets[0]);
});

test("year-only date formats preserve the underlying day and time in both Excel date systems", async () => {
  const root = await workspace();
  for (const date1904 of [false, true]) {
    const book = new ExcelJS.Workbook();
    book.properties.date1904 = date1904;
    const sheet = book.addWorksheet("Dates");
    const date = new Date("2026-12-18T12:00:00Z");
    sheet.addRow([date, 0.5]);
    sheet.getCell("A1").numFmt = "yyyy";
    sheet.getCell("B1").numFmt = "hh:mm";
    await book.xlsx.writeFile(join(root, "Dates.xlsx"));
    const { key } = await importSpreadsheet(root, project, "Dates.xlsx");
    const out = (await exported(root, key)).worksheets[0];
    assert.deepEqual(out.getCell("A1").value, date);
    assert.equal(out.getCell("B1").text, new Date("1899-12-30T12:00:00Z").toString());
  }
});

test("a format over Excel's 255 characters is refused before it can slow the import", async () => {
  const root = await workspace();
  const write = async (format: string) => {
    const book = new ExcelJS.Workbook();
    book.properties.date1904 = true;
    const sheet = book.addWorksheet("Dates");
    for (let row = 1; row <= 40; row++) sheet.getCell("A" + row).value = row;
    for (let row = 1; row <= 40; row++) sheet.getCell("A" + row).numFmt = format;
    await book.xlsx.writeFile(join(root, "Long.xlsx"));
  };
  await write("[".repeat(20_000));
  const start = performance.now();
  await assert.rejects(importSpreadsheet(root, project, "Long.xlsx"), /Too big: expected string to have <=255 characters/);
  const took = performance.now() - start;
  assert.ok(took < 1000, `refusing took ${Math.round(took)} ms`);
  assert.ok(!(await readdir(root)).includes("artifacts"));
  const longest = '"' + "x".repeat(252) + '"0';
  await write(longest);
  const { key } = await importSpreadsheet(root, project, "Long.xlsx");
  assert.equal((await readSpreadsheet(root, key)).sheets[0].columns?.A.format, longest);
});

test("unclosed tags in a workbook can't slow the import", async () => {
  const root = await workspace();
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Trips").getCell("A1").value = 5;
  const bytes = new Uint8Array(await book.xlsx.writeBuffer());
  const start = performance.now();
  for (const [part, tag] of [
    ["xl/worksheets/sheet1.xml", "<row "],
    ["xl/workbook.xml", "<sheet "],
    ["xl/_rels/workbook.xml.rels", "<Relationship "],
  ]) {
    const parts = unzipSync(bytes);
    parts[part!] = strToU8(strFromU8(parts[part!]!) + tag!.repeat(40_000));
    await writeFile(join(root, "Unclosed.xlsx"), zipSync(parts));
    await assert.rejects(importSpreadsheet(root, project, "Unclosed.xlsx"), /Could not read this workbook/);
  }
  const took = performance.now() - start;
  assert.ok(took < 1500, `refusing took ${Math.round(took)} ms`);
});

test("uniform number formats reuse S1 columns and ordinary labels stay readable in the source", async () => {
  const root = await workspace();
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Transit");
  sheet.addRows([
    ["Ferry", 0.2],
    ["Train", 0.4],
  ]);
  sheet.getCell("B1").numFmt = sheet.getCell("B2").numFmt = "0%";
  await book.xlsx.writeFile(join(root, "Transit.xlsx"));
  const { key } = await importSpreadsheet(root, project, "Transit.xlsx");
  const view = await readSpreadsheet(root, key);
  assert.equal(view.rows[0].cells.A, "Ferry");
  assert.equal(view.sheets[0].columns?.B.format, "0%");
  const result = (await exported(root, key)).worksheets[0];
  assert.equal(result.getCell("B2").value, 0.4);
  assert.equal(result.getCell("B2").numFmt, "0%");
});

test("an imported title drops the extension and underscores, and slug-like hyphens, keeping the user's casing", async () => {
  const root = await workspace();
  const cases = [
    ["q3_budget-final.csv", "q3 budget final"],
    ["iPhone__sales_Q3.csv", "iPhone sales Q3"],
    ["2026-12 Lisbon trip.csv", "2026-12 Lisbon trip"],
    ["Jean-Luc notes.csv", "Jean-Luc notes"],
    ["__.csv", "Imported spreadsheet"],
  ];
  for (const [file, title] of cases) {
    await writeFile(join(root, file), "a,b\n1,2\n");
    const result = await importSpreadsheet(root, project, file);
    assert.equal(result.title, title, file);
    if (file === "q3_budget-final.csv") {
      assert.match(result.key, /^q3-budget-final-/);
      const log = JSON.parse(
        await readFile(
          join(home, "plugin-data/paseo-artifacts", sourceRevision(project), result.artifactId, "log.json"),
          "utf8",
        ),
      );
      assert.equal(log.importedFrom.name, "q3_budget-final.csv");
    }
  }
});

test("strict ISO dates from 1900-03-01 to 9999 import as dates that formulas and Excel treat as dates; the rest stays text", async () => {
  const root = await workspace();
  const text = ["2027-02-30", "0001-01-01", "1899-12-31", "1900-01-01", "1900-02-28", "1900-02-29", "03/04/2026", "2027-05-01 10:30", " 2027-05-01", "2027-5-1", "TBD"];
  await writeFile(
    join(root, "dates.csv"),
    "Start,End\n2027-05-01,2027-06-01\n9999-12-31,1900-03-01\n" + text.map((value) => `"${value}",0012`).join("\n") + "\n",
  );
  const { key } = await importSpreadsheet(root, project, "dates.csv");
  const { rows } = await readSpreadsheet(root, key);
  assert.deepEqual(rows[1].cells, { A: "2027-05-01", B: "2027-06-01" });
  assert.deepEqual(rows[2].cells, { A: "9999-12-31", B: "1900-03-01" });
  for (const [i, value] of text.entries())
    assert.deepEqual(rows[3 + i].cells, { A: value === "TBD" ? value : "'" + value, B: "'0012" }, value);
  const { revision } = await viewSpreadsheet(root, project, key, undefined, 1, 20);
  await editSpreadsheet(root, project, key, revision, [
    spreadsheetOp.parse({ op: "set", sheet: "Sheet1", cell: "C2", values: [["=A2+7", "=DAYS(B2,A2)", "=A14+1"]] }),
  ]);
  const view = await viewSpreadsheet(root, project, key, undefined, 1, 20);
  const cells = view.rows.find((r) => r.row === 2)!.cells;
  assert.equal(cells.A.value, "2027-05-01", "shown as typed");
  assert.equal(cells.C.value, "2027-05-08");
  assert.equal(cells.D.value, "31");
  assert.equal(cells.E.value, "#VALUE!", "text in a mixed column stays text");
  const sheet = (await exported(root, key)).worksheets[0];
  assert.deepEqual(sheet.getCell("A2").value, new Date("2027-05-01T00:00:00Z"));
  assert.equal(sheet.getCell("A2").numFmt, "yyyy-mm-dd");
  assert.equal(sheet.getCell("A4").value, "2027-02-30");
  // Read the raw serial, because ExcelJS doesn't follow Excel's 1900 calendar, where 60 is
  // a 29 February that never existed. 61 is the first day everyone agrees on.
  const zip = unzipSync(new Uint8Array(await readFile(await exportSpreadsheet(root, key))));
  const xml = strFromU8(zip["xl/worksheets/sheet1.xml"]);
  const raw = (ref: string) => new RegExp(`<c r="${ref}"([^>]*)>.*?<v>([^<]*)</v>`).exec(xml)!;
  assert.equal(raw("B3")[2], "61");
  for (const row of [7, 8, 9]) {
    assert.match(raw("A" + row)[1], /t="s"/, "text, not a serial");
    assert.equal(sheet.getCell("A" + row).value, text[row - 4]);
  }
});

test("a sheet imported before keeps its text dates", async () => {
  const root = await workspace();
  const key = await initializeSpreadsheet(root, "Older import");
  const { revision } = await viewSpreadsheet(root, project, key, undefined, 1, 5);
  await editSpreadsheet(root, project, key, revision, [
    spreadsheetOp.parse({ op: "set", sheet: "Sheet1", cell: "A1", values: [["'2027-05-01"]] }),
  ]);
  const before = await readSpreadsheet(root, key);
  await writeFile(join(root, "new.csv"), "2027-05-01\n");
  await importSpreadsheet(root, project, "new.csv");
  assert.deepEqual(await readSpreadsheet(root, key), before);
  assert.equal((await viewSpreadsheet(root, project, key, undefined, 1, 5)).rows[0].cells.A.value, "2027-05-01");
  assert.equal((await exported(root, key)).worksheets[0].getCell("A1").value, "2027-05-01");
});

test("an imported workbook keeps its column widths on the grid and through export", async () => {
  const root = await workspace();
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Crew");
  sheet.addRow(["Name", null, "Harbour pilot contact", "Notes", 4]);
  sheet.getColumn(1).width = 14.7109375;
  sheet.getColumn(2).width = 3; // an empty spacer column
  sheet.getColumn(4).width = 60;
  sheet.getColumn(5).numFmt = "0.00";
  sheet.getColumn(5).width = 9;
  sheet.getColumn(9).width = 30; // beyond the data
  await book.xlsx.writeFile(join(root, "Crew.xlsx"));
  const widths = { A: 14.7109375, B: 3, D: 60, E: 9 };
  for (const file of ["Crew.xlsx", "Again.xlsx"]) {
    const { key } = await importSpreadsheet(root, project, file);
    const view = await viewSpreadsheet(root, project, key, undefined, 1, 5);
    assert.deepEqual(view.widths, { ...widths, C: 23 }, "C has no width of its own, so it fits its content");
    const path = await exportSpreadsheet(root, key);
    const out = (await exported(root, key)).worksheets[0];
    for (const [col, width] of Object.entries(widths)) assert.equal(out.getColumn(col).width, width, col);
    assert.equal(out.getCell("E1").numFmt, "0.00", "a width doesn't replace the column's format");
    await writeFile(join(root, "Again.xlsx"), await readFile(path));
  }
});

test("hidden, zero, absurd and default column widths import safely", async () => {
  const root = await workspace();
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Odd").addRow(["a", "b", "c", "d", "e", "f", "g", "h"]);
  const zip = unzipSync(new Uint8Array(await book.xlsx.writeBuffer()));
  const part = "xl/worksheets/sheet1.xml";
  const cols = [
    '<col min="1" max="1" width="20" hidden="1" customWidth="1"/>',
    '<col min="2" max="2" width="0" hidden="1" customWidth="1"/>',
    '<col min="3" max="3" width="99999" customWidth="1"/>',
    '<col min="4" max="4" width="-5" customWidth="1"/>',
    '<col min="5" max="5" customWidth="1"/>',
    '<col min="6" max="6" width="8.43"/>',
    "<col min='7' max='16384' width='18' customWidth='true'/>",
    '<col min="1" max="16384" width="50" customWidth="1"/>',
  ];
  zip[part] = strToU8(strFromU8(zip[part]).replace("<sheetData>", `<cols>${cols.join("")}</cols><sheetData>`));
  await writeFile(join(root, "Odd.xlsx"), zipSync(zip));
  const { key, warnings } = await importSpreadsheet(root, project, "Odd.xlsx");
  assert.deepEqual(warnings, ["Hidden rows or columns are visible in the copy."]);
  const { widths } = await viewSpreadsheet(root, project, key, undefined, 1, 5);
  // Unusable widths fall back to the fit, a range stops at the data, and overlaps can't widen it.
  assert.deepEqual(widths, { A: 20, C: 255, G: 18, H: 18 });
  const out = (await exported(root, key)).worksheets[0];
  assert.deepEqual(["B", "C", "D", "H"].map((col) => out.getColumn(col).width), [12, 255, 12, 18]);
});

test("stored widths never reach an agent read, so a very wide sheet stays readable", async () => {
  const root = await workspace();
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Wide");
  sheet.getCell("A1").value = "first";
  for (const row of [1, 2]) {
    sheet.getCell(row, 2500).value = 0.5;
    sheet.getCell(row, 2500).numFmt = "0%";
  }
  const plain = new Uint8Array(await book.xlsx.writeBuffer());
  const zip = unzipSync(plain);
  const part = "xl/worksheets/sheet1.xml";
  const cols = '<cols><col min="1" max="16384" width="18.7109375" customWidth="1"/></cols>';
  zip[part] = strToU8(strFromU8(zip[part]).replace(/<cols>.*<\/cols>/, "").replace("<sheetData>", cols + "<sheetData>"));
  await writeFile(join(root, "Wide.xlsx"), zipSync(zip));
  const { key } = await importSpreadsheet(root, project, "Wide.xlsx");
  const wide = await readSpreadsheet(root, key, undefined, 1, 1);
  assert.equal(wide.rows[0].cells.A, "first");
  const view = await viewSpreadsheet(root, project, key, undefined, 1, 1);
  assert.equal(view.widths.A, 18.7109375);
  assert.equal(Object.keys(view.widths).length, 2500, "the grid still gets every width");

  // The same read without any widths is exactly as long, and keeps the column formats.
  const path = join(root, "artifacts/spreadsheets", key, "spreadsheet.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  for (const column of Object.values<{ width?: number }>(manifest.sheets[0].columns)) delete column.width;
  await writeFile(path, JSON.stringify(manifest));
  const bare = await readSpreadsheet(root, key, undefined, 1, 1);
  assert.equal(JSON.stringify(wide).length, JSON.stringify(bare).length);
  assert.deepEqual(wide.sheets[0].columns, { [columnLetters(2500)]: { format: "0%" } });
});

test("a chat owns the sheet it imports; a file a person imports and an older sheet have no owner, and opening writes nothing", async () => {
  const root = await workspace();
  await writeFile(join(root, "fares.csv"), "Route,Fare\nFerry,12\n");
  const paseo = { workspaces: { ref: () => ({ refresh: async () => ({}), directory: root, projectId: project }) } };
  const as = (id: string) => ({ agent: { id, workspaceId: "studio" }, paseo }) as never;
  const owner = async (key: string) => (await viewSpreadsheet(root, project, key, undefined, 1, 10)).agentId;
  const [, edit, , tool] = spreadsheetTools;
  const imported = await tool.execute({ path: "fares.csv" } as never, as("maker"));
  const { key, revision } = JSON.parse(imported.text!);
  assert.equal(await owner(key), "maker");
  const look = (key: string) => spreadsheetTools[0].execute({ key } as never, as("helper"));
  const change = (key: string, base: string) =>
    edit.execute(edit.input.parse({ key, base, ops: [{ op: "set", sheet: "Sheet1", cell: "B2", values: [[14]] }] }) as never, as("helper"));
  assert.match((await change(key, revision)).text!, /^read-first/, "another chat has to read it first");
  await look(key);
  const changed = await change(key, revision);
  assert.equal(changed.isError, undefined, changed.text);
  assert.equal(await owner(key), "maker");
  const source = { type: "spreadsheet" as const, key, artifactId: JSON.parse(imported.text!).artifactId, root, project };
  assert.equal((await quickLook(source as never, false)).compare, true, "the imported content is a version to compare");
  const copy = await continueIn(source as never, { root, project }, async () => true);
  assert.equal(await owner(copy.key), undefined, "a copy starts without an owner, like a design's");

  const { key: mine, artifactId, revision: base } = await importSpreadsheet(root, project, "fares.csv");
  assert.equal(await owner(mine), undefined);
  // As an earlier version left it: source files, and a history that names no chat.
  const log = join(home, "plugin-data/paseo-artifacts", sourceRevision(project), artifactId, "log.json");
  const manifest = join(await spreadsheetFolder(root, mine), "spreadsheet.json");
  const before = [await readFile(log, "utf8"), await readFile(manifest, "utf8")];
  await viewSpreadsheet(root, project, mine, undefined, 1, 10);
  assert.deepEqual([await readFile(log, "utf8"), await readFile(manifest, "utf8")], before);
  await look(mine);
  assert.equal((await change(mine, base)).isError, undefined);
  assert.equal(await owner(mine), undefined, "editing a sheet doesn't claim it");

  // Made by hand: opening it starts no history.
  const id = randomUUID();
  const dir = await spreadsheetFolder(root, "by-hand", true);
  await writeFile(join(dir, "rows.jsonl"), "");
  await writeFile(join(dir, "spreadsheet.json"), JSON.stringify({ artifactId: id, title: "Mine", sheets: [{ name: "Rows", file: "rows.jsonl" }] }));
  assert.equal(await owner("by-hand"), undefined);
  await assert.rejects(readdir(join(home, "plugin-data/paseo-artifacts", sourceRevision(project), id)), { code: "ENOENT" });
});
