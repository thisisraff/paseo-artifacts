import { PluginAttachmentItemSchema, defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { chunkSize } from "./slide-export";

// Source of truth for a spreadsheet folder: artifacts/spreadsheets/<key>/
//   spreadsheet.json  manifest (ID, title, sheets, column formats)
//   <sheet>.jsonl     line N is row N: {"A":"Food","D":"14.5"}, blank for an empty row
//   <title>.xlsx      written only by Export, never part of history
export const spreadsheetKey = z.string().regex(/^[a-z0-9][a-z0-9-]{0,95}$/);
export const sheetFile = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}\.jsonl$/);
export const columnName = z.string().regex(/^[A-Z]{1,3}$/);
// A cell holds what a person would type: "Food", "14.5", "2027-05-01", "=SUM(C2:C9)", "'0012".
export const cellInput = z.string().max(32_767);

export const manifestSchema = z
  .object({
    artifactId: z.string().uuid(),
    title: z.string().min(1).max(180),
    sheets: z
      .array(
        z
          .object({
            name: z.string().min(1).max(31),
            file: sheetFile,
            // A cell-specific Excel number format takes precedence over its column.
            cellFormats: z.record(z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}$/), z.string().max(255)).optional(),
            columns: z
              .record(
                columnName,
                z
                  .object({
                    width: z.number().positive().max(255).optional(),
                    format: z.string().max(255).optional(),
                  })
                  .strict(),
              )
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .max(64),
  })
  .strict();
export type Manifest = z.infer<typeof manifestSchema>;

// One sheet line: the row's cells by column. The line number is the row number.
export const rowCells = z.record(columnName, cellInput);

const value = z.union([z.string(), z.number(), z.boolean()]).transform(String).pipe(cellInput);
export const cellRef = z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}$/);
export const spreadsheetOp = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("set"),
      sheet: z.string(),
      cell: cellRef.describe("Top-left cell, e.g. C12"),
      values: z
        .array(z.array(value.nullable()).min(1))
        .min(1)
        .describe("Rows of typed values from that cell. null clears a cell."),
    })
    .strict(),
  z
    .object({
      op: z.literal("insertRows"),
      sheet: z.string(),
      before: z.number().int().min(1).describe("Existing row number to insert above"),
      rows: z
        .array(z.array(value.nullable()))
        .min(1)
        .max(500)
        .describe("New rows, values from column A"),
    })
    .strict(),
]);
export type SpreadsheetOp = z.infer<typeof spreadsheetOp>;

export function columnIndex(name: string) {
  let n = 0;
  for (const c of name) n = n * 26 + c.charCodeAt(0) - 64;
  return n;
}
export function columnLetters(n: number) {
  let s = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
export function parseCell(ref: string) {
  const [, col, row] = /^([A-Z]+)(\d+)$/.exec(cellRef.parse(ref))!;
  return { row: Number(row), column: columnIndex(col) };
}

// Editor contracts. Rows come in windows so a 2,000-row sheet never travels whole.
const at = { workspaceId: z.string().min(1), key: spreadsheetKey };
const revision = z.string().regex(/^[a-f0-9]{64}$/);
export const cellRange = z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}(?::[A-Z]{1,3}[1-9][0-9]{0,6})?$/);
export const viewWindow = 500;
export const readSheet = defineRpc({
  name: "artifacts.spreadsheet",
  input: z
    .object({
      ...at,
      sheet: z.string().optional(),
      fromRow: z.number().int().min(1),
      toRow: z.number().int().min(1),
    })
    .strict()
    .refine((r) => r.toRow >= r.fromRow && r.toRow - r.fromRow < viewWindow),
  output: z.object({
    key: z.string(),
    title: z.string(),
    revision,
    sheet: z.string(),
    sheets: z.array(z.object({ name: z.string(), lastRow: z.number(), lastColumn: z.number() })),
    widths: z.record(columnName, z.number()),
    rows: z.array(
      z.object({
        row: z.number(),
        cells: z.record(columnName, z.object({ input: z.string(), value: z.string() })),
      }),
    ),
    undo: z.boolean(),
    redo: z.boolean(),
    changeSource: z.enum(["agent", "disk", "studio"]),
    // The chat that made or imported this sheet.
    agentId: z.string().optional(),
    // Chats whose current turn read or edited this sheet.
    agents: z.array(z.string()),
  }),
});
const saved = z.discriminatedUnion("status", [
  z.object({ status: z.literal("saved"), revision }),
  z.object({ status: z.enum(["conflict", "failed"]), message: z.string() }),
]);
export type SheetSaveResult = z.infer<typeof saved>;
export const editCell = defineRpc({
  name: "artifacts.spreadsheet.edit",
  input: z.object({ ...at, base: revision, sheet: z.string(), cell: cellRef, input: cellInput }).strict(),
  output: saved,
});
export const undoSheet = defineRpc({
  name: "artifacts.spreadsheet.undo",
  input: z.object({ ...at, base: revision, action: z.enum(["undo", "redo"]) }).strict(),
  output: saved,
});
// Widths the studio can set, in characters. The grid draws nothing narrower than 6.
export const widthLimits = { min: 6, max: 255 };
// No base: a width never replaces a cell value, so it applies to the latest version. `previous`
// is that version, so input typed meanwhile can tell this save from someone else's change.
export const resizeColumn = defineRpc({
  name: "artifacts.spreadsheet.width",
  input: z
    .object({
      ...at,
      sheet: z.string(),
      column: columnName.refine((c) => columnIndex(c) <= 16_384),
      // null fits the content again.
      width: z.number().int().min(widthLimits.min).max(widthLimits.max).nullable(),
    })
    .strict(),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("saved"), revision, previous: revision }),
    z.object({ status: z.enum(["conflict", "failed"]), message: z.string() }),
  ]),
});
export const exportSheet = defineRpc({
  name: "artifacts.spreadsheet.export",
  input: z.object(at).strict(),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("exported"), file: z.string() }),
    z.object({ status: z.literal("failed"), message: z.string() }),
  ]),
});
export const askSheet = defineRpc({
  name: "artifacts.spreadsheet.ask",
  input: z
    .object({ ...at, base: revision, agentId: z.string().min(1), sheet: z.string(), range: cellRange })
    .strict(),
  output: PluginAttachmentItemSchema,
});
// Import from New artifact. The browser sends the file in deck-export-sized base64 parts.
// Uploads wait in daemon memory, so a workbook gets a smaller cap than the agent tool's 128 MB.
export const uploadLimit = 32_000_000;
export const uploadTooLarge =
  "This workbook is over 32 MB. Put it in the workspace and ask an agent to import it.";
const ticket = z.string().uuid();
export const importSheet = defineRpc({
  name: "artifacts.spreadsheet.import",
  input: z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("start"),
      workspaceId: z.string().min(1),
      name: z.string().min(1).max(255),
      size: z.number().int().nonnegative(),
    }),
    z.strictObject({
      action: z.literal("part"),
      ticket,
      offset: z.number().int().nonnegative(),
      data: z.string().min(4).max(chunkSize),
      last: z.boolean(),
    }),
    z.strictObject({ action: z.literal("cancel"), ticket }),
  ]),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("ready"), ticket }),
    z.object({ status: z.literal("ok") }),
    z.object({
      status: z.literal("imported"),
      key: z.string(),
      title: z.string(),
      warnings: z.array(z.string()),
    }),
    z.object({ status: z.literal("failed"), message: z.string() }),
  ]),
});
// Ask refusals the editor shows as they are. The RPC layer may wrap the message.
export const askRefusals = {
  busy: "This chat is busy, and it needs a reload to work on spreadsheets. Wait for it to finish, then retry Ask.",
  chat: "Choose a chat in this workspace, then retry Ask.",
};
export function askNotice(message: string) {
  const refusal = Object.values(askRefusals).find((r) => message.includes(r));
  if (refusal) return refusal;
  return /changed|range|cells/.test(message) ? message : "Check the chat connection, then retry Ask.";
}
