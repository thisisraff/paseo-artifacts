import { z } from "zod";
import { controlsSchema, runs, screenSchema, slugSchema } from "../shared/design";
import { displayFormat, formatKeys, opensApp, type Format, type StoredFormat } from "../shared/library";
import { notesLimit, sizeError, slideLimit, slideSize } from "../shared/slides";
import { cellInput, columnName, parseCell, spreadsheetOp, type SpreadsheetOp } from "../shared/spreadsheet";
import { boardProblems } from "./board";
import { applyOps, elementId, elementRange, excerpts } from "./board-patch";
import { boardWarnings } from "./board-diagnostics";
import { documentContent, documentRoot, saveDocument, writeDocument } from "./documents";
import { ChangedDesign, sourceRevision } from "./files";
import { addApp, chatApp, guidance, remembering, revisionGuide, savedStyle, slideGuide } from "./guidance";
import { imageProblems, importName, pixelProblems } from "./images";
import type { Need, Parts, Saw } from "./seen";
import { createSpreadsheet, describeSpreadsheet, editSpreadsheet, readSpreadsheet, spreadsheetRows } from "./spreadsheet";
import { appProblems, createDesign, InvalidChanges, preview, reviseDesign, type ChangeProblem, type DesignChange } from "./store";

export const reviseName = "paseo_artifacts_revise";
export const inspectName = "paseo_artifacts_inspect";
export type Problem = ChangeProblem & { cell?: string };
export const reject = (code: string, problem: string, fix: string, at: Partial<Problem> = {}) =>
  new InvalidChanges([{ code, ...at, problem, fix }]);

const newScreen = {
  ...screenSchema.shape,
  // An App has its source instead, and that says enough.
  mode: z.enum(["static", "interactive"]).optional()
    .describe("Static by default. Only opt into interactive for an explicitly requested self-contained JavaScript prototype, or a page that must remember what a person enters."),
  width: screenSchema.shape.width.optional(),
  height: screenSchema.shape.height.optional(),
  notes: z.string().max(notesLimit).optional().describe("Speaker notes, for slides only"),
  source: z.string().optional().describe("Only for an App, instead of html and mode: its complete TSX source. Follow the app guide in " + inspectName),
  html: z.string().optional().describe("Complete HTML document. Every visible element needs a unique data-art-id. Follow the guide in " + inspectName),
};
const cell = z.union([z.string(), z.number(), z.boolean()]).transform(String).pipe(cellInput).nullable();
const planned = z.number().int().min(1).max(slideLimit).optional()
  .describe("Slides only: how many the finished deck will have, when you send it in parts");
export const createInput = z.object({
  request: z.string().trim().min(1).max(120)
    .describe("Your own short ID for this one artifact. Repeat it on every retry. Use a new one for another artifact."),
  format: z.enum(formatKeys),
  title: z.string().trim().min(1).max(64).optional().describe("Short name, not the brief. A document uses its # heading instead"),
  screens: z.array(z.object(newScreen)).min(1).max(slideLimit).optional().describe("Design screens, slides in order, or one App"),
  planned,
  controls: controlsSchema.optional().describe("Leave out. Only older chats send it"),
  markdown: z.string().optional().describe("Document: complete Markdown that starts with a # title"),
  sheets: z
    .array(
      z.object({
        name: z.string().min(1).max(31).regex(/^[^[\]:*?/\\]+$/),
        rows: z.array(z.array(cell)).describe("Rows from A1. [] leaves a row empty"),
        formats: z.record(columnName, z.string().max(255)).optional().describe('Excel number format by column, such as {"C":"0.00 €"}'),
      }),
    )
    .min(1)
    .max(64)
    .optional()
    .describe("Spreadsheet: every sheet with its rows"),
});
type Create = z.infer<typeof createInput>;

const changeInput = z.union([
  z.strictObject({ op: z.literal("screen"), ...newScreen }).describe("Add a screen or slide, or replace the one with this id"),
  z.strictObject({ op: z.literal("element"), screen: slugSchema, element: elementId, outerHTML: z.string().min(1) })
    .describe("Replace one element, found by its data-art-id"),
  z.strictObject({ op: z.literal("replace"), screen: slugSchema.optional(), find: z.string().min(1), replace: z.string() })
    .describe("Replace text that occurs exactly once in a screen’s source or a document"),
  z.strictObject({ op: z.literal("notes"), screen: slugSchema, text: z.string().max(notesLimit) }).describe("Set a slide’s speaker notes"),
  z.strictObject({ op: z.literal("move"), screen: slugSchema, to: z.number().int().min(1).max(slideLimit) }).describe("Move a slide to a position"),
  z.strictObject({ op: z.literal("markdown"), markdown: z.string() }).describe("Replace a whole document"),
  ...spreadsheetOp.options,
]);
export type Change = z.infer<typeof changeInput>;
export const reviseInput = z.object({
  artifact: z.string().max(300).describe("Artifact ID from create or inspect"),
  revision: z.string().max(64).describe("The revision your changes are based on"),
  summary: z.string().trim().min(1).max(140).optional().describe("What changed, in at most 140 characters"),
  changes: z.array(changeInput).max(200).default([]).describe("Applied in order and saved together, or not at all"),
  planned,
});
export const inspectInput = z.object({
  guide: z.enum(formatKeys).optional().describe("How to make this format"),
  artifact: z.string().max(300).optional().describe("Artifact ID such as design/logo-concepts-1a2b3c4d5e6f"),
  screen: z.string().max(120).optional().describe("One screen or slide, with its HTML or an App’s source"),
  element: elementId.optional().describe("With screen: only the element with this data-art-id"),
  find: z.string().min(1).max(512).optional().describe("Only the places with this exact text, in a screen or a document"),
  sheet: z.string().max(31).optional().describe("Sheet name. Default the first"),
  start: z.number().int().min(1).optional().describe("First sheet row, document line or slide. Without artifact: where the list continues"),
  end: z.number().int().min(1).optional().describe("Last sheet row, document line or slide. Sheets return 50 rows by default"),
});
type Inspect = z.infer<typeof inspectInput>;

export type Place = { root: string; project: string };
type Adapter = {
  // Everything a call may hold besides its ID, and the operations a revision may use.
  content: Partial<Record<Format, readonly (keyof Create)[]>>;
  ops: (deck: boolean) => readonly Change["op"][];
  parts: readonly (keyof Inspect)[];
  check(input: Create): Problem[] | Promise<Problem[]>;
  create(place: Place, input: Create, owner: string, suffix: string): Promise<{ key: string; revision: string }>;
  // The title, revision and state of what is saved now.
  describe(place: Place, key: string): Promise<{ format: Format; title: string; revision: string } & Record<string, unknown>>;
  // `saw` is the content returned, for the record in seen.ts.
  read(place: Place, key: string, input: Inspect): Promise<{ saw: Saw[]; result: { revision: string } & Record<string, unknown> }>;
  // Everything a change could write over, in parts.
  contents(place: Place, key: string): Promise<{ revision: string; parts: Parts }>;
  // What a call replaces, and what it wrote once it's saved.
  needs(changes: Change[], parts: Parts): Need[];
  // Whether `revise` may put these changes on a newer revision, when others changed different parts.
  merges?(changes: Change[]): boolean;
  wrote(changes: Change[], before: Parts): { wrote: string[]; moved?: (part: string) => string };
  // Names parts for a chat that has to read them first, and says how.
  where(parts: string[]): { screen?: string; what: string; how: string }[];
  revise(place: Place, key: string, revision: string, changes: Change[], options: { batch: string; planned?: number }): Promise<{ revision: string; others?: string }>;
};

// More than one tool result can carry.
const readLimit = 100_000;
const mostWarnings = 40;
// Where a text occurs, and the excerpts of it that `excerpts` returns.
function occurrences(text: string, find: string) {
  const found: [number, number][] = [];
  for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, at + 1)) found.push([at, at + find.length]);
  return found;
}
export const excerptRanges = (text: string, find: string) =>
  occurrences(text, find).slice(0, 5).map(([from, to]): [number, number] => [Math.max(0, from - 120), Math.min(text.length, to + 120)]);
// What replacing one piece of a text writes over. A piece that only an earlier change of the same call
// brings about can't be placed in the saved text, so that takes the whole text.
const pieces = (part: string, ranges: [number, number][], earlier: boolean): Need[] =>
  ranges.length ? ranges.map((range) => ({ part, range })) : earlier ? [{ part }] : [];
const row = (sheet: string, number: number) => `row ${number} ${sheet}`;
const rowOf = (part: string) => {
  const [, number, sheet] = /^row (\d+) ([^]*)$/.exec(part)!;
  return { number: Number(number), sheet };
};
const tooLong = (fix: string) => reject("too-long", "This is too long for one read.", fix);

// What a screen's file holds: HTML, or an App's source, which stays readable when it can't run.
const textOf = (board: Awaited<ReturnType<typeof preview>>["boards"][number]) => (board.mode === "component" && "source" in board && board.source) || board.html;
type Sent = z.infer<z.ZodObject<typeof newScreen>>;
const unclear = ({ source, html }: Sent) =>
  (source === undefined) === (html === undefined)
    ? [{ code: "html-or-source", problem: "A screen is either a page or an App.", fix: "Send html for a page, or source for an App. Never both." }]
    : [];
// In storage an App is a screen whose content is its source.
const stored = ({ source, html, ...screen }: Sent) =>
  source === undefined ? { ...screen, html: html! } : { ...screen, mode: "component" as const, html: source };
const design: Adapter = {
  content: { app: ["title", "screens"], design: ["title", "screens", "controls"], slides: ["title", "screens", "controls", "planned"] },
  ops: (deck) => ["screen", "element", "replace", ...(deck ? (["notes", "move"] as const) : [])],
  parts: ["screen", "element", "find", "start", "end"],
  async check({ format, screens = [] }) {
    const problems: Problem[] = [];
    const seen = new Set<string>();
    const size = (index: number) => ({ width: screens[index].width ?? slideSize.width, height: screens[index].height ?? slideSize.height });
    if (format !== "slides" && screens.length > 24)
      problems.push({ code: "too-many-screens", problem: `This has ${screens.length} screens.`, fix: "Keep a design to 24." });
    for (const [index, screen] of screens.entries()) {
      const { id, html, source, mode, notes } = screen;
      if (seen.has(id))
        problems.push({ code: "duplicate-screen", screen: id, problem: "Two screens share this ID.", fix: "Give every screen its own ID." });
      seen.add(id);
      const wrong = format === "slides" && sizeError(size(index), index ? size(0) : undefined);
      if (wrong) problems.push({ code: "slide-size", screen: id, problem: `This slide is ${size(index).width}×${size(index).height}.`, fix: wrong });
      if (format !== "slides" && notes !== undefined)
        problems.push({ code: "unexpected-field", screen: id, problem: "Only slides have notes.", fix: "Leave out notes, or use format slides." });
      const found =
        source !== undefined && format === "slides"
          ? [{ code: "app-in-slides", problem: "A slide can’t be an App.", fix: "Send the slide as html, or make the App an artifact of its own." }]
          : source === undefined && format === "app"
            ? [{ code: "missing-source", problem: "This screen has no source.", fix: "Send the App’s complete TSX in source, not in html." }]
            : unclear(screen);
      if (!found.length) found.push(...(source === undefined ? [...boardProblems(html!, mode), ...(await imageProblems(html!))] : await appProblems(source)));
      problems.push(...found.map((problem) => ({ ...problem, screen: id })));
    }
    problems.push(...(await pixelProblems(screens.map(({ html, source }) => source ?? html ?? ""))));
    return problems;
  },
  create: ({ root, project }, { format, title, screens, controls, planned }, owner, suffix) =>
    createDesign(root, project, suffix, {
      title: title!, owner, controls, planned, screens: screens!.map(stored), kind: format === "slides" ? "deck" : undefined,
    }),
  async describe({ root, project }, key) {
    const { kind, title, revision, boards, planned } = await preview(root, key, project);
    const saved = boards.filter((board) => textOf(board) || board.error);
    const ids = saved.map(({ id }) => id);
    const warnings = saved.flatMap((board) =>
      [
        ...(board.html ? boardWarnings(board.html, board, `${inspectName} with screen and find, then ${reviseName}`) : []),
        ...[...new Set(board.links.map(({ to }) => to))]
          .filter((to) => !ids.includes(to))
          .map((to) => `A link points to the screen ${JSON.stringify(to)}, which doesn’t exist. Add it or change data-art-to.`),
      ].map((warning) => ({ screen: board.id, warning })),
    );
    return {
      format: displayFormat({ type: "design", kind, ...opensApp(saved) }), title, revision, screens: ids,
      ...(planned && {
        unfinished: {
          saved: saved.length, planned,
          note: `Only ${saved.length} of ${planned} slides are saved. Add the rest with ${reviseName}, or set planned to the number the user wants. Don’t call the deck finished before that.`,
        },
      }),
      ...(warnings.length && { warnings: warnings.slice(0, mostWarnings) }),
      ...(warnings.length > mostWarnings && { moreWarnings: warnings.length - mostWarnings }),
    };
  },
  async read({ root, project }, key, input) {
    const { title, revision, controls, boards, planned } = await preview(root, key, project);
    const saved = boards.filter((board) => textOf(board) || board.error);
    if (input.screen === undefined) {
      if (input.element || input.find) throw reject("missing-field", "This read names no screen.", "Pass screen with element or find.");
      const shown = saved.slice((input.start ?? 1) - 1, input.end);
      const result = {
        title, revision, ...savedStyle(controls), ...(planned && { unfinished: { saved: saved.length, planned } }),
        ...(shown.length < saved.length && { order: saved.map(({ id }) => id) }),
        screens: shown.map((board) => {
          const { id, title, width, height, mode, group, notes, error } = board;
          const text = textOf(board);
          return { id, title, width, height, mode, group, notes, ...(text && { bytes: Buffer.byteLength(text) }), ...(error && { error }) };
        }),
      };
      if (JSON.stringify(result).length > readLimit) throw tooLong(`Read parts of its ${saved.length} screens with start and end.`);
      return {
        saw: [{ part: "order", content: JSON.stringify(saved.map(({ id }) => id)) }, ...shown.map(({ id, notes }) => ({ part: "notes " + id, content: notes ?? "" }))],
        result,
      };
    }
    const ignored = (["start", "end", ...(input.element ? (["find"] as const) : [])] as const).filter((part) => input[part] !== undefined);
    if (ignored.length)
      throw reject("unexpected-field", `This read can’t also use ${ignored.join(", ")}.`, "Leave it out. Use element or find to read part of a screen.");
    const board = saved.find(({ id }) => id === input.screen);
    if (!board)
      throw reject("unknown-screen", `${JSON.stringify(title)} has no screen ${JSON.stringify(input.screen)}.`, "Use one of: " + saved.map(({ id }) => id).join(", ") + ".");
    const { id } = board;
    const app = board.mode === "component";
    const html = textOf(board);
    if (!html) throw reject("unreadable-screen", board.error ?? "This screen can’t be read.", "Tell the user. Don’t repair the file directly.", { screen: id });
    const part = { title, revision, screen: id, ...(!runs(board.mode) && savedStyle(controls)) };
    if (app && input.element) throw reject("app-source", "An App has no HTML elements.", "Read it whole or with find.", { screen: id });
    if (input.element) {
      const { startOffset, endOffset } = elementRange(html, input.element);
      if (endOffset - startOffset > readLimit) throw tooLong("Read a smaller element, or use find.");
      return { saw: [{ part: "screen " + id, content: html, ranges: [[startOffset, endOffset]] }], result: { ...part, outerHTML: html.slice(startOffset, endOffset) } };
    }
    if (input.find) return { saw: [{ part: "screen " + id, content: html, ranges: excerptRanges(html, input.find) }], result: { ...part, ...excerpts(html, input.find) } };
    if (html.length > readLimit) throw tooLong("Read parts of it with element or find.");
    return { saw: [{ part: "screen " + id, content: html }], result: { ...part, ...(app ? { source: html, ...(board.error && { problem: board.error }) } : { html }) } };
  },
  async contents({ root, project }, key) {
    const { revision, boards } = await preview(root, key, project);
    const saved = boards.filter((board) => textOf(board) || board.error);
    return {
      revision,
      parts: Object.fromEntries([
        ["order", JSON.stringify(saved.map(({ id }) => id))],
        ...saved.flatMap((board) => {
          const { id, notes } = board;
          const text = textOf(board);
          return [...(text ? [["screen " + id, text]] : []), ["notes " + id, notes ?? ""]];
        }),
      ]),
    };
  },
  needs: (changes, parts) =>
    changes.flatMap((change, index): Need[] => {
      if (change.op === "move") return [{ part: "order" }];
      const id = change.op === "screen" ? change.id : (change as { screen: string }).screen;
      const part = "screen " + id;
      const html = parts[part];
      // A new screen replaces nothing. One whose HTML can't be read any more still has its notes.
      const notes = parts["notes " + id] === undefined ? [] : [{ part: "notes " + id }];
      if (change.op === "notes") return notes;
      if (change.op === "screen") return [...(html === undefined ? [] : [{ part }]), ...(change.notes === undefined ? [] : notes)];
      if (html === undefined) return [];
      const earlier = changes.slice(0, index).some((item) => "screen" in item && item.screen === id && item.op !== "notes" && item.op !== "move");
      if (change.op === "replace") return pieces(part, occurrences(html, change.find), earlier);
      if (change.op !== "element") return [];
      try {
        const { startOffset, endOffset } = elementRange(html, change.element);
        return [{ part, range: [startOffset, endOffset] }];
      } catch {
        return pieces(part, [], earlier); // The save itself reports an unknown element.
      }
    }),
  wrote: (changes, before) => ({
    wrote: changes.flatMap((change) =>
      change.op === "screen"
        ? ["screen " + change.id, ...(change.notes !== undefined || before["notes " + change.id] === undefined ? ["notes " + change.id] : [])]
        : change.op === "notes" ? ["notes " + change.screen] : [])
      // The first screen of a brief starts the order.
      .concat(before.order === "[]" ? ["order"] : []),
  }),
  where: (parts) =>
    parts.map((part) => {
      const [kind, screen] = part.split(" ");
      if (kind === "screen") return { screen, what: `Screen ${screen}`, how: `Read it with screen ${JSON.stringify(screen)}` };
      return { ...(screen && { screen }), what: screen ? `The notes of ${screen}` : "The slide order", how: "Read the overview, without screen" };
    }),
  async revise({ root, project }, key, revision, changes, options) {
    const unnamed = changes.findIndex((change) => change.op === "replace" && !change.screen);
    if (unnamed >= 0) throw reject("missing-field", "This change names no screen.", "Pass the screen to change.", { change: unnamed + 1 });
    const wrong = changes.flatMap((change, index) =>
      change.op === "screen" ? unclear(change).map((problem) => ({ ...problem, change: index + 1, screen: change.id })) : []);
    if (wrong.length) throw new InvalidChanges(wrong);
    const ready = changes.map((change) => (change.op === "screen" ? { op: change.op, ...stored(change) } : change));
    return { revision: await reviseDesign(root, key, project, revision, ready as DesignChange[], options) };
  },
};

const hasTitle = (markdown: string) => /^\uFEFF? {0,3}#[ \t]+\S/m.test(markdown);
const untitled: Problem[] = [{ code: "missing-title", problem: "This document has no title.", fix: "Start it with one # heading." }];
const document: Adapter = {
  content: { document: ["title", "markdown"] },
  ops: () => ["markdown", "replace"],
  parts: ["find", "start", "end"],
  check: ({ markdown = "" }) =>
    hasTitle(markdown) ? [] : untitled,
  async create({ root, project }, { markdown }, owner, suffix) {
    await documentRoot(root, true);
    const { key } = await writeDocument(root, `pending-${suffix}.md`, markdown!, project, owner);
    return { key, revision: sourceRevision(markdown!) };
  },
  async describe({ root }, key) {
    const { title, revision } = await documentContent(root, key);
    return { format: "document", title, revision };
  },
  async read({ root }, key, { find, start, end }) {
    const { markdown, title, revision } = await documentContent(root, key);
    if (find) return { saw: [{ part: "document", content: markdown, ranges: excerptRanges(markdown, find) }], result: { title, revision, ...excerpts(markdown, find) } };
    const lines = markdown.split("\n");
    const text = start || end ? lines.slice((start ?? 1) - 1, end).join("\n") : markdown;
    if (text.length > readLimit) throw tooLong(`Read parts of its ${lines.length} lines with start and end, or with find.`);
    const from = lines.slice(0, (start ?? 1) - 1).reduce((sum, line) => sum + line.length + 1, 0);
    return {
      // With the line break after it, so that parts read one after the other join up.
      saw: [{ part: "document", content: markdown, ranges: [[from, from + text.length + 1]] }],
      result: { title, revision, lines: lines.length, markdown: text },
    };
  },
  async contents({ root }, key) {
    const { markdown, revision } = await documentContent(root, key);
    return { revision, parts: { document: markdown } };
  },
  needs: (changes, { document }) =>
    changes.flatMap((change, index) =>
      change.op === "replace" ? pieces("document", occurrences(document, change.find), index > 0) : [{ part: "document" }]),
  wrote: (changes) => ({ wrote: changes.some(({ op }) => op === "markdown") ? ["document"] : [] }),
  where: () => [{ what: "This document", how: "Read it whole, or the lines you change with start and end" }],
  async revise({ root, project }, key, base, changes) {
    const { markdown, revision } = await documentContent(root, key);
    if (revision !== base) throw new ChangedDesign();
    let next = markdown;
    for (const [index, change] of changes.entries()) {
      if (change.op === "markdown") next = change.markdown;
      else if (change.op === "replace") {
        if (change.screen) throw reject("unexpected-field", "Documents have no screens.", "Leave out screen.", { change: index + 1 });
        const count = next.split(change.find).length - 1;
        if (count !== 1)
          throw reject("no-match", count ? "This text occurs more than once." : "This exact text isn’t in the document.", "Include enough surrounding text for exactly one match.", { change: index + 1 });
        next = applyOps(next, [{ find: change.find, replace: change.replace }]);
      }
    }
    if (hasTitle(markdown) && !hasTitle(next)) throw new InvalidChanges(untitled);
    return { revision: await saveDocument(root, project, key, base, next, "revision") };
  },
};

const spreadsheet: Adapter = {
  content: { spreadsheet: ["title", "sheets"] },
  ops: () => ["set", "insertRows"],
  parts: ["sheet", "start", "end"],
  check({ sheets = [] }) {
    const names = sheets.map(({ name }) => name.toLowerCase());
    return names.flatMap((name, index) =>
      names.indexOf(name) < index
        ? [{ code: "duplicate-sheet", problem: `Two sheets are named ${JSON.stringify(sheets[index].name)}.`, fix: "Give every sheet its own name. Case doesn’t count." }]
        : [],
    );
  },
  create: ({ root, project }, { title, sheets }, owner, suffix) =>
    createSpreadsheet(root, project, suffix, { title: title!, owner, sheets: sheets! }),
  async describe({ root }, key) {
    const { errors, ...state } = await describeSpreadsheet(root, key);
    return {
      format: "spreadsheet", ...state,
      ...(errors.length && {
        formulaErrors: errors.slice(0, 50),
        formulaErrorsNote: `The workbook is saved. ${errors.length} of its formulas calculate to an error. Fix them or tell the user.`,
      }),
    };
  },
  async read({ root }, key, { sheet, start, end }) {
    const { key: _, ...result } = await readSpreadsheet(root, key, sheet, start, end);
    const cells = new Map(result.rows.map((item) => [item.row, JSON.stringify(item.cells)]));
    const from = start ?? 1;
    // Empty rows too, up to a bound: someone may have cleared one it knew.
    const to = Math.min(end ?? from + 49, from + 9999);
    return {
      saw: Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => ({ part: row(result.sheet, from + i), content: cells.get(from + i) ?? "" })),
      result,
    };
  },
  async contents({ root }, key) {
    const { revision, rows } = await spreadsheetRows(root, key);
    return { revision, parts: Object.fromEntries(rows.map(({ sheet, row: number, cells }) => [row(sheet, number), JSON.stringify(cells)])) };
  },
  needs: (changes) =>
    changes.flatMap((change, index) => {
      if (change.op !== "set" && change.op !== "insertRows") return [];
      const first = change.op === "set" ? parseCell(change.cell).row : change.before;
      return Array.from({ length: change.op === "set" ? change.values.length : 1 }, (_, i) => first + i).flatMap((number) => {
        // Back to where this row was before the call. A row that the call itself inserted is new.
        for (const { sheet, op, ...earlier } of changes.slice(0, index).reverse() as SpreadsheetOp[]) {
          if (op !== "insertRows" || sheet !== change.sheet) continue;
          const { before, rows } = earlier as Extract<SpreadsheetOp, { op: "insertRows" }>;
          if (number >= before + rows.length) number -= rows.length;
          else if (number >= before) return [];
        }
        return [{ part: row(change.sheet, number) }];
      });
    }),
  wrote(changes) {
    // Rows go down when others are inserted above them, later changes in the same call included.
    const down = (list: Change[], part: string) => {
      const { sheet, number } = rowOf(part);
      return row(sheet, list.reduce((at, change) =>
        change.op === "insertRows" && change.sheet === sheet && at >= change.before ? at + change.rows.length : at, number));
    };
    return {
      moved: (part) => down(changes, part),
      wrote: changes.flatMap((change, index) => {
        const first = change.op === "set" ? parseCell(change.cell).row : change.op === "insertRows" ? change.before : 0;
        const count = change.op === "set" ? change.values.length : change.op === "insertRows" ? change.rows.length : 0;
        return Array.from({ length: count }, (_, i) =>
          down(changes.slice(index + 1), row((change as SpreadsheetOp).sheet, first + i)));
      }),
    };
  },
  where: (parts) =>
    [...new Set(parts.map((part) => rowOf(part).sheet))].map((sheet) => {
      const rows = parts.map(rowOf).filter((item) => item.sheet === sheet).map(({ number }) => number).sort((a, b) => a - b);
      const [first, last] = [rows[0], rows.at(-1)!];
      return {
        what: `Sheet ${JSON.stringify(sheet)}, ${first === last ? "row " + first : `rows ${first} to ${last}`}`,
        how: `Read it with sheet ${JSON.stringify(sheet)}, start ${first} and end ${last}`,
      };
    }),
  merges: (changes) => changes.every(({ op }) => op === "set"),
  revise: ({ root, project }, key, base, changes) => editSpreadsheet(root, project, key, base, changes as SpreadsheetOp[]),
};

export const adapters: Record<StoredFormat, Adapter> = { design, document, spreadsheet };

const page = `one complete HTML document ending in </body></html>, with inline CSS, system fonts and inline SVG. Give visible elements unique, stable data-art-id attributes: that exact name. For a picture, import its workspace file with ${importName} and use the src it returns. If you generated it, copy its file into the workspace first. Draw icons and logos as inline SVG. Nothing may point to a file or a URL. No scripts, event handlers, href, imports or forms. The user has no color or spacing panel, so never promise one.`;
const interactive = `Only for an explicitly requested interactive prototype set mode interactive and use inline classic scripts. ${remembering}`;
export const guides: Record<Format, string> = {
  app: `Use format app. ${chatApp(inspectName, reviseName)}`,
  design: `Each screen is ${page} Link screens with <button data-art-id="open" data-art-to="screen-id">. ${interactive}\n${guidance.design.replace(revisionGuide + "\n", "").replace(addApp, "")}\nMockups and page layouts are pages like these. For something that has to work with data or input, such as a dashboard, calculator or tracker, use format app, or add a screen with source to this design. Read the app guide first.`,
  slides: `Each slide is a screen of 1920×1080: ${page} ${interactive} Order the screens as the deck. One call takes about 100 KB. For a longer deck set planned to the full number of slides, send the first ones, then add the rest with ${reviseName} and op screen. The deck is unfinished until every planned slide is saved.\n${guidance.slides.replace(revisionGuide + " " + slideGuide + "\n", "").replace("On each new render include screen.notes", "On every slide include notes")}`,
  document: `Send complete plain Markdown. No front matter, wrapper fence or HTML.\n${guidance.document}`,
  spreadsheet: `Send every sheet with its rows from A1. Cells hold what a person would type in Excel: 14.5, "2027-05-01", "=SUM(D2:D9)". Start with a header row, keep one kind of value per column and give amounts a number format. A count of days between dates shows as a date unless you give its column the format "0". Use live formulas for totals, and refer to other sheets as Rates!B2. Later insert rows inside a total’s range so its formula expands. A saved workbook can still list formulaErrors. Fix those before you call it done.`,
};
