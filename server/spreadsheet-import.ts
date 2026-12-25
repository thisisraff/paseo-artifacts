import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, rmdir } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { isUtf8 } from "node:buffer";
import { Model } from "@ironcalc/wasm-xlsx";
import { unzipSync, strFromU8 } from "fflate";
import { parse } from "csv-parse/sync";
import { columnLetters, parseCell, manifestSchema, type Manifest } from "../shared/spreadsheet";
import { safe } from "./files";
import { commit, version, type Files } from "./revisions";
import {
  engine,
  serializeManifest,
  serializeSheet,
  sheetLimit,
  spreadsheetFolder,
  SpreadsheetError,
  tooLarge,
} from "./spreadsheet";

type Sheet = Manifest["sheets"][number];
type Source = { sheets: Sheet[]; files: Files; warnings: string[] };

export async function inputBytes(
  root: string,
  path: string,
  limit: number,
  signal?: AbortSignal,
  large = tooLarge,
) {
  const parts = path.split("/");
  if (/[\\:\0]/.test(path) || parts.some((p) => !p || p === "." || p === ".."))
    throw new SpreadsheetError("Use a workspace-relative path without traversal.");
  try {
    let dir = await realpath(root);
    for (const part of parts.slice(0, -1)) dir = await safe(join(dir, part), true);
    const file = await open(
      await safe(join(dir, basename(path))),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1) throw new Error();
      if (stat.size > limit) throw large(basename(path));
      const bytes = await file.readFile({ signal });
      if (bytes.length !== stat.size) throw new Error();
      return bytes;
    } finally {
      await file.close();
    }
  } catch (e) {
    if (e instanceof SpreadsheetError) throw e;
    throw new SpreadsheetError(
      "Check the file path. Choose a regular file inside this workspace without links.",
    );
  }
}

// A strict ISO day that means the same here and in Excel. IronCalc would turn year 0001 into 2001.
// Excel's calendar has a 29 February 1900, so its serials only agree from 1 March. Earlier and
// impossible days stay text.
function isoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-03-01") return false;
  const day = new Date(value + "T00:00:00Z");
  return !isNaN(day.getTime()) && day.toISOString().startsWith(value);
}

function csv(bytes: Buffer): Source {
  if (!isUtf8(bytes) || bytes.includes(0))
    throw new SpreadsheetError("Save the CSV as UTF-8 and retry.");
  const rows = new Map<number, Record<string, string>>();
  let row = 0;
  let size = 0;
  try {
    parse(bytes, {
      bom: true,
      relax_column_count: true,
      on_record(fields: string[]) {
        if (++row > 1048576 || fields.length > 16384) throw tooLarge("Sheet1");
        const cells: Record<string, string> = {};
        fields.forEach((value, i) => {
          if (!value) return;
          // Keep plain numbers numeric, but never interpret a CSV cell as a formula or lose leading zeroes.
          const numeric =
            /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) && value.replace(/\D/g, "").length <= 15;
          const literal = !numeric && !isoDate(value) && /^\s*[=+'@\d.-]/.test(value);
          const input = literal ? "'" + value : value;
          if (input.length > 32767)
            throw new SpreadsheetError("A CSV cell exceeds 32,767 characters.");
          cells[columnLetters(i + 1)] = input;
        });
        if (Object.keys(cells).length) {
          size += Buffer.byteLength(JSON.stringify(cells));
          if (size + row > sheetLimit) throw tooLarge("Sheet1");
          rows.set(row, cells);
        }
        return null;
      },
    });
  } catch (error) {
    if (error instanceof SpreadsheetError) throw error;
    throw new SpreadsheetError("Invalid CSV. Check the quoting near row " + (row + 1) + ".");
  }
  return {
    sheets: [{ name: "Sheet1", file: "sheet1.jsonl" }],
    files: { "sheet1.jsonl": serializeSheet(rows) },
    warnings: [],
  };
}

// Inspect package metadata only. IronCalc supplies the cell contents and formulas.
// Bound expansion before handing the package to the engine, including ignored media.
const packageLimit = 128_000_000;
const packageTooLarge = (file: string) =>
  new SpreadsheetError(
    `Excel file too large: ${file} is over the 128 MB limit for a workbook, including its unpacked contents. Save a copy without images or unused sheets, or export the data as CSV, then import again.`,
  );
const attr = (tag: string, name: string) =>
  new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`).exec(tag)?.[1];
function inspectPackage(bytes: Buffer, name: string) {
  let expanded = 0;
  const omitted = new Set<string>();
  const parts = unzipSync(bytes, {
    filter(entry) {
      expanded += entry.originalSize;
      if (expanded > packageLimit) throw packageTooLarge(name);
      const file = entry.name.toLowerCase();
      if (file.startsWith("xl/charts/") || file.startsWith("xl/chartsheets/"))
        omitted.add("Charts");
      if (file.startsWith("xl/pivot")) omitted.add("Pivot tables");
      if (file.includes("vbaproject") || file.startsWith("xl/macrosheets/")) omitted.add("Macros");
      if (file.startsWith("xl/media/")) omitted.add("Images");
      if (file.startsWith("xl/tables/")) omitted.add("Excel table definitions");
      if (file.startsWith("xl/externallinks/")) omitted.add("External workbook links");
      if (file.startsWith("xl/comments")) omitted.add("Comments");
      return /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/i.test(
        entry.name,
      );
    },
  });
  // Tag patterns here run before the engine checks the XML. They stop at the next "<", so many
  // unclosed tags can't make each one scan the whole file.
  const xml = (name: string) => strFromU8(parts[name]);
  const workbook = xml("xl/workbook.xml");
  const date1904 = /\bdate1904=["'](?:true|1)["']/i.test(workbook);
  const rels = new Map<string, string>();
  for (const [tag] of xml("xl/_rels/workbook.xml.rels").matchAll(
    /<(?:\w+:)?Relationship\s[^<>]*>/g,
  )) {
    const target = attr(tag, "Target"),
      id = attr(tag, "Id");
    if (id && target) rels.set(id, target.startsWith("/") ? target.slice(1) : "xl/" + target);
  }
  const paths = Array.from(workbook.matchAll(/<(?:\w+:)?sheet\s[^<>]*>/g), ([tag]) =>
    rels.get(attr(tag, "r:id")!),
  );
  if (!paths.length || paths.length > 64 || paths.some((path) => !path || !parts[path]))
    throw new SpreadsheetError("Choose an Excel workbook with 1 to 64 worksheets.");
  if (/<(?:\w+:)?definedName\b/.test(workbook)) omitted.add("Defined names");
  const sheets = paths.map((path) => xml(path!));
  for (const sheet of sheets) {
    if (/<(?:\w+:)?conditionalFormatting\b/i.test(sheet)) omitted.add("Conditional formatting");
    if (/<(?:\w+:)?mergeCells\b/i.test(sheet)) omitted.add("Merged cells");
    if (/<(?:\w+:)?dataValidations\b/i.test(sheet)) omitted.add("Data validation rules");
    if (/<(?:\w+:)?hyperlinks\b/i.test(sheet)) omitted.add("Hyperlinks");
    if (/<(?:\w+:)?autoFilter\b/i.test(sheet)) omitted.add("Filters");
  }
  const warnings = Array.from(omitted, (feature) => feature + " omitted from the copy.");
  if (/\bstate=["'](?:very)?hidden["']/i.test(workbook))
    warnings.push("Hidden sheets are visible in the copy.");
  if (
    sheets.some((sheet) => /<(?:\w+:)?(?:row|col)\s[^<>]*\bhidden=["'](?:1|true)["']/i.test(sheet))
  )
    warnings.push("Hidden rows or columns are visible in the copy.");
  return { sheets, date1904, warnings };
}

// Excel has two date epochs. Pure clock times and durations don't move between them.
function calendarFormat(format: string) {
  const tokens = format.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "");
  return /[dy]/i.test(tokens) || (/m/i.test(tokens) && !/[hs]/i.test(tokens));
}

// Widths someone chose, up to the last column with data. Other columns keep fitting their content.
function keepWidths(info: Sheet, xml: string, last: number) {
  let next = 1; // Excel lists columns in order, so an overlapping range can't repeat the work.
  for (const [tag] of xml.matchAll(/<(?:\w+:)?col\s[^>]*>/g)) {
    const width = Number(attr(tag, "width"));
    const custom = /^(1|true)$/.test(attr(tag, "customWidth") ?? "");
    const end = Math.min(last, Number(attr(tag, "max")));
    for (next = Math.max(next, Number(attr(tag, "min"))); next <= end; next++)
      if (custom && width > 0)
        ((info.columns ??= {})[columnLetters(next)] ??= {}).width = Math.min(255, width);
  }
}

function excelSheet(model: Model, s: number, name: string, xml: string, date1904: boolean) {
  const info: Sheet = { name, file: "sheet" + (s + 1) + ".jsonl" };
  const rows = new Map<number, Record<string, string>>();
  const columns = new Map<string, { format: string; count: number }>();
  let height = 0,
    last = 0,
    size = 0;
  // Addresses let us visit sparse sheets without scanning a million empty rows.
  // The formula flag distinguishes text beginning with '=' from a text-returning formula.
  const cell = /<(?:\w+:)?c\s[^>]*>/g;
  const formula = /\s*<(?:\w+:)?f\b/y;
  for (const match of xml.matchAll(cell)) {
    const tag = match[0];
    formula.lastIndex = match.index! + tag.length;
    const hasFormula = formula.test(xml);
    const ref = /\sr=["']([A-Z]{1,3}\d+)["']/.exec(tag)?.[1];
    if (!ref) throw new SpreadsheetError("Missing cell address in " + name + ".");
    const { row, column } = parseCell(ref);
    const col = columnLetters(column);
    let input = model.getCellContent(s, row, column);
    if (!input) continue;
    // Shared strings can repeat many times in a tiny package. Stop before expanding the entire sheet.
    height = Math.max(height, row);
    last = Math.max(last, column);
    size += Buffer.byteLength(input) + col.length + 5;
    if (size + height > sheetLimit) throw tooLarge(name);
    const { num_fmt: format, quote_prefix } = model.getCellStyle(s, row, column).style;
    // Excel's own limit. Stop before any pattern reads a longer one; the manifest schema refuses it.
    if (format.length > 255) return { info: { ...info, cellFormats: { [ref]: format } }, text: "" };
    const type = model.getCellType(s, row, column);
    if (format.toLowerCase() !== "general") {
      (info.cellFormats ??= {})[ref] = format;
      const current = columns.get(col);
      if (!current) columns.set(col, { format, count: 1 });
      else if (current.format === format) current.count++;
      // Even a numeric-looking "2026" can hide a day and time. Read the actual serial.
      if (type === 1 && !hasFormula) {
        model.updateRangeStyle(
          { sheet: s, row, column, width: 1, height: 1 },
          "num_fmt",
          "general",
        );
        input = model.getCellContent(s, row, column);
        if (date1904 && calendarFormat(format)) input = String(Number(input) + 1462);
      }
    }
    if (type === 2 && !hasFormula && !quote_prefix) {
      const label = /^[\p{L}][\p{L}\p{M} ]*$/u.test(input) && !/^(true|false)$/i.test(input);
      if (!label) input = "'" + input;
    }
    if (input.length > 32767)
      throw new SpreadsheetError(name + "!" + ref + " exceeds 32,767 characters.");
    const cells = rows.get(row) ?? {};
    cells[col] = input;
    rows.set(row, cells);
  }
  // Keep the manifest small when a dense column uses one format throughout.
  if (info.cellFormats) {
    for (const [col, { format, count }] of columns) {
      if (count !== height || count < 2) continue;
      (info.columns ??= {})[col] = { format };
      for (let row = 1; row <= height; row++) delete info.cellFormats[col + row];
    }
    if (!Object.keys(info.cellFormats).length) delete info.cellFormats;
  }
  keepWidths(info, xml, last);
  return { info, text: serializeSheet(rows) };
}

function excel(bytes: Buffer, title: string, name: string): Source {
  try {
    const { sheets: xml, date1904, warnings } = inspectPackage(bytes, name);
    engine();
    const model = Model.fromXlsx(bytes, title, "en", "UTC", "en");
    try {
      model.pauseEvaluation();
      const files: Files = {};
      const properties = model.getWorksheetsProperties();
      if (properties.length !== xml.length)
        throw new SpreadsheetError(
          "IronCalc could not read every worksheet. Check the workbook and retry.",
        );
      const sheets = properties.map(({ name }, s) => {
        const { info, text } = excelSheet(model, s, name, xml[s], date1904);
        if (Buffer.byteLength(text) > sheetLimit) throw tooLarge(name);
        files[info.file] = text;
        return info;
      });
      return { sheets, files, warnings };
    } finally {
      model.free();
    }
  } catch (error) {
    if (error instanceof SpreadsheetError) throw error;
    throw new SpreadsheetError(
      "Could not read this workbook. Save an unencrypted .xlsx and retry.",
    );
  }
}

// "q3_budget-final" reads as "q3 budget final". Hyphens stay in a name that already has spaces.
function importTitle(stem: string) {
  let title = stem.replace(/_/g, " ");
  if (!/\s/.test(stem)) title = title.replace(/-/g, " ");
  return title.replace(/\s+/g, " ").trim().slice(0, 180) || "Imported spreadsheet";
}

// Whether the name is a CSV (true) or a workbook (false). Anything else is refused.
export function importKind(name: string) {
  const extension = extname(name).toLowerCase();
  if (extension !== ".csv" && extension !== ".xlsx")
    throw new SpreadsheetError("Choose a .csv or .xlsx file.");
  return extension === ".csv";
}

export async function importSpreadsheet(
  root: string,
  project: string,
  path: string,
  signal?: AbortSignal,
  owner?: string,
) {
  return saveImport(root, project, await readImport(root, path, signal), signal, owner);
}

// Reads and checks a workspace file. Nothing is saved yet.
export async function readImport(root: string, path: string, signal?: AbortSignal) {
  const name = basename(path);
  const bytes = importKind(name)
    ? await inputBytes(root, path, sheetLimit, signal)
    : await inputBytes(root, path, packageLimit, signal, packageTooLarge);
  return parseImport(name, bytes);
}

// The agent tool reads a workspace file; New artifact uploads the bytes. Both import here.
export async function importBytes(
  root: string,
  project: string,
  name: string,
  bytes: Buffer,
  signal?: AbortSignal,
  owner?: string,
) {
  return saveImport(root, project, parseImport(name, bytes), signal, owner);
}

function parseImport(name: string, bytes: Buffer) {
  name = basename(name);
  const isCsv = importKind(name);
  if (bytes.length > (isCsv ? sheetLimit : packageLimit))
    throw (isCsv ? tooLarge : packageTooLarge)(name);
  const extension = extname(name);
  const title = importTitle(basename(name, extension));
  const { sheets, files, warnings } = isCsv ? csv(bytes) : excel(bytes, title, name);
  const artifactId = randomUUID();
  const manifest = manifestSchema.parse({ artifactId, title, sheets });
  files["spreadsheet.json"] = serializeManifest(manifest);
  for (const [file, value] of Object.entries(files))
    if (Buffer.byteLength(value!) > sheetLimit) throw tooLarge(file);
  return { name, bytes, title, sheets, files, warnings, artifactId };
}

export async function saveImport(
  root: string,
  project: string,
  { name, bytes, title, sheets, files, warnings, artifactId }: ReturnType<typeof parseImport>,
  signal?: AbortSignal,
  owner?: string,
) {
  const stem = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 48)
    .replace(/^-|-$/g, "");
  const key = (stem || "import") + "-" + artifactId;
  signal?.throwIfAborted();
  const dir = await spreadsheetFolder(root, key, true);
  try {
    await commit(dir, project, root, artifactId, "create", {}, files, undefined, { owner }, {
      name,
      digest: createHash("sha256").update(bytes).digest("hex"),
    });
  } catch (error) {
    await rmdir(dir).catch(() => {});
    throw error;
  }
  return {
    key,
    artifactId,
    title,
    revision: version(files),
    sheets: sheets.map((s) => s.name),
    warnings,
  };
}
