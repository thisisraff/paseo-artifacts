import { NewerArtifacts } from "./storage-format";
import { SheetHistoryError } from "./sheet-history";
import { lstat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import {
  defineAgentTool,
  type PluginHookContext,
  type PluginHookResult,
  type PluginHandlerContext,
  type PluginServerContext,
  type PluginSessionOpenRequest,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  askRefusals,
  askSheet,
  editCell,
  exportSheet,
  readSheet,
  resizeColumn,
  spreadsheetKey,
  spreadsheetOp,
  undoSheet,
} from "../shared/spreadsheet";
import type { Consent } from "./consent";
import type { Job } from "./creation";
import { opensHint, summaryField, withSummary } from "./change-summary";
import { guarded, noteRead, readFirst } from "./guarded";
import { readImport, saveImport } from "./spreadsheet-import";
import { artifactsFolder, ChangedDesign } from "./files";
import { InvalidChanges } from "./store";
import { adapters, inspectName, reviseName } from "./submission-formats";
import {
  editSpreadsheet,
  exportSpreadsheet,
  IncompleteFormula,
  rangeReference,
  resizeSpreadsheetColumn,
  SpreadsheetError,
  undoSpreadsheet,
  viewSpreadsheet,
} from "./spreadsheet";

export const readName = "paseo_artifacts_read_spreadsheet";
export const editName = "paseo_artifacts_edit_spreadsheet";
export const exportToolName = "paseo_artifacts_export_spreadsheet";
const guidance = `Spreadsheets live in artifacts/spreadsheets/<key>/. Never write those files or the .xlsx directly. Call ${readName} for the revision and only the rows you need, then ${editName} with that revision as base and small ops: set a cell or range, or insertRows above an existing row. Cells hold what a person would type in Excel ("14.5", "2027-05-01", "=SUM(D2:D9)"). Insert rows inside a total's range so its formula expands. Include a short summary of what changed (up to 140 characters) with each edit. Only when the user asks for an Excel file, call ${exportToolName}.`;

// A chat without a sheet of its own finds one by title. The tools above need a key, which users don't know.
const ordinary = `To read or change an Artifacts spreadsheet, find it by its title with ${inspectName}, read the rows you need there and change it with ${reviseName}. Don’t ask the user for a key and never write its files or the .xlsx directly. Only when the user asks for an Excel file, call ${exportToolName} with the part of its ID after spreadsheet/.`;
const findIt = `Find the spreadsheet by its title with ${inspectName}. Its key is the part of the ID after spreadsheet/.`;
const sheetKey = z.string().max(120).describe(`The part of the artifact ID after spreadsheet/. ${inspectName} lists the IDs`);
function requireKey(key: string) {
  if (!spreadsheetKey.safeParse(key).success)
    throw new SpreadsheetError(`${JSON.stringify(key)} isn’t a spreadsheet key. ${findIt}`);
}

async function workspace(paseo: PluginHandlerContext["paseo"], id: string | null) {
  const ref = id ? paseo.workspaces.ref(id) : null;
  if (!ref || !(await ref.refresh()) || !ref.directory)
    throw new SpreadsheetError("Workspace unavailable. Use a chat that belongs to a workspace.");
  return { root: ref.directory, project: ref.projectId ?? ref.directory };
}
// Tools reach every workspace chat, so a chat can ask before the first sheet exists.
async function requireSheets(root: string) {
  const missing = await lstat(join(root, artifactsFolder, "spreadsheets")).then(
    () => false,
    (e) => e.code === "ENOENT",
  );
  if (missing)
    throw new SpreadsheetError(
      "This workspace has no Artifacts spreadsheets yet. Import a .csv or .xlsx, or create a spreadsheet in Artifacts, then retry.",
    );
}
function failure(e: unknown) {
  if (e instanceof ChangedDesign)
    return {
      isError: true,
      text: `The spreadsheet changed. Call ${readName} again, then retry with the new revision.`,
    };
  // Only the guard's refusals come here. Its rows are named in the problem.
  if (e instanceof InvalidChanges)
    return {
      isError: true,
      text: readFirst(e, `Read those rows with ${readName} (sheet, fromRow, toRow)`),
    };
  if (e instanceof SpreadsheetError || e instanceof SheetHistoryError || e instanceof z.ZodError)
    return { isError: true, text: e.message };
  if ((e as NodeJS.ErrnoException)?.code === "ENOENT")
    return { isError: true, text: "No such spreadsheet. " + findIt };
  console.error("Artifacts spreadsheet tool failed", e);
  return { isError: true, text: `Unexpected error: ${e instanceof Error ? e.message : String(e)}` };
}

// Chats whose current turn read or edited a sheet, or was sent its brief, until the turn ends.
const working = new Map<string, Set<string>>();
export const stopWorking = (agentId: string) => working.delete(agentId);
export function touch(agent: { id?: string; workspaceId?: string | null }, key: string) {
  if (!agent.id) return;
  const keys = working.get(agent.id) ?? new Set();
  working.set(agent.id, keys.add((agent.workspaceId ?? "") + "\n" + key));
}
const readTool = defineAgentTool({
  name: readName,
  description:
    `For a brief or Ask that names this tool. Otherwise use ${inspectName}. ` +
    "Read part of an Artifacts spreadsheet: its revision, sheets with row counts, and the requested rows with typed cells and computed values of formulas.",
  input: z.object({
    key: sheetKey,
    sheet: z.string().optional().describe("Sheet name, default the first"),
    fromRow: z.number().int().min(1).optional(),
    toRow: z.number().int().min(1).optional().describe("Default fromRow + 49"),
  }),
  async execute({ key, sheet, fromRow, toRow }, { agent, paseo }) {
    touch(agent, key);
    try {
      const place = await workspace(paseo, agent.workspaceId);
      await requireSheets(place.root);
      requireKey(key);
      const { saw, result } = await adapters.spreadsheet.read(place, key, { sheet, start: fromRow, end: toRow });
      await noteRead(agent.id, place, "spreadsheet", key, saw);
      return { text: JSON.stringify({ key, ...result }) };
    } catch (e) {
      return failure(e);
    }
  },
});
const editTool = (active?: ReadonlyMap<string, Job>) => defineAgentTool({
  name: editName,
  description:
    `For a brief or Ask that names this tool. Otherwise use ${reviseName}. ` +
    "Change an Artifacts spreadsheet with small operations and save a revision. " +
    guidance,
  input: z.object({
    key: sheetKey,
    base: z.string().describe(`The exact revision from ${readName}`),
    summary: summaryField,
    title: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .describe("Short spreadsheet name, not the brief. Used only by the first edit of a new spreadsheet")
      .optional(),
    ops: z.array(spreadsheetOp).min(1).max(200),
  }),
  async execute({ key, base, ops, summary, title }, { agent, paseo }) {
    touch(agent, key);
    try {
      const { root, project } = await workspace(paseo, agent.workspaceId);
      await requireSheets(root);
      requireKey(key);
      const result = await guarded(agent.id, { root, project }, "spreadsheet", key, base, ops, () =>
        withSummary(summary, () => editSpreadsheet(root, project, key, base, ops, "revision", title)),
      );
      const job = active?.get(agent.id);
      if (job?.format === "spreadsheet" && job.key === key && job.workspaceId === agent.workspaceId) job.published = true;
      // Only a new sheet takes a title. Say so, so the agent doesn't report a rename.
      const kept = title && title !== result.title ? `\nTitle unchanged: this sheet is already named ${JSON.stringify(result.title)}.` : "";
      return { text: JSON.stringify({ ...result, open: opensHint(result.title) }) + kept };
    } catch (e) {
      return failure(e);
    }
  },
});
const exportTool = defineAgentTool({
  name: exportToolName,
  description:
    "Write the spreadsheet as a real Excel file named after its title, beside its source. Use only when the user asks for an Excel file or export.",
  input: z.object({ key: sheetKey }),
  async execute({ key }, { agent, paseo }) {
    try {
      const { root } = await workspace(paseo, agent.workspaceId);
      await requireSheets(root);
      requireKey(key);
      const path = await exportSpreadsheet(root, key);
      return { text: JSON.stringify({ file: basename(path), folder: `artifacts/spreadsheets/${key}` }) };
    } catch (e) {
      return failure(e);
    }
  },
});
export const importName = "paseo_artifacts_import_spreadsheet";
const importTool = (consent?: Consent) => defineAgentTool({
  name: importName,
  description:
    "Import a workspace .csv or .xlsx as a new independent Artifacts spreadsheet. " +
    "The original stays unchanged. Report the returned warnings to the user.",
  input: z.strictObject({ path: z.string().min(1).max(4096).describe("Workspace-relative file path") }),
  async execute({ path }, { agent, paseo, signal }) {
    try {
      const { root, project } = await workspace(paseo, agent.workspaceId);
      const file = await readImport(root, path, signal);
      const ask = await consent?.ask(path, file.title, importName, { agent, paseo });
      if (ask) return { text: JSON.stringify({ status: "needs-approval", next: ask }) };
      const result = await saveImport(root, project, file, signal, agent.id);
      // A chat opened before a plugin reload may lack read and edit. Reloading now would
      // interrupt this turn, so it reloads after the turn ends.
      if (sheetSessions.get(agent.id) !== true) reloadAfterTurn.add(agent.id);
      return { text: JSON.stringify({ ...result, open: opensHint(result.title) }) };
    } catch (e) {
      return failure(e);
    }
  },
});
const toolsFor = (consent?: Consent, active?: ReadonlyMap<string, Job>) =>
  [readTool, editTool(active), exportTool, importTool(consent)];
export const spreadsheetTools = toolsFor();

// Whether each open session got the read and edit tools. Every chat opened by this build does;
// a chat opened before a plugin reload or upgrade is unknown and gets at most one extra reload.
const sheetSessions = new Map<string, boolean>();
const reloadAfterTurn = new Set<string>();
type AgentHandle = ReturnType<PluginHandlerContext["paseo"]["agents"]["ref"]>;
const busy = (agent: AgentHandle) =>
  !!agent.activeTurn || agent.status === "running" || !!agent.current()?.nextTurnPending;
// Same pattern as Ask for designs and documents: reload only an idle chat.
export async function offerSheetTools(agent: AgentHandle) {
  if (sheetSessions.get(agent.id) === true) return;
  await agent.refresh();
  if (busy(agent))
    throw new SpreadsheetError(askRefusals.busy);
  await agent.reload();
}

// The brief attachment for a new spreadsheet. creation.ts sends it like the other formats.
export function spreadsheetBrief(key: string) {
  return `The accompanying message is the complete brief for a new Artifacts spreadsheet (${key}). Build it on this first turn: call ${readName} with key ${key} for its revision, then ${editName} on sheet "Sheet1" with a short title (not the brief), a header row, typed values and live formulas such as totals with =SUM. Keep it to what the brief asks. ${guidance}`;
}

// Editor RPCs. Hand edits save as studio revisions, so Undo and Redo use the same history.
const conflict = "The sheet changed since you started editing. Your input is kept. Save again to replace the current value.";
function saveFailure(e: unknown) {
  if (e instanceof ChangedDesign) return { status: "conflict" as const, message: conflict };
  if (e instanceof SpreadsheetError || e instanceof SheetHistoryError || e instanceof NewerArtifacts)
    return { status: "failed" as const, message: e.message };
  console.error("Artifacts spreadsheet save failed", e);
  return {
    status: "failed" as const,
    message: "Couldn’t save. Check the workspace connection and retry.",
  };
}
// agent.turn.after doesn't hold up the turn. A chat with a queued or new turn waits for the
// next turn end; the small window between this check and reload is the same as for Ask.
async function afterImport(id: string, paseo: PluginHandlerContext["paseo"]) {
  if (!reloadAfterTurn.has(id)) return;
  const agent = paseo.agents.ref(id);
  try {
    if (!(await agent.refresh()) || agent.archivedAt || busy(agent)) return;
    reloadAfterTurn.delete(id);
    await agent.reload();
  } catch {
    /* The next Ask or brief in this chat reloads it instead. */
  }
}

export function registerSpreadsheets(server: PluginServerContext) {
  server.handle(readSheet, async ({ workspaceId, key, sheet, fromRow, toRow }, { paseo }) => {
    const { root, project } = await workspace(paseo, workspaceId);
    const agents = [...working].filter(([, keys]) => keys.has(workspaceId + "\n" + key)).map(([id]) => id);
    return { ...(await viewSpreadsheet(root, project, key, sheet, fromRow, toRow)), agents };
  });
  server.handle(editCell, async ({ workspaceId, key, base, sheet, cell, input }, { paseo }) => {
    try {
      const { root, project } = await workspace(paseo, workspaceId);
      const op = { op: "set" as const, sheet, cell, values: [[input === "" ? null : input]] };
      return { status: "saved" as const, ...(await editSpreadsheet(root, project, key, base, [op], "text")) };
    } catch (e) {
      // The grid already names the cell beside the message.
      if (e instanceof IncompleteFormula) return { status: "failed" as const, message: e.reason };
      return saveFailure(e);
    }
  });
  server.handle(resizeColumn, async ({ workspaceId, key, sheet, column, width }, { paseo }) => {
    try {
      const { root, project } = await workspace(paseo, workspaceId);
      return {
        status: "saved" as const,
        ...(await resizeSpreadsheetColumn(root, project, key, sheet, column, width)),
      };
    } catch (e) {
      return saveFailure(e);
    }
  });
  server.handle(undoSheet, async ({ workspaceId, key, base, action }, { paseo }) => {
    try {
      const { root, project } = await workspace(paseo, workspaceId);
      const { revision } = await undoSpreadsheet(root, project, key, base, action);
      return { status: "saved" as const, revision };
    } catch (e) {
      return saveFailure(e);
    }
  });
  server.handle(exportSheet, async ({ workspaceId, key }, { paseo }) => {
    try {
      const { root } = await workspace(paseo, workspaceId);
      const path = await exportSpreadsheet(root, key);
      return { status: "exported" as const, file: `artifacts/spreadsheets/${key}/${basename(path)}` };
    } catch (e) {
      const known = e instanceof SpreadsheetError;
      if (!known) console.error("Artifacts spreadsheet export failed", e);
      return {
        status: "failed" as const,
        message: known
          ? e.message
          : "Couldn’t write the Excel file. Check the folder is writable, then retry.",
      };
    }
  });
  server.handle(askSheet, async ({ workspaceId, key, base, agentId, sheet, range }, { paseo }) => {
    const { root } = await workspace(paseo, workspaceId);
    const ref = paseo.agents.ref(agentId);
    await ref.refresh();
    if (ref.workspaceId !== workspaceId || ref.archivedAt || ref.current()?.background)
      throw new SpreadsheetError(askRefusals.chat);
    const { title, lines } = await rangeReference(root, key, base, sheet, range);
    await offerSheetTools(ref);
    const where = sheet + "!" + range;
    return {
      id: randomUUID(),
      identifier: title,
      // The range leads so it stays visible in the composer chip.
      title: where + " · " + title,
      subtitle: key,
      url: "paseo-artifacts://spreadsheet/" + key + "/" + encodeURIComponent(sheet) + "!" + range,
      resourceType: "spreadsheet",
      text: [
        `Artifacts spreadsheet ${key}, ${where}, at revision ${base}.`,
        `Call ${readName} for the current revision and rows, then ${editName} with that revision as base. Never write the files directly.`,
        lines.length ? "Cells (input → displayed value):" : "The range is empty.",
        ...lines,
      ].join("\n"),
    };
  });
}

// Wraps the one Artifacts open hook so the tools ride on its result instead of a second hook.
type Open = (
  payload: { request: PluginSessionOpenRequest },
  context: PluginHookContext,
) => Promise<PluginHookResult<"agent.open.before">>;
export function withSpreadsheetTools(
  server: PluginServerContext,
  consent?: Consent,
  active?: ReadonlyMap<string, Job>,
): PluginServerContext {
  const all = toolsFor(consent, active);
  const addHook = (name: string, handler: Open) =>
    server.addHook(
      name as "agent.open.before",
      name === "agent.open.before"
        ? async (payload, context) => offer(payload.request, await handler(payload, context), all)
        : name === "agent.turn.after"
          ? async (payload, context) => {
              try {
                return await handler(payload, context);
              } finally {
                const { agent } = payload as unknown as { agent: { id: string } };
                working.delete(agent.id);
                await afterImport(agent.id, context.paseo);
              }
            }
          : handler,
    );
  return Object.assign(Object.create(server), { addHook });
}

// The chat's newest artifact, as creation.ts links it at brief time.
const latest = z.object({ format: z.string().optional(), key: z.string(), card: z.boolean().optional() });
async function offer(
  request: PluginSessionOpenRequest,
  result: PluginHookResult<"agent.open.before">,
  all: typeof spreadsheetTools,
) {
  if (request.purpose !== "interactive" || request.background || !request.capabilities.tools || !request.cwd)
    return result;
  const hasSheets = await lstat(join(request.cwd, artifactsFolder, "spreadsheets")).then(
    (s) => s.isDirectory(),
    () => false,
  );
  const base = result ?? request;
  // Offer every tool even before the first sheet: the SDK attaches tools only when a chat opens,
  // and a sheet can arrive later from the Import button or another chat.
  const tools = request.workspaceId
    ? all.filter((t) => !request.capabilities.disabledTools.includes(t.name))
    : [];
  sheetSessions.set(request.agentId, true);
  reloadAfterTurn.delete(request.agentId);
  if (!tools.length) return result;
  const linked = latest.safeParse(request.metadata?.["paseo-artifacts.latest"]).data;
  // A chat that works on a sheet from a brief keeps the tools its brief names.
  const text =
    linked?.format === "spreadsheet" && !linked.card
      ? `This chat is linked to the Artifacts spreadsheet ${linked.key}. A new brief attachment selects the new spreadsheet for subsequent work. ${guidance}`
      : [inspectName, reviseName].some((name) => request.capabilities.disabledTools.includes(name)) ? guidance : ordinary;
  return {
    ...base,
    tools: [...base.tools, ...tools],
    ...(hasSheets && request.capabilities.appendSystemPrompt
      ? { appendSystemPrompt: [...(base.appendSystemPrompt ?? []), text] }
      : {}),
  };
}
