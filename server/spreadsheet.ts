import { spreadsheetFile, NewerArtifacts } from "./storage-format";
import { lstat, mkdir, readdir, readFile, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { initSync, Model } from "@ironcalc/wasm-xlsx";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
// Paseo bundles plugin servers into one evaluated string with no file location, so the
// engine travels inside the bundle. Its esbuild (0.25+) inlines bytes imports.
import wasm from "@ironcalc/wasm-xlsx/wasm_bg.wasm" with { type: "bytes" };
import {
  columnIndex,
  columnLetters,
  parseCell,
  rowCells,
  spreadsheetKey,
  type Manifest,
  type SpreadsheetOp,
} from "../shared/spreadsheet";
import { artifactRoot, ChangedDesign, read, safe, serialize, sourceRevision } from "./files";
import { adoptSheetExport, exportName } from "./exports";
import { available, commit, discardCreated, previewHistory, version, type Files } from "./revisions";

export class SpreadsheetError extends Error {}
const manifestName = "spreadsheet.json";
type Sheet = Map<number, Record<string, string>>;
type Workbook = { manifest: Manifest; sheets: Sheet[]; files: Files };

let loaded = false;
export function engine() {
  if (!loaded) {
    initSync({ module: wasm });
    loaded = true;
  }
}
// IronCalc stamps docProps created/modified from Date.now. Pin it so one source gives one file.
// Evaluation keeps the real clock for TODAY() and NOW().
const epoch = Date.UTC(1980, 0, 1);
function pinned<T>(run: () => T) {
  const now = Date.now;
  Date.now = () => epoch;
  try {
    return run();
  } finally {
    Date.now = now;
  }
}

export async function spreadsheetFolder(root: string, key: string, create = false) {
  const path = join(await spreadsheetRoot(root, create), spreadsheetKey.parse(key));
  if (create)
    await mkdir(path).catch((e) => {
      if (e.code !== "EEXIST") throw e;
    });
  return safe(path, true);
}

// Line N is row N, an empty row is a blank line. Inserting rows adds lines and leaves the
// others alone, except formulas whose references really move.
function parseSheet(text: string) {
  const sheet: Sheet = new Map();
  for (const [i, line] of text.split("\n").entries()) {
    if (!line.trim()) continue;
    try {
      sheet.set(i + 1, rowCells.parse(JSON.parse(line)));
    } catch {
      throw new SpreadsheetError(`Row ${i + 1} is not a valid row.`);
    }
  }
  return sheet;
}
// Narrow sheets can exceed the engine's argument limit well before 2 MB.
function lastRow(sheet: Sheet) {
  let last = 0;
  for (const row of sheet.keys()) last = Math.max(last, row);
  return last;
}
export function serializeSheet(sheet: Sheet) {
  const lines: string[] = Array(lastRow(sheet)).fill("");
  for (const [row, cells] of sheet) {
    const names = Object.keys(cells).sort((a, b) => columnIndex(a) - columnIndex(b));
    lines[row - 1] = JSON.stringify(Object.fromEntries(names.map((n) => [n, cells[n]])));
  }
  return lines.map((line) => line + "\n").join("");
}
export function serializeManifest(manifest: Manifest) {
  return spreadsheetFile.write(manifest, 2) + "\n";
}

// Mirrors the per-file cap in files.ts read(), with a message about spreadsheets.
export const sheetLimit = 2_000_000;
export const tooLarge = (file: string) =>
  new SpreadsheetError(
    `Spreadsheet too large: ${file} is over the 2 MB limit per sheet. Split it into more sheets.`,
  );
async function source(dir: string, file: string) {
  const stat = await lstat(join(dir, file)).catch(() => null);
  if (stat && stat.size > sheetLimit) throw tooLarge(file);
  return read(join(dir, file));
}
async function load(dir: string): Promise<Workbook> {
  const files: Files = { [manifestName]: await source(dir, manifestName) };
  for (const { file } of parseManifest(files).sheets) files[file] = await source(dir, file);
  return workbook(files);
}
function parseManifest(files: Files) {
  try {
    return spreadsheetFile.read(files[manifestName]!);
  } catch (error) {
    if (error instanceof NewerArtifacts) throw error;
    throw new SpreadsheetError("Check spreadsheet.json: it must list an artifactId, title and sheets.");
  }
}
// A workbook from source files, read from a folder or from history.
function workbook(files: Files): Workbook {
  const manifest = parseManifest(files);
  for (const field of ["file", "name"] as const)
    if (new Set(manifest.sheets.map((s) => s[field].toLowerCase())).size !== manifest.sheets.length)
      throw new SpreadsheetError(`Each sheet needs its own ${field}.`);
  const sheets = [];
  for (const { file, name } of manifest.sheets) {
    if (typeof files[file] !== "string") throw new ChangedDesign();
    try {
      sheets.push(parseSheet(files[file]!));
    } catch (e) {
      throw new SpreadsheetError(`${name}: ${(e as Error).message}`);
    }
  }
  return { manifest, sheets, files };
}

function build({ manifest, sheets }: Workbook) {
  engine();
  const model = pinned(() => new Model(manifest.title, "en", "UTC", "en"));
  model.pauseEvaluation();
  manifest.sheets.forEach((info, s) => {
    if (s) model.newSheet();
    model.renameSheet(s, info.name);
    for (const [row, cells] of sheets[s])
      for (const [col, input] of Object.entries(cells))
        try {
          model.setUserInput(s, row, columnIndex(col), input);
        } catch (e) {
          throw new SpreadsheetError(`${info.name}!${col}${row}: ${message(e)}`);
        }
  });
  styleColumns(model, { manifest, sheets });
  return model;
}
// IronCalc shows #VALUE! for a format with bare text such as £, kr or CHF, and Quick Look ignores
// one with a bare €. Quote that text for the engine and the export; the stored format stays as is.
function quoter(codes: string) {
  const kept = String.raw`(?!${codes})\[[^\]]*\]|[\\_*].|general|am/pm|a/p|e[+-]|s+\.0+`;
  const letters = String.raw`(?:(?!general|am/pm|a/p)\p{Script=Latin})+`;
  // Quoted text joins the bare text beside it: "" would be a quotation mark.
  const symbols = String.raw`"[^"]*"|${codes}|(?!\p{Script=Latin})[\u0080-\u{10ffff}]`;
  const literals = new RegExp(`${kept}|(?:${letters}|${symbols})+(?:(?<=\\p{Script=Latin})\\.)?`, "giu");
  const dates = new RegExp(`${kept}|${letters}|(?:${symbols})+`, "giu");
  const skip = new RegExp(`^(?:${kept}|(?:"[^"]*")+)$`, "iu");
  return (format: string) =>
    format.replace(/(?:"[^"]*"|\[[^\]]*\]|[\\_*].|[^;])+/gu, (section) => {
      // Beside digits every letter is text. Otherwise y, m, d, h, s, e, g and b can be date parts.
      const number = /[0#?]/.test(section.replace(dates, ""));
      return section.replace(number ? literals : dates, (part) => {
        if (skip.test(part) || (!number && /^[ymdhsegb]+$/i.test(part))) return part;
        const text = part.replace(/\[\$([^\]]*?)(?:-[^\]-]*)?\]/gu, "$1").replaceAll('"', "");
        return text && `"${text}"`;
      });
    });
}
// The engine also reads only one character from Excel's [$kr-41D], and refuses a lone [$-409].
const engineFormat = quoter(String.raw`\[\$(?:-|[^\]-][^\]-])[^\]]*\]`);
// The export keeps those codes, with their locale, for Excel. Nothing matches (?!).
const excelFormat = quoter("(?!)");
function styleColumns(
  model: Model,
  { manifest, sheets }: Pick<Workbook, "manifest" | "sheets">,
  text = engineFormat,
) {
  manifest.sheets.forEach((info, s) => {
    const height = Math.max(1, lastRow(sheets[s]));
    for (const [col, { format }] of Object.entries(info.columns ?? {})) {
      const column = columnIndex(col);
      if (format)
        model.updateRangeStyle({ sheet: s, row: 1, column, width: 1, height }, "num_fmt", text(format));
    }
    for (const [ref, format] of Object.entries(info.cellFormats ?? {})) {
      model.updateRangeStyle({ sheet: s, ...parseCell(ref), width: 1, height: 1 }, "num_fmt", text(format));
    }
  });
}
function evaluated(model: Model) {
  model.resumeEvaluation();
  model.evaluate();
  return model;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// A column without a stored width fits its longest shown value in the first rows, from the
// default 12 characters up to 40. Nothing is stored, so the grid and Excel always agree.
function fittedWidths(model: Model, s: number, sheet: Sheet, columns: Manifest["sheets"][number]["columns"]) {
  const widths: Record<string, number> = {};
  for (const [row, cells] of sheet) {
    if (row > 1000) break; // parseSheet adds rows in order
    for (const col of Object.keys(cells)) {
      const shown = [...model.getFormattedCellValue(s, row, columnIndex(col))].length + 2;
      if (shown > 12) widths[col] = Math.min(40, Math.max(widths[col] ?? 0, shown));
    }
  }
  for (const [col, { width }] of Object.entries(columns ?? {})) if (width) widths[col] = width;
  return widths;
}

// IronCalc numbers custom formats from 50, but Excel reserves the ids below 164.
function renumberFormats(xlsx: Uint8Array) {
  const parts = unzipSync(xlsx);
  const styles = "xl/styles.xml";
  parts[styles] = strToU8(
    strFromU8(parts[styles]).replace(/numFmtId="(\d+)"/g, (tag, id) =>
      Number(id) < 50 ? tag : `numFmtId="${Number(id) + 114}"`,
    ),
  );
  // ZIP stores local calendar fields rather than a UTC instant.
  return zipSync(parts, { mtime: new Date(2000, 0, 1) });
}

// The .xlsx is derived from the source only on an explicit Export and never enters history.
export function exportBytes(workbook: Workbook) {
  const model = evaluated(build(workbook));
  workbook.manifest.sheets.forEach((info, s) => {
    const widths = fittedWidths(model, s, workbook.sheets[s], info.columns);
    // Excel's own default is 8.43, narrower than the grid's 12: give every used column a width.
    for (const cells of workbook.sheets[s].values()) for (const col in cells) widths[col] ??= 12;
    for (const [col, width] of Object.entries(widths))
      // IronCalc writes pixels / 9 as Excel's character width.
      model.setColumnsWidth(s, columnIndex(col), columnIndex(col), width * 9);
  });
  styleColumns(model, workbook, excelFormat);
  return renumberFormats(pinned(() => model.toXlsx()));
}
export async function exportSpreadsheet(root: string, key: string) {
  const dir = await spreadsheetFolder(root, key);
  const workbook = await load(dir);
  const bytes = exportBytes(workbook);
  await adoptSheetExport(root, key, dir);
  const name = await exportName(root, "spreadsheet", key, workbook.manifest.title, dir, ".xlsx");
  const path = join(dir, name);
  const current = await readFile(path).catch(() => null);
  if (current?.equals(bytes)) return path;
  const stat = await lstat(path).catch(() => null);
  if (stat && !stat.isFile()) throw new SpreadsheetError(`Remove ${name}: it isn't a file.`);
  const temp = join(dir, ".tmp-" + randomUUID());
  await writeFile(temp, bytes, { flag: "wx", mode: 0o644 });
  await rename(temp, path).catch(async (e) => {
    await unlink(temp).catch(() => {});
    throw e;
  });
  return path;
}

const responseLimit = 60_000;
function formats(columns: Manifest["sheets"][number]["columns"]) {
  const kept = Object.entries(columns ?? {}).flatMap(([col, { format }]) => (format ? [[col, { format }]] : []));
  return kept.length ? { columns: Object.fromEntries(kept) as Record<string, { format: string }> } : undefined;
}
export async function readSpreadsheet(
  root: string,
  key: string,
  sheetName?: string,
  fromRow = 1,
  toRow = fromRow + 49,
) {
  const workbook = await load(await spreadsheetFolder(root, key));
  const { manifest, sheets, files } = workbook;
  const s = sheetName === undefined ? 0 : sheetIndex(manifest, sheetName);
  const model = evaluated(build(workbook));
  const rows = [...sheets[s].entries()]
    .filter(([row]) => row >= fromRow && row <= toRow)
    .sort(([a], [b]) => a - b)
    .map(([row, cells]) => {
      const values: Record<string, string> = {};
      for (const [col, input] of Object.entries(cells))
        if (input.startsWith("=")) values[col] = model.getFormattedCellValue(s, row, columnIndex(col));
      return { row, cells, ...(Object.keys(values).length ? { values } : {}) };
    });
  const result = {
    key,
    title: manifest.title,
    revision: version(files),
    sheets: manifest.sheets.map((info, i) => ({
      name: info.name,
      rows: sheets[i].size,
      lastRow: lastRow(sheets[i]),
      // Formats only. No tool sets a width, and a wide sheet's widths alone can pass the limit.
      ...formats(info.columns),
    })),
    sheet: manifest.sheets[s].name,
    rows,
  };
  if (JSON.stringify(result).length > responseLimit)
    throw new SpreadsheetError("Too many cells for one read. Request fewer rows and retry.");
  return result;
}

// Every row's typed cells, by sheet and row number.
export async function spreadsheetRows(root: string, key: string) {
  const { manifest, sheets, files } = await load(await spreadsheetFolder(root, key));
  return {
    revision: version(files),
    rows: sheets.flatMap((sheet, s) => [...sheet].map(([row, cells]) => ({ sheet: manifest.sheets[s].name, row, cells }))),
  };
}

// What a saved workbook holds, with formulas that work but calculate to an error.
export async function describeSpreadsheet(root: string, key: string) {
  const workbook = await load(await spreadsheetFolder(root, key));
  const model = evaluated(build(workbook));
  const { manifest, sheets, files } = workbook;
  const errors = sheets.flatMap((sheet, s) =>
    [...sheet].flatMap(([row, cells]) =>
      Object.entries(cells).flatMap(([col, formula]) => {
        const value = formula.startsWith("=") ? model.getFormattedCellValue(s, row, columnIndex(col)) : "";
        return /^#(REF!|NAME\?|DIV\/0!|VALUE!|N\/A|NUM!|NULL!|CIRC!|SPILL!|CALC!|ERROR!|N\/IMPL!?)$/.test(value)
          ? [{ cell: `${manifest.sheets[s].name}!${col}${row}`, formula, value }]
          : [];
      }),
    ),
  );
  return {
    title: manifest.title,
    revision: version(files),
    sheets: manifest.sheets.map((info, s) => ({ name: info.name, rows: sheets[s].size, lastRow: lastRow(sheets[s]) })),
    errors,
  };
}

function sheetIndex(manifest: Manifest, name: string) {
  const s = manifest.sheets.findIndex((info) => info.name === name);
  if (s < 0)
    throw new SpreadsheetError(
      `No sheet named ${JSON.stringify(name)}. Sheets: ${manifest.sheets.map((i) => i.name).join(", ")}.`,
    );
  return s;
}

// Like Excel, refuse a formula that doesn't parse. A blank model keeps errors in other
// cells, which propagate as #ERROR! too, from looking like a typing mistake.
export class IncompleteFormula extends SpreadsheetError {
  // Every formula refused in the same edit, this one first.
  all: IncompleteFormula[] = [this];
  constructor(
    readonly where: string,
    readonly reason: string,
  ) {
    super(where + ": " + reason);
  }
}
let scratch: Model | undefined;
function parses(input: string) {
  scratch ??= pinned(() => new Model("check", "en", "UTC", "en"));
  scratch.setUserInput(0, 1, 1, input);
  scratch.evaluate();
  const ok = scratch.getFormattedCellValue(0, 1, 1) !== "#ERROR!";
  scratch.rangeClearContents(0, 1, 1, 1, 1);
  return ok;
}

function apply(workbook: Workbook, model: Model, ops: SpreadsheetOp[]) {
  const { manifest, sheets } = workbook;
  const touched: { s: number; row: number; column: number }[] = [];
  const incomplete: IncompleteFormula[] = [];
  const put = (s: number, row: number, column: number, input: string | null) => {
    const cells = sheets[s].get(row) ?? {};
    const col = columnLetters(column);
    if (input === null || input === "") {
      delete cells[col];
      model.rangeClearContents(s, row, column, row, column);
    } else {
      if (input.startsWith("=") && !parses(input)) {
        incomplete.push(new IncompleteFormula(
          `${manifest.sheets[s].name}!${col}${row}`,
          `${input} isn't a complete formula. Check its brackets, quotes and operators, or start with ' to keep it as text.`,
        ));
        return;
      }
      cells[col] = input;
      model.setUserInput(s, row, column, input);
    }
    if (Object.keys(cells).length) sheets[s].set(row, cells);
    else sheets[s].delete(row);
    touched.push({ s, row, column });
  };
  for (const [i, op] of ops.entries()) {
    const s = sheetIndex(manifest, op.sheet);
    try {
      run(s, op);
    } catch (e) {
      throw new SpreadsheetError(`Op ${i + 1} (${op.op} on ${op.sheet}): ${message(e)}`);
    }
  }
  if (incomplete.length) {
    incomplete[0].all = incomplete;
    throw incomplete[0];
  }
  // Report each cell once, at its address after every insert in this call.
  const cells = new Map(touched.map((t) => [`${t.s}:${t.row}:${t.column}`, t]));
  return [...cells.values()];

  function run(s: number, op: SpreadsheetOp) {
    if (op.op === "set") {
      const { row, column } = parseCell(op.cell);
      op.values.forEach((line, i) => line.forEach((v, j) => put(s, row + i, column + j, v)));
      return;
    }
    // The engine rewrites references across sheets. Keep source text for formulas it left alone.
    const formulas = sheets.flatMap((sheet, t) =>
      [...sheet].flatMap(([row, cells]) =>
        Object.entries(cells)
          .filter(([, input]) => input.startsWith("="))
          .map(([col, input]) => ({ t, row, col, input, was: model.getCellContent(t, row, columnIndex(col)) })),
      ),
    );
    const n = op.rows.length;
    model.insertRows(s, op.before, n);
    const info = manifest.sheets[s];
    if (info.cellFormats) {
      info.cellFormats = Object.fromEntries(Object.entries(info.cellFormats).map(([ref, format]) => {
        const { row, column } = parseCell(ref);
        return [row < op.before ? ref : columnLetters(column) + (row + n), format];
      }));
      workbook.files[manifestName] = serializeManifest(manifest);
    }
    for (const t of touched) if (t.s === s && t.row >= op.before) t.row += n;
    sheets[s] = new Map(
      [...sheets[s]].map(([row, cells]) => [row >= op.before ? row + n : row, cells]),
    );
    for (const f of formulas) {
      const row = f.t === s && f.row >= op.before ? f.row + n : f.row;
      const now = model.getCellContent(f.t, row, columnIndex(f.col));
      if (now !== f.was) sheets[f.t].get(row)![f.col] = now;
    }
    op.rows.forEach((line, i) => line.forEach((v, j) => v !== null && put(s, op.before + i, j + 1, v)));
  }
}

// The last header row of each sheet: the first row with two cells, or else the first row.
const headersOf = (sheets: Sheet[]) =>
  sheets.map((sheet) => [...sheet].find(([, cells]) => Object.keys(cells).length > 1)?.[0] ?? sheet.keys().next().value ?? 0);
// The rows each save wrote and the headers it found, by the revision it made. A revision names exact content, so a step stays true
// whatever happens to the sheet later. Only saves that keep every row in its place are here: an insert,
// an undo or a change on disk leaves a gap, and nothing is merged across one.
// shortcut: kept in memory, so an edit based on a revision from before a restart is a conflict
type Row = { s: number; row: number };
const steps = new Map<string, { from: string; headers: number[]; rows: Row[] }>();
function remember(from: string, to: string, headers: number[], rows: Row[]) {
  steps.delete(to);
  steps.set(to, { from, headers, rows: [...new Map(rows.map(({ s, row }) => [s + ":" + row, { s, row }])).values()] });
  if (steps.size > 500) steps.delete(steps.keys().next().value!);
}
function writtenSince(base: string, now: string) {
  const rows: Row[] = [];
  let headers: number[] = [];
  const passed = new Set<string>();
  for (let at = now; at !== base; ) {
    const step = steps.get(at);
    if (!step || passed.has(at)) return undefined;
    passed.add(at);
    rows.push(...step.rows);
    headers = step.headers;
    at = step.from;
  }
  return { rows, headers };
}
// The rows a formula refers to, or undefined when its text alone doesn't tell.
function references(formula: string) {
  const found: { sheet?: string; from: number; to: number }[] = [];
  const rest = formula
    .replace(/"(?:[^"]|"")*"|'(?:[^']|'')+'/g, (quoted) => (quoted[0] === '"' ? '""' : quoted))
    .replace(
      /(?<![\p{L}\p{N}_.$])(?:('(?:[^']|'')+'|[\p{L}\p{N}_.]+)!)?(?:\$?[A-Z]{1,3}\$?(\d+)(?::\$?[A-Z]{1,3}\$?(\d+))?|\$?(\d+):\$?(\d+)|\$?[A-Z]{1,3}:\$?[A-Z]{1,3})(?![\p{L}\p{N}_.(])/giu,
      (_, sheet?: string, a?: string, b = a, c = a, d = b) => {
        const rows = [Number(c ?? 1), Number(d ?? Infinity)];
        found.push({ sheet: sheet?.replace(/^'|'$/g, "").replaceAll("''", "'"), from: Math.min(...rows), to: Math.max(...rows) });
        return "";
      },
    );
  return /[:!#[]|\b(?:INDIRECT|OFFSET)\b/i.test(rest) ? undefined : found;
}
// Whether these changes stay clear of rows that others wrote: the rows they replace, the rows their
// formulas refer to and the header above them, as it was at the base and as it is now.
// The rows that others' formulas refer to are theirs too.
function clear({ manifest, sheets }: Workbook, { rows: others, headers }: { rows: Row[]; headers: number[] }, ops: SpreadsheetOp[]) {
  const index = (name: string) => manifest.sheets.findIndex((info) => info.name.toLowerCase() === name.toLowerCase());
  const written = (s: number, from: number, to: number) => others.some((item) => item.s === s && item.row >= from && item.row <= to);
  const latest = headersOf(sheets);
  const headerOf = (s: number) => Math.max(headers[s], latest[s]);
  if (!ops.every((op) => op.op === "set")) return false;
  // Nor may they change what a formula that others wrote points at, or it would quietly use another row.
  const mine = ops.map((op) => ({ s: index(op.sheet), from: parseCell(op.cell).row, to: parseCell(op.cell).row + op.values.length - 1 }));
  const theirs = others.flatMap(({ s, row }) =>
    Object.values(sheets[s]?.get(row) ?? {}).filter((input) => /^[=+-]/.test(input)).map((input) => ({ s, refs: references(input) })),
  );
  const pointed = theirs.some(({ s, refs }) =>
    !refs || refs.some(({ sheet, from, to }) => {
      const t = sheet === undefined ? s : index(sheet);
      return t < 0 || mine.some((item) => item.s === t && item.from <= to && item.to >= from);
    }),
  );
  if (pointed) return false;
  return ops.every((op) => {
    const s = index(op.sheet);
    if (op.op !== "set" || s < 0) return false;
    const { row } = parseCell(op.cell);
    const header = headerOf(s);
    if (row <= header || written(s, 1, header) || written(s, row, row + op.values.length - 1)) return false;
    return op.values.flat().every((input) => {
      if (!input || !/^[=+-]/.test(input)) return true;
      return !!references(input)?.every(({ sheet, from, to }) => {
        const t = sheet === undefined ? s : index(sheet);
        return t >= 0 && !written(t, from, to) && (t === s || !written(t, 1, headerOf(t)));
      });
    });
  });
}

export async function editSpreadsheet(
  root: string,
  project: string,
  key: string,
  base: string,
  ops: SpreadsheetOp[],
  kind: "revision" | "text" = "revision",
  title?: string,
) {
  const dir = await spreadsheetFolder(root, key);
  return serialize(dir, manifestName, async () => {
    const workbook = await load(dir);
    const now = version(workbook.files);
    const since = writtenSince(base, now);
    if (now !== base && !(since && clear(workbook, since, ops))) throw new ChangedDesign();
    const before = { ...workbook.files };
    // Like a design's first render, the first edit of a sheet made from a brief names it.
    // A sheet emptied later still has history, so it keeps its name.
    const [first, ...rest] = workbook.manifest.sheets;
    const untouched = async () => {
      const { undo, redo } = await available(project, root, workbook.manifest.artifactId, now);
      return !undo && !redo;
    };
    if (title && !rest.length && before[first.file] === "" && (await untouched())) {
      workbook.manifest.title = title;
      workbook.files[manifestName] = serializeManifest(workbook.manifest);
    }
    const headers = headersOf(workbook.sheets);
    const model = build(workbook);
    const touched = apply(workbook, model, ops);
    styleColumns(model, workbook);
    const next: Files = { [manifestName]: workbook.files[manifestName] };
    workbook.manifest.sheets.forEach((info, s) => (next[info.file] = serializeSheet(workbook.sheets[s])));
    evaluated(model);
    for (const [file, text] of Object.entries(next))
      if (Buffer.byteLength(text!) > sheetLimit) throw tooLarge(file);
    const revision = version(next);
    if (revision !== now) {
      await commit(dir, project, root, workbook.manifest.artifactId, kind, before, next);
      if (ops.every(({ op }) => op === "set")) remember(now, revision, headers, touched);
    }
    return {
      revision,
      ...(since?.rows.length && {
        others: "Someone changed other rows after the revision you sent. Their changes are kept. Read the sheet again before you mention a total or another value.",
      }),
      title: workbook.manifest.title,
      cells: touched.map(({ s, row, column }) => ({
        sheet: workbook.manifest.sheets[s].name,
        cell: columnLetters(column) + row,
        value: model.getFormattedCellValue(s, row, column),
      })),
    };
  });
}

// A width is presentation only, so it applies to the latest version instead of checking a base.
export async function resizeSpreadsheetColumn(
  root: string,
  project: string,
  key: string,
  sheet: string,
  column: string,
  width: number | null,
) {
  const dir = await spreadsheetFolder(root, key);
  return serialize(dir, manifestName, async () => {
    const { manifest, files, sheets } = await load(dir);
    const previous = version(files);
    const info = manifest.sheets[sheetIndex(manifest, sheet)];
    const { width: current, ...rest } = info.columns?.[column] ?? {};
    if ((current ?? null) === width) return { revision: previous, previous };
    const columns = { ...info.columns, [column]: width === null ? rest : { ...rest, width } };
    if (!Object.keys(columns[column]).length) delete columns[column];
    info.columns = columns;
    if (!Object.keys(columns).length) delete info.columns;
    const next = { ...files, [manifestName]: serializeManifest(manifest) };
    await commit(dir, project, root, manifest.artifactId, "text", files, next);
    remember(previous, version(next), headersOf(sheets), []);
    return { revision: version(next), previous };
  });
}

export async function undoSpreadsheet(
  root: string,
  project: string,
  key: string,
  base: string,
  action: "undo" | "redo",
) {
  const dir = await spreadsheetFolder(root, key);
  const { id, revision } = await serialize(dir, manifestName, async () => {
    const { files, manifest } = await load(dir);
    if (version(files) !== base) throw new ChangedDesign();
    await commit(dir, project, root, manifest.artifactId, action, files, {});
    return { id: manifest.artifactId, revision: version((await load(dir)).files) };
  });
  const { undo, redo } = await available(project, root, id, revision);
  return { revision, undo, redo };
}

// Library: the source of a live spreadsheet, and a copy of a source under a free key.
export async function spreadsheetFiles(root: string, key: string, artifactId: string) {
  const { manifest, files } = await load(await spreadsheetFolder(root, key));
  if (manifest.artifactId !== artifactId) throw new ChangedDesign();
  return files;
}
export async function copySpreadsheet(
  root: string,
  project: string,
  artifactId: string,
  files: Files,
  preferred: string,
  copiedFrom?: string,
) {
  const manifest = spreadsheetFile.read(files[manifestName] ?? "null");
  const copy: Files = {
    [manifestName]:
      manifest.artifactId === artifactId
        ? files[manifestName]
        : serializeManifest({ ...manifest, artifactId }),
  };
  for (const { file } of manifest.sheets) {
    if (typeof files[file] !== "string") throw new ChangedDesign();
    copy[file] = files[file];
  }
  const parent = await spreadsheetRoot(root, true);
  for (let i = 1; i <= 1000; i++) {
    const key = i === 1 ? preferred : preferred.slice(0, 90) + "-" + i;
    const made = await mkdir(join(parent, key)).then(
      () => true,
      (error) => {
        if (error.code === "EEXIST") return false;
        throw error;
      },
    );
    if (!made) continue;
    const dir = await spreadsheetFolder(root, key);
    try {
      await serialize(dir, manifestName, () =>
        commit(dir, project, root, artifactId, "restore", {}, copy, undefined, { copiedFrom }),
      );
      return { key, renamed: key !== preferred };
    } catch (error) {
      await Promise.all(Object.keys(copy).map((name) => unlink(join(dir, name)).catch(() => {})));
      await rmdir(dir).catch(() => {});
      throw error;
    }
  }
  throw new SpreadsheetError("No free spreadsheet name.");
}

// The editor and Library read the same evaluated workbook until its source changes.
const evaluatedCache = new Map<string, { revision: string; workbook: Workbook; model: Model }>();
async function current(dir: string) {
  const workbook = await load(dir);
  const revision = version(workbook.files);
  const hit = evaluatedCache.get(dir);
  if (hit?.revision === revision) return hit;
  const model = evaluated(build(workbook));
  hit?.model.free();
  const next = { revision, workbook, model };
  evaluatedCache.set(dir, next);
  return next;
}
// Loops, not spreads: a sheet can have more rows than the call stack has room for arguments.
function largest(values: Iterable<number>, floor = 0) {
  let most = floor;
  for (const value of values) if (value > most) most = value;
  return most;
}
function lastColumn(sheet: Sheet) {
  let most = 0;
  for (const cells of sheet.values()) most = largest(Object.keys(cells).map(columnIndex), most);
  return most;
}

export async function viewSpreadsheet(
  root: string,
  project: string,
  key: string,
  sheetName: string | undefined,
  fromRow: number,
  toRow: number,
) {
  const { revision, workbook, model } = await current(await spreadsheetFolder(root, key));
  const { manifest, sheets } = workbook;
  const s = sheetName === undefined ? 0 : sheetIndex(manifest, sheetName);
  const rows = [];
  for (let row = fromRow; row <= toRow; row++) {
    const cells = sheets[s].get(row);
    if (!cells) continue;
    const view: Record<string, { input: string; value: string }> = {};
    for (const [col, input] of Object.entries(cells))
      view[col] = { input, value: model.getFormattedCellValue(s, row, columnIndex(col)) };
    rows.push({ row, cells: view });
  }
  const widths = fittedWidths(model, s, sheets[s], manifest.sheets[s].columns);
  const history = await available(project, root, manifest.artifactId, revision);
  // A sheet still opens when its history can't be read.
  const owner = await previewHistory(project, manifest.artifactId, sourceRevision(root)).catch(() => undefined);
  return {
    key,
    title: manifest.title,
    revision,
    agentId: owner?.agent,
    sheet: manifest.sheets[s].name,
    sheets: manifest.sheets.map((info, i) => ({
      name: info.name,
      lastRow: largest(sheets[i].keys()),
      lastColumn: lastColumn(sheets[i]),
    })),
    widths,
    rows,
    undo: history.undo,
    redo: history.redo,
    changeSource: history.changeSource,
  };
}

// The cells an Ask refers to, typed input and displayed value, so the agent sees what the user saw.
export async function rangeReference(
  root: string,
  key: string,
  base: string,
  sheetName: string,
  range: string,
) {
  const { revision, workbook, model } = await current(await spreadsheetFolder(root, key));
  if (revision !== base)
    throw new SpreadsheetError("The sheet changed. Check the range, then Ask again.");
  const s = sheetIndex(workbook.manifest, sheetName);
  const [from, to = from] = range.split(":").map(parseCell);
  if (to.row < from.row || to.column < from.column)
    throw new SpreadsheetError("Write the range from its top-left cell, e.g. B2:D9.");
  if ((to.row - from.row + 1) * (to.column - from.column + 1) > 2_000)
    throw new SpreadsheetError("Choose a range of at most 2,000 cells.");
  const lines = [];
  for (let row = from.row; row <= to.row; row++)
    for (let column = from.column; column <= to.column; column++) {
      const input = workbook.sheets[s].get(row)?.[columnLetters(column)];
      if (input === undefined) continue;
      const value = model.getFormattedCellValue(s, row, column);
      lines.push(
        columnLetters(column) + row + ": " + input + (input.startsWith("=") ? " → " + value : ""),
      );
    }
  return { title: workbook.manifest.title, lines };
}

// Library card: the first rows and any totals of the first sheet, as displayed.
const totals = /^(grand )?(total|sum|subtotal|average)\b/i;
export async function spreadsheetStill(dir: string) {
  const { workbook, model } = await current(dir);
  return stillRows(workbook, model);
}

export function archivedSpreadsheetStill(files: Files) {
  const book = workbook(files);
  const model = evaluated(build(book));
  try {
    return stillRows(book, model);
  } finally {
    model.free();
  }
}

function stillRows(workbook: Workbook, model: Model) {
  const sheet = workbook.sheets[0];
  const rows = [...sheet.keys()].sort((a, b) => a - b);
  const summary = rows.filter((row) => Object.values(sheet.get(row)!).some((v) => totals.test(v)));
  const picked = new Set(summary.slice(0, 2));
  for (const row of rows) {
    if (picked.size === 5) break;
    picked.add(row);
  }
  // Show the columns that hold the totals, label to value, so they stay legible on a small card.
  const used = summary.flatMap((row) => Object.keys(sheet.get(row)!).map(columnIndex));
  const left = used.length ? used.reduce((a, b) => Math.min(a, b)) : 1;
  const right = Math.min(left + 3, used.length ? largest(used) : lastColumn(sheet));
  return [...picked]
    .sort((a, b) => a - b)
    .map((row) =>
      Array.from({ length: right - left + 1 }, (_, c) => {
        const value = model.getFormattedCellValue(0, row, left + c);
        return value.length <= 24 ? value : value.slice(0, 23).replace(/[\uD800-\uDBFF]$/, "") + "…";
      }),
    );
}

// Quick look and the archived viewer: the first rows of each sheet, calculated, as Markdown.
export function spreadsheetMarkdown(files: Files) {
  const book = workbook(files);
  const model = evaluated(build(book));
  try {
    const cell = (s: number, row: number, col: number) =>
      model.getFormattedCellValue(s, row, col).replace(/\|/g, "\\|").replace(/\s+/g, " ");
    const parts = ["# " + book.manifest.title];
    for (const [s, sheet] of book.sheets.entries()) {
      const width = Math.min(12, Math.max(1, lastColumn(sheet)));
      const height = largest(sheet.keys());
      const shown = Math.min(30, height);
      const columns = Array.from({ length: width }, (_, c) => columnLetters(c + 1));
      parts.push("## " + book.manifest.sheets[s].name);
      if (!height) continue;
      const lines = ["| | " + columns.join(" | ") + " |", "|---|" + columns.map(() => "---").join("|") + "|"];
      for (let row = 1; row <= shown; row++)
        lines.push("| " + row + " | " + columns.map((_, c) => cell(s, row, c + 1)).join(" | ") + " |");
      parts.push(lines.join("\n"));
      if (height > shown) parts.push(`${height - shown} more rows. Open the spreadsheet to see them.`);
    }
    return parts.join("\n\n");
  } finally {
    model.free();
  }
}

// Search: the title, sheet names and typed values. Formulas stay out, like program source.
export async function spreadsheetText(file: (name: string) => Promise<string | null>) {
  const manifest = spreadsheetFile.read((await file(manifestName)) ?? "null");
  const parts = [manifest.title];
  for (const sheet of manifest.sheets) {
    parts.push(sheet.name);
    for (const cells of parseSheet((await file(sheet.file)) ?? "").values())
      for (const input of Object.values(cells)) if (!input.startsWith("=")) parts.push(input);
  }
  return parts.join(" ");
}

export function spreadsheetRoot(root: string, create: boolean) {
  return artifactRoot(root, "spreadsheets", create);
}
export async function listSpreadsheets(root: string) {
  const parent = await spreadsheetRoot(root, false).catch((e) => {
    if (e.code === "ENOENT") return null;
    throw new Error("Check artifacts/spreadsheets for unreadable files or links.");
  });
  if (!parent) return [];
  const items = [];
  for (const key of (await readdir(parent)).sort()) {
    if (!spreadsheetKey.safeParse(key).success) continue;
    const dir = join(parent, key);
    if (!(await lstat(dir)).isDirectory()) continue;
    try {
      const { manifest } = (await current(dir)).workbook;
      items.push({ key, type: "spreadsheet" as const, title: manifest.title, still: await spreadsheetStill(dir) });
    } catch {
      items.push({ key, type: "spreadsheet" as const, title: key, broken: true as const });
    }
  }
  return items;
}

const sheetKey = (title: string, suffix: string) =>
  (title
    .toLowerCase()
    .slice(0, 44)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "spreadsheet") +
  "-" +
  suffix;
export type NewSheet = { name: string; rows: (string | null)[][]; formats?: Record<string, string> };
// The files of a complete workbook. A formula that doesn't parse refuses all of it.
export function newWorkbook(title: string, sheets: NewSheet[]) {
  const artifactId = randomUUID();
  const files: Files = Object.fromEntries(sheets.map((_, i) => [`sheet${i + 1}.jsonl`, ""]));
  files[manifestName] = serializeManifest({
    artifactId,
    title,
    sheets: sheets.map(({ name, formats = {} }, i) => ({
      name,
      file: `sheet${i + 1}.jsonl`,
      ...(Object.keys(formats).length && {
        columns: Object.fromEntries(Object.entries(formats).map(([column, format]) => [column, { format }])),
      }),
    })),
  });
  const made = workbook(files);
  apply(made, build(made), sheets.map(({ name, rows }) => ({ op: "set", sheet: name, cell: "A1", values: rows })));
  made.manifest.sheets.forEach(({ file }, s) => {
    files[file] = serializeSheet(made.sheets[s]);
    if (Buffer.byteLength(files[file]) > sheetLimit) throw tooLarge(file);
  });
  return { artifactId, files };
}
export async function createSpreadsheet(
  root: string,
  project: string,
  suffix: string,
  { title, owner, sheets }: { title: string; owner: string; sheets: NewSheet[] },
) {
  const { artifactId, files } = newWorkbook(title, sheets);
  const key = sheetKey(title, suffix);
  const dir = join(await spreadsheetRoot(root, true), key);
  await mkdir(dir);
  try {
    await commit(dir, project, root, artifactId, "agent", {}, files, undefined, { owner });
  } catch (error) {
    await rmdir(dir).catch(() => {});
    throw error;
  }
  return { key, revision: version(files) };
}

// A new spreadsheet from a brief: one empty sheet. Its history starts here, because that is
// where the chat that made it is saved: on this computer, never in the workspace.
export async function initializeSpreadsheet(root: string, title: string, project = root, owner?: string) {
  const key = sheetKey(title, randomUUID().slice(0, 8));
  await mkdir(join(await spreadsheetRoot(root, true), key));
  const dir = await spreadsheetFolder(root, key);
  const artifactId = randomUUID();
  const manifest = serializeManifest({
    artifactId,
    title: title.slice(0, 180),
    sheets: [{ name: "Sheet1", file: "sheet1.jsonl" }],
  });
  try {
    await commit(dir, project, root, artifactId, "create", {}, { "sheet1.jsonl": "", [manifestName]: manifest }, undefined, {
      owner,
    });
  } catch (error) {
    await rmdir(dir).catch(() => {});
    throw error;
  }
  return key;
}
// Undo initializeSpreadsheet when its brief never reached the agent. Anything edited stays.
export async function discardSpreadsheet(root: string, key: string, project: string) {
  const dir = await spreadsheetFolder(root, key);
  const names = (await readdir(dir)).sort();
  if (names.join() !== "sheet1.jsonl,spreadsheet.json") return false;
  const manifest = spreadsheetFile.read(await read(join(dir, manifestName)));
  if ((await read(join(dir, "sheet1.jsonl"))) !== "") return false;
  if ((await read(join(dir, manifestName))) !== serializeManifest({ ...manifest, sheets: [{ name: "Sheet1", file: "sheet1.jsonl" }] }))
    return false;
  if (!(await discardCreated(project, manifest.artifactId))) return false;
  await Promise.all(names.map((name) => unlink(join(dir, name))));
  await rmdir(dir);
  return true;
}
