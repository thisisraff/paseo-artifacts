import { documentExcerpt } from "./gallery-text";
import { changeSummary } from "./change-summary";
import { matchesSheetFile, packSheet, SheetHistoryError, unpackSheet } from "./sheet-history";
import { documentPrefix, inventory, problem, rememberFailure } from "./archive-health";
import { saved } from "./personal";
import { submitted } from "./gallery-metadata";
import { opensApp, type ArchiveItem } from "../shared/library";
import { documentName } from "../shared/document";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { designFile, spreadsheetFile, storedFile, NewerArtifacts } from "./storage-format";
import { lstat, mkdir, realpath, unlink, readdir, rm, rmdir } from "node:fs/promises";
import { z } from "zod";
import { ChangedDesign, atomic, safe, read, sourceRevision as hash, serialize } from "./files";

export type Files = Record<string, string | null>;
type Kind =
  | "disk"
  | "take"
  | "restore"
  | "create"
  | "agent"
  | "layout"
  | "move"
  | "text"
  | "controls"
  | "undo"
  | "redo"
  | "agent-feedback"
  | "feedback"
  | "revision";
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const indexSchema = z.record(
  z
    .string()
    .regex(/^(?:design\.json|spreadsheet\.json|[a-z0-9][a-z0-9_-]*\.(?:html|tsx|jsonl))$/)
    .or(documentName),
  digest.nullable(),
);
const logSchema = z.object({
  sheetObjects: z.literal("br1").optional(),
  components: z.literal(true).optional(),
  brief: z.string().optional(),
  chatTitle: z.string().optional(),
  copiedFrom: z.string().optional(),
  importedFrom: z.object({ name: z.string(), digest }).optional(),
  referencedFrom: z.object({ artifactId: z.string().uuid().or(digest), revision: digest }).optional(),
  posterRoots: z.record(digest, digest).optional(),
  posterFiles: z.record(digest, z.array(digest)).optional(),
  designKeys: z.record(digest, z.string()).optional(),
  documentAgent: z.string().optional(),
  // Preserve each last readable file even if it goes missing in newer indexes.
  latest: z.record(digest, indexSchema).optional(),
  entries: z.array(
    z.object({
      kind: z.string(),
      summary: z.string().optional(),
      batch: z.string().optional(),
      workspace: digest,
      before: digest,
      after: digest,
      at: z.string(),
    }),
  ),
});
// A log stays v1 until it references compressed rows or an App's source. Never downgrade on prune or deletion.
const logFile = storedFile(
  logSchema,
  undefined,
  (data) => data.sheetObjects === "br1" || data.components === true,
);
type Log = z.infer<typeof logSchema>;

// Single location policy. Never fall back to a personal profile in tests or QA.
const location = ["plugin-data", "paseo-artifacts"];
export function personalDirectory() {
  return storage([], true);
}
export function galleryDirectory() {
  return storage(["gallery"], true);
}
// What each chat has read or written (see seen.ts).
export function seenDirectory() {
  return storage(["seen"], true);
}
// Pictures agents imported, named by their content. Saved pages and their history only hold the name.
// shortcut: nothing removes a picture, add a sweep over every log and workspace if they add up
export function imageDirectory(create: boolean) {
  return storage(["images"], create);
}
export function posterDirectory(workspace: string, create: boolean) {
  return storage(["posters", digest.parse(workspace)], create);
}
export function stateDirectory(project: string, create: boolean) {
  return storage(["state", hash(project)], create);
}
async function directory(project: string, id: string, create: boolean) {
  return storage([hash(project), z.string().uuid().parse(id)], create);
}
async function storage(parts: string[], create = false) {
  const home = process.env.PASEO_HOME;
  if (!home) throw Error("Set PASEO_HOME for revision storage.");
  let path = await realpath(home);
  for (const part of [...location, ...parts]) {
    path = join(path, part);
    if (create)
      await mkdir(path, { mode: 0o700 }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      });
    await safe(path, true);
  }
  return path;
}
function index(files: Files) {
  return JSON.stringify(
    Object.fromEntries(
      Object.keys(files)
        .sort()
        .map((key) => [key, files[key] === null ? null : hash(files[key])]),
    ),
  );
}
export const version = (files: Files) => hash(index(files));
async function load(path: string, sheet = false) {
  try {
    return await read(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    if (sheet) throw new SheetHistoryError();
    throw e;
  }
}
async function put(
  objects: string,
  value: string,
  sheet: boolean,
  current?: { path: string; compressed: boolean },
) {
  const id = hash(value);
  const stored = await load(join(objects, id), sheet);
  if (stored === value) return false;
  if (stored !== null) {
    if (!sheet) throw Error("Corrupt revision object.");
    try {
      await unpackSheet(stored, id);
      return true;
    } catch (error) {
      if (!(error instanceof SheetHistoryError) || !current) throw error;
      if (!(await matchesSheetFile(current.path, value).catch(() => false))) throw error;
    }
  }
  // A repair must stay readable by the existing log even if the edit later fails.
  const encoded = sheet && (stored === null || current?.compressed) ? await packSheet(value) : value;
  await atomic(objects, id, encoded, stored);
  return encoded !== value;
}
async function blob(objects: string, key: string, file?: string) {
  const path = join(objects, digest.parse(key));
  if (file?.endsWith(".jsonl")) {
    const raw = await load(path, true);
    if (raw === null) throw new SheetHistoryError();
    return unpackSheet(raw, key);
  }
  const raw = await read(path);
  if (hash(raw) !== key) throw Error("Corrupt revision object.");
  return raw;
}
async function restore(objects: string, id: string, before?: Files) {
  const entries = indexSchema.parse(JSON.parse(await blob(objects, id)));
  const files: Files = {};
  for (const [file, key] of Object.entries(entries)) {
    // Undo may share an unchanged sheet with its target. Let put verify or
    // repair that object once, before writing any workspace files.
    const current = file.endsWith(".jsonl") && before?.[file];
    if (typeof current === "string" && hash(current) === key) files[file] = current;
    else files[file] = key === null ? null : await blob(objects, key, file);
  }
  return files;
}
// The files of an earlier revision, while the history still has them.
export async function filesAt(project: string, id: string, revision: string) {
  return restore(join(await directory(project, id, false), "objects"), z.string().regex(/^[a-f0-9]{64}$/).parse(revision));
}
// Keep complete recent turns plus the latest snapshot for each worktree.
// Publish the smaller log before sweeping, so a crash can only leave extra blobs.
const limit = 100;
function retain(log: Log) {
  // A first snapshot of existing files isn't a change, so it must not push one out.
  const changes = log.entries.filter((e) => e.kind !== "create" || e.before !== e.after);
  const recent = changes.slice(-limit);
  const latest = new Map(log.entries.map((e) => [e.workspace, e]));
  if (recent[0]?.batch && changes.at(-limit - 1)?.batch === recent[0].batch) {
    const cut = recent[0].batch;
    while (recent[0]?.batch === cut) recent.shift();
  }
  const keep = new Set([...latest.values(), ...recent]);
  log.entries = log.entries.filter((e) => keep.has(e));
}
async function referenced(objects: string, log: Log, tolerateMissing = false) {
  const roots = new Set(log.entries.flatMap((e) => [e.before, e.after]));
  const live = new Set(roots);
  for (const files of Object.values(log.latest ?? {})) {
    for (const key of Object.values(files)) if (key) live.add(key);
  }
  for (const id of roots) {
    try {
      const files = indexSchema.parse(JSON.parse(await blob(objects, id)));
      for (const key of Object.values(files)) if (key) live.add(key);
    } catch (error) {
      // For deletion, never infer ownership of files behind a broken index.
      if (!tolerateMissing) throw error;
    }
  }
  return live;
}
async function collect(objects: string, log: Log) {
  const live = await referenced(objects, log);
  for (const id of await readdir(objects))
    if (digest.safeParse(id).success && !live.has(id)) await unlink(join(objects, id));
}
function stacks(log: Log, workspace: string) {
  type Step = { id: string; batch?: string };
  const undo: Step[] = [],
    redo: Step[] = [];
  let head: string | undefined;
  for (const e of log.entries) {
    if (e.workspace !== workspace) continue;
    if (head !== e.before || e.kind === "restore" || e.kind === "create" || e.kind === "agent") {
      undo.length = 0;
      redo.length = 0;
    }
    head = e.after;
    if (e.kind === "feedback" || e.kind === "agent-feedback") continue;
    if (e.kind === "revision" && e.batch && undo.at(-1)?.batch === e.batch) continue;
    if (e.kind === "undo") {
      redo.push({ id: e.before, batch: undo.pop()?.batch });
    } else if (e.kind === "redo") {
      undo.push({ id: e.before, batch: redo.pop()?.batch });
    } else if (e.kind !== "restore" && e.kind !== "create" && e.kind !== "agent") {
      undo.push({ id: e.before, batch: e.batch });
      redo.length = 0;
    }
  }
  return { undo: undo.at(-1), redo: redo.at(-1), head };
}
export async function available(
  project: string,
  root: string,
  id: string | undefined,
  revision: string,
) {
  try {
    if (id) {
      const path = await directory(project, id, false);
      const log = logFile.read(await read(join(path, "log.json")));
      const workspace = hash(root);
      const { undo, redo } = stacks(log, workspace);
      const last = log.entries.findLast((e) => e.workspace === workspace);
      const changeSource =
        last?.after !== revision
          ? "disk"
          : ["agent", "revision", "agent-feedback"].includes(last.kind)
            ? "agent"
            : "studio";
      return {
        changeSource,
        undo: !!undo,
        redo: !!redo,
        undoAgent: !!undo?.batch,
        redoAgent: !!redo?.batch,
      } as const;
    }
  } catch (error) {
    if (error instanceof NewerArtifacts) throw error;
    /* Opening working files must remain possible while the store is unavailable. */
  }
  return {
    changeSource: "disk",
    undo: false,
    redo: false,
    undoAgent: false,
    redoAgent: false,
  } as const;
}

export async function commit(
  dir: string,
  project: string,
  root: string,
  id: string,
  kind: Kind,
  before: Files,
  next: Files,
  batch?: string,
  // observed: record the files as they are, without rewriting them or marking them as seen.
  document?: { owner?: string; previous?: Files; copiedFrom?: string; observed?: boolean },
  importedFrom?: Log["importedFrom"],
) {
  const path = await directory(project, id, true);
  await serialize(path, "log", async () => {
    const raw = await load(join(path, "log.json"));
    const log: Log = raw === null ? { entries: [] } : logFile.read(raw);
    const objects = join(path, "objects");
    await mkdir(objects, { mode: 0o700 }).catch((error) => {
      if (error.code !== "EEXIST") throw error;
    });
    await safe(objects, true);
    const workspace = hash(root);
    let redoneBatch: string | undefined;
    if (kind === "undo" || kind === "redo") {
      const stack = stacks(log, workspace);
      const target = stack[kind];
      if (kind === "redo") redoneBatch = target?.batch;
      if (!target || stack.head !== version(before)) throw new ChangedDesign();
      next = await restore(objects, target.id, before);
      // A spreadsheet snapshot restores its source files. The .xlsx is only written by Export.
      if (before["spreadsheet.json"] !== undefined) {
        if (typeof next["spreadsheet.json"] !== "string") throw new ChangedDesign();
      } else if (before["design.json"] === undefined) {
        const [key] = Object.keys(before);
        if (
          !documentName.safeParse(key).success ||
          Object.keys(next).length !== 1 ||
          typeof next[key] !== "string"
        )
          throw new ChangedDesign();
      } else {
        // Delivery, resolution and job completion are independent of artwork history.
        const current = designFile.read(before["design.json"]!);
        const restored = designFile.read(next["design.json"]!);
        for (const pin of current.pins ?? []) {
          if (target.batch && pin.batch === target.batch) {
            if (kind === "undo") pin.undone = true;
            else delete pin.undone;
          }
        }
        next["design.json"] = JSON.stringify(
          {
            ...restored,
            generating: current.generating,
            pins: current.pins,
            nextPin: current.nextPin,
          },
          null,
          2,
        );
      }
    }
    // A restored snapshot may predate explicit versions. Stamp only the working
    // copy, leaving the historical object and its content hash intact.
    if (next["spreadsheet.json"] && next["spreadsheet.json"] !== before["spreadsheet.json"]) {
      next["spreadsheet.json"] = spreadsheetFile.forWrite(next["spreadsheet.json"], "\n").raw;
    }
    let owner = document?.owner;
    if (next["design.json"]) {
      const key = basename(dir);
      (log.designKeys ??= {})[workspace] = key;
      const location = hash(await realpath(root));
      (log.posterRoots ??= {})[workspace] = location;
      const names = new Set(log.posterFiles?.[location]);
      const { parsed: design, raw: stamped } = designFile.forWrite(next["design.json"]);
      if (!document?.observed) next["design.json"] = stamped;
      owner = design.owner;
      if (design.boards.some((board) => board.mode === "component")) log.components = true;
      for (const board of design.boards) names.add(hash(JSON.stringify([key, board.id])));
      (log.posterFiles ??= {})[location] = [...names];
    }
    // Library restores a spreadsheet under the name it had in that workspace.
    if (next["spreadsheet.json"]) (log.designKeys ??= {})[workspace] = basename(dir);
    const submission =
      kind === "agent" && !log.brief
        ? submitted(root, document?.owner ? Object.keys(next)[0] : basename(dir), owner)
        : undefined;
    if (submission) Object.assign(log, submission.data);
    if (kind === "restore") delete log.documentAgent;
    if (importedFrom) log.importedFrom = importedFrom;
    if (document?.copiedFrom) log.copiedFrom = document.copiedFrom;
    if (document?.owner) log.documentAgent = document.owner;
    // Keep the assigned identity when undoing the first edit to a legacy design.
    // For observed external writes and Take theirs, history starts at a
    // different value than the one we must verify on disk.
    const base = { ...(document?.previous ?? before) };
    if (base["design.json"]) {
      const original = designFile.read(base["design.json"]);
      if (!original.artifactId)
        base["design.json"] = designFile.write({ ...original, artifactId: id }, 2);
    }
    const compressed = log.sheetObjects === "br1";
    const stored = new Set<string>();
    for (const files of [base, next]) {
      for (const [name, value] of Object.entries(files)) {
        if (value === null || stored.has(value)) continue;
        const sheet = name.endsWith(".jsonl");
        const current = sheet && files === base && value === before[name] && before["spreadsheet.json"]
          ? { path: join(dir, name), compressed }
          : undefined;
        if (await put(objects, value, sheet, current)) log.sheetObjects = "br1";
        stored.add(value);
      }
    }
    for (const value of new Set([index(base), index(next)])) await put(objects, value, false);
    const latest = (log.latest ??= {});
    const known = (latest[workspace] ??= {});
    for (const [file, value] of Object.entries(next)) if (value !== null) known[file] = hash(value);
    // A redo restores an earlier change, so it keeps that change's own summary.
    // Design redos merge current pins, so an agent batch is found by its batch, not its bytes.
    const redone =
      kind === "redo"
        ? log.entries.findLast(
            (e) =>
              e.workspace === workspace &&
              (redoneBatch
                ? e.batch === redoneBatch && e.kind === "revision"
                : e.after === version(next) && e.kind !== "undo"),
          )?.summary
        : undefined;
    log.entries.push({
      summary: redone ?? changeSummary(kind),
      workspace,
      kind,
      batch,
      before: version(base),
      after: version(next),
      at: new Date().toISOString(),
    });
    const prune = log.entries.length > limit;
    if (prune) retain(log);
    const changes = Object.keys(next)
      .filter((k) => before[k] !== next[k])
      .sort((a, b) => Number(a === "design.json") - Number(b === "design.json"));
    const applied: string[] = [];
    try {
      for (const [name, value] of Object.entries(before)) {
        if (value !== null && (await read(join(dir, name))) !== value) throw new ChangedDesign();
      }
      for (const name of changes) {
        if (next[name] === null || before[name] === null) throw new ChangedDesign();
        await atomic(dir, name, next[name], before[name] ?? null);
        applied.push(name);
      }
      await atomic(path, "log.json", logFile.write(log), raw);
      submission?.complete();
      // Personal state cannot roll back an already durable edit.
      if (!document?.observed) await saved(kind, id, root, dir, next, version(next)).catch(() => {});
    } catch (error) {
      // Only roll back bytes we still own. Leave an intervening external write alone.
      for (const name of applied.reverse()) {
        if (before[name] != null) await atomic(dir, name, before[name], next[name]);
        else if ((await read(join(dir, name))) === next[name]) await unlink(join(dir, name));
      }
      throw error;
    }
    if (prune)
      await collect(objects, log).catch(() => {
        /* Retry cleanup after the next commit. */
      });
  }).catch((error) => {
    if (error instanceof SheetHistoryError && before["spreadsheet.json"])
      throw new SheetHistoryError(true);
    throw error;
  });
}

// The workspace marker outlives its worktree. Keep enough evidence to identify
// a copy even if its log later becomes unreadable. Older markers lack this.
const marker = z.object({
  project: z.string(), name: z.string(), workspace: digest,
  copies: z.record(z.string().uuid(), z.object({
    snapshot: digest, key: z.string().optional(), exclusive: digest.optional(),
  })).optional(),
});
type Marker = z.infer<typeof marker>;
const markerFile = storedFile(marker);
async function children(parts: string[]) {
  try {
    return await readdir(await storage(parts));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
export async function archive(project: string, root: string, name: string) {
  const part = hash(project);
  const ids = await children([part]);
  if (!ids.length) return;
  const workspace = hash(root);
  const folder = await storage([part, "archived"], true);
  const previous = await load(join(folder, workspace));
  if (previous !== null) markerFile.read(previous);
  const copies: NonNullable<Marker["copies"]> = {};
  for (const id of ids) {
    if (!z.string().uuid().safeParse(id).success) continue;
    try {
      const { dir, log } = await loadLog(project, id);
      const last = log.entries.findLast(e => e.workspace === workspace);
      if (!last) continue;
      copies[id] = { snapshot: last.after, key: historyKey(log, workspace) };
      if (log.entries.every(e => e.workspace === workspace)) {
        const objects = await safe(join(dir, "objects"), true);
        const owned = await referenced(objects, log);
        copies[id].exclusive = hash(JSON.stringify([...owned].sort()));
      }
    } catch { /* One unreadable log must not prevent archiving its neighbors. */ }
  }
  await atomic(folder, workspace, markerFile.write({ project, name, workspace, copies }), previous);
}
function historyKey(log: Log, workspace: string) {
  return log.designKeys?.[workspace] ??
    Object.keys(log.latest?.[workspace] ?? {}).find(file => documentName.safeParse(file).success);
}

async function loadLog(project: string, id: string) {
  const dir = await directory(project, id, false);
  return { dir, log: logFile.read(await read(join(dir, "log.json"))) };
}
// Drop the history of an artifact whose only entry is its creation (a brief that never
// reached its agent). Any later entry is real work and is kept.
export async function discardCreated(project: string, id: string) {
  const { dir, log } = await loadLog(project, id);
  if (log.entries.length !== 1 || log.entries[0].kind !== "create") return false;
  await rm(dir, { recursive: true });
  return true;
}
// M1 stored the filename in the snapshot index, never inside Markdown.
// Find its existing log even after a restart. External files get one when opened.
export async function documentHistory(project: string, root: string, name: string) {
  const workspace = hash(root);
  let unknown: NewerArtifacts | undefined;
  for (const id of await children([hash(project)])) {
    if (!z.string().uuid().safeParse(id).success) continue;
    try {
      const { dir, log } = await loadLog(project, id);
      const latest = log.latest?.[workspace]?.[name];
      if (!latest) continue;
      const { undo, redo } = stacks(log, workspace);
      const last = log.entries.findLast((e) => e.workspace === workspace);
      return {
        id,
        agentId: log.documentAgent,
        copiedFrom: log.copiedFrom,
        undo: !!undo,
        redo: !!redo,
        latest,
        changeSource:
          last?.kind === "revision" || last?.kind === "agent"
            ? ("agent" as const)
            : last?.kind === "disk"
              ? ("disk" as const)
              : ("studio" as const),
        previous: async () => {
          const objects = await safe(join(dir, "objects"), true);
          const value = await read(join(objects, latest));
          if (hash(value) !== latest) throw Error("Corrupt document snapshot.");
          return value;
        },
      };
    } catch (error) {
      if (error instanceof NewerArtifacts) {
        unknown = error;
        continue;
      }
      // A concurrent or interrupted first commit may have objects but no log yet.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  // Plain Markdown carries no ID. Never assign a second history while the
  // only matching filename might be indexed by an unreadable newer log.
  if (unknown) throw unknown;
  return { id: randomUUID(), undo: false, redo: false };
}

// One pass over project logs, never one lookup per Markdown file.
export async function documentIds(project: string, root: string) {
  const result = new Map<string, string>();
  const workspace = hash(root);
  for (const id of await children([hash(project)])) {
    if (!z.string().uuid().safeParse(id).success) continue;
    try {
      const { log } = await loadLog(project, id);
      for (const key of Object.keys(log.latest?.[workspace] ?? {}))
        if (documentName.safeParse(key).success) result.set(key, id);
    } catch {
      /* Damaged history must not hide working files. */
    }
  }
  return result;
}

export type { ArchiveItem } from "../shared/library";

async function snapshotDetails(objects: string, index: unknown, id: string) {
  const files = indexSchema.parse(index);
  const [name] = Object.keys(files);
  const document = Object.keys(files).length === 1 && documentName.safeParse(name).success;
  const sheet = !document && files["spreadsheet.json"] !== undefined;
  const key = files[document ? name : sheet ? "spreadsheet.json" : "design.json"];
  if (!key) return;
  const raw = document ? await documentPrefix(join(objects, key)) : await blob(objects, key);
  if (sheet) {
    const manifest = spreadsheetFile.read(raw);
    if (manifest.artifactId === id) return { type: "spreadsheet", title: manifest.title } as const;
    return;
  }
  if (document) {
    const title = raw.match(/^\uFEFF? {0,3}#[ \t]+(.+)$/m)?.[1].trim().slice(0, 180) ||
      name.slice(0, -3).trim() || name;
    return { type: "document", title, excerpt: documentExcerpt(raw) } as const;
  }
  const design = designFile.read(raw);
  if (design.artifactId === id)
    return { type: "design", title: design.title, kind: design.kind, ...opensApp(design.boards), boards: design.boards.length } as const;
}

// With no readable log, bound title recovery to recent small objects.
async function archivedTitle(project: string, id: string) {
  const objects = await safe(join(await directory(project, id, false), "objects"), true);
  const candidates = [];
  for (const name of await readdir(objects)) {
    if (!digest.safeParse(name).success) continue;
    const stat = await lstat(join(objects, name)).catch(() => undefined);
    if (stat?.isFile() && stat.size <= 65536) candidates.push({ name, time: stat.mtimeMs });
  }
  for (const { name } of candidates.sort((a, b) => b.time - a.time).slice(0, 12)) {
    try {
      const raw = await blob(objects, name);
      const data = JSON.parse(raw);
      // The manifest can survive even when its index no longer does.
      if (data?.artifactId === id)
        return (data.sheets ? spreadsheetFile : designFile).read(raw).title;
      const details = await snapshotDetails(objects, data, id);
      if (details) return details.title;
    } catch (error) {
      if (error instanceof NewerArtifacts && error.label) return error.label;
      // Most objects are content, not snapshot indexes.
    }
  }
}

const uncertain = "Can’t verify which workspace owns this history.";
const unsafe = "Check for extra files, links or unreadable history before deleting.";
const missing = "A saved file is missing.";
function failure(error: unknown) {
  if (error instanceof NewerArtifacts) return error.message;
  return (error as NodeJS.ErrnoException).code === "ENOENT"
    ? missing : "A saved file is unreadable or failed its integrity check.";
}

async function archiveCard(info: Marker, id: string, log?: Log, error?: unknown): Promise<ArchiveItem> {
  const { project, workspace, name } = info;
  const copy = info.copies?.[id];
  const entry = log?.entries.findLast(e => e.workspace === workspace);
  const snapshot = entry?.after ?? copy?.snapshot ?? hash(id);
  const base = {
    project, workspace, name, artifactId: id, snapshot,
    edited: Date.parse(entry?.at ?? "") || 0,
  };
  const key = (log && historyKey(log, workspace)) ?? copy?.key;
  let details;
  let reason: string | undefined;
  let blocked: string | undefined;
  let bytes: number | undefined;
  try {
    const dir = await directory(project, id, false);
    const objects = await safe(join(dir, "objects"), true);
    if (entry || copy) {
      try {
        const index = indexSchema.parse(JSON.parse(await blob(objects, snapshot)));
        details = await snapshotDetails(objects, index, id);
        if (entry && details) {
          for (const [file, value] of Object.entries(index)) {
            const ref = value ?? log?.latest?.[workspace]?.[file];
            const issue = ref ? await problem(join(objects, ref)) : missing;
            if (issue) {
              reason = issue.replace(/\.$/, "") + " (" + file + ").";
              break;
            }
          }
          if (!reason) return { ...base, ...details };
        } else if (entry) reason = "The saved manifest is invalid.";
      } catch (issue) {
        if (entry || issue instanceof NewerArtifacts) error = issue;
        if (entry) reason = failure(issue);
      }
    }
    const stored = await inventory(dir);
    bytes = stored.bytes;
    if (stored.extra) blocked = unsafe;
    if (!entry && (!copy?.exclusive || copy.exclusive !== hash(JSON.stringify(stored.files))))
      blocked = uncertain;
  } catch (issue) {
    reason ??= failure(issue);
    blocked = unsafe;
  }
  if (error instanceof NewerArtifacts) reason = blocked = error.message;
  const title = details?.title ?? (error instanceof NewerArtifacts ? error.label : undefined)
    ?? await archivedTitle(project, id).catch(() => undefined) ?? key ?? id;
  return {
    ...base,
    type: details?.type ?? "design",
    title,
    damage: { reason: reason ?? "The revision history can’t be read.", bytes, blocked },
  };
}

export async function archived(onlyProject?: string, warn?: (message: string) => void) {
  const result: ArchiveItem[] = [];
  for (const part of onlyProject ? [hash(onlyProject)] : await children([])) {
    if (!digest.safeParse(part).success) continue;
    const markers = await children([part, "archived"]);
    if (!markers.length) continue;
    const folder = await storage([part, "archived"]);
    const sources = new Map<string, Marker>();
    for (const workspace of markers) {
      if (!digest.safeParse(workspace).success) continue;
      try {
        const info = markerFile.read(await read(join(folder, workspace)));
        if (info.workspace !== workspace || hash(info.project) !== part) continue;
        sources.set(workspace, info);
      } catch (error) {
        warn?.("Skipped workspace " + (error instanceof NewerArtifacts
          ? (error.label ?? workspace.slice(0, 12)) + " · " + error.message
          : workspace.slice(0, 12) + " · Unreadable archive marker."));
      }
    }
    const first = Array.from(sources.values())[0];
    if (!first) continue;
    for (const id of await children([part])) {
      if (!z.string().uuid().safeParse(id).success) continue;
      let log: Log;
      try {
        log = (await loadLog(first.project, id)).log;
      } catch (error) {
        const known = [...sources.values()].filter(info => info.copies?.[id]);
        // A legacy marker names no individual copies. Show one protected
        // history instead of guessing which workspace's files can be removed.
        if (!known.length) known.push({ ...first, name: "Workspace unknown", copies: undefined });
        for (const info of known) {
          const card = await archiveCard(info, id, undefined, error);
          result.push(card);
          if (error instanceof NewerArtifacts)
            warn?.("Skipped artifact " + card.title + " · " + error.message);
        }
        continue;
      }
      // Cards and search hits match by artifact ID, so list one copy of each.
      const entry = log.entries.findLast(e => sources.has(e.workspace));
      if (entry) result.push(await archiveCard(sources.get(entry.workspace)!, id, log));
    }
  }
  return result;
}
export async function archivedSnapshot(project: string, item: ArchiveItem) {
  if (project !== item.project || item.damage) throw new ChangedDesign();
  const folder = await storage([hash(project), "archived"]);
  const info = markerFile.read(await read(join(folder, digest.parse(item.workspace))));
  if (info.workspace !== item.workspace || info.project !== project) throw new ChangedDesign();
  const { dir, log } = await loadLog(project, item.artifactId);
  const entry = log.entries.findLast((e) => e.workspace === item.workspace);
  if (!entry || entry.after !== item.snapshot) throw new ChangedDesign();
  const objects = await safe(join(dir, "objects"), true);
  const index = indexSchema.parse(JSON.parse(await blob(objects, entry.after)));
  const snapshot = {
    names: Object.keys(index),
    key: log.designKeys?.[item.workspace],
    posterRoot: log.posterRoots?.[item.workspace] ?? item.workspace,
    async file(name: string) {
      if (!Object.hasOwn(index, name)) throw new ChangedDesign();
      const key = index[name] ?? log.latest?.[item.workspace]?.[name];
      return key ? blob(objects, key, name) : null;
    },
  };
  // Observe the normal file reader, including errors from format-specific
  // decoding. Never run a second, storage-format-dependent integrity check.
  return {
    ...snapshot,
    async file(name: string) {
      try {
        return await snapshot.file(name);
      } catch (error) {
        const key = Object.hasOwn(index, name) && (index[name] ?? log.latest?.[item.workspace]?.[name]);
        if (key) await rememberFailure(join(objects, key));
        throw error;
      }
    },
  };
}

export async function recover(project: string, item: ArchiveItem) {
  const snapshot = await archivedSnapshot(project, item);
  const files: Files = {};
  for (const name of snapshot.names) files[name] = await snapshot.file(name);
  return files;
}

export async function removeFile(path: string) {
  await unlink(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
}

export async function purgePosters(workspace: string, names: string[]) {
  if (!names.length) return;
  const dir = await posterDirectory(workspace, false).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (dir)
    for (const name of names) {
      await removeFile(join(dir, digest.parse(name) + ".json"));
      await removeFile(join(dir, digest.parse(name) + ".static.json"));
    }
}

// Neither the damage flag nor any label supplied by the client authorizes
// deletion. Re-resolve the exact workspace and snapshot at both steps.
export async function inspectRemoval(item: ArchiveItem) {
  const { project, artifactId: id, workspace } = item;
  const folder = await storage([hash(project), "archived"]);
  const raw = await read(join(folder, digest.parse(workspace)));
  const info = markerFile.read(raw);
  if (info.project !== project || info.workspace !== workspace) throw new ChangedDesign();
  const dir = await directory(project, id, false);
  const stored = await inventory(dir);
  if (stored.extra) throw new ChangedDesign();
  const identity = hash(raw + stored.identity);
  let log: Log;
  try {
    log = (await loadLog(project, id)).log;
  } catch (error) {
    if (error instanceof NewerArtifacts || !item.damage) throw error;
    // A parser failure can be handled with the independent ownership record.
    // An I/O failure cannot prove this isn't a newer log.
    await load(join(dir, "log.json"));
    const copy = info.copies?.[id];
    if (!copy || copy.snapshot !== item.snapshot || copy.exclusive !== hash(JSON.stringify(stored.files)))
      throw new ChangedDesign();
    for (const name of await readdir(folder)) {
      if (name === workspace || !digest.safeParse(name).success) continue;
      const other = markerFile.read(await read(join(folder, name)));
      if (!other.copies || other.copies[id]) throw new ChangedDesign();
    }
    const card = await archiveCard(info, id, undefined, error);
    if (card.damage?.blocked) throw new ChangedDesign();
    return { identity, orphan: true, files: stored.files };
  }
  const entry = log.entries.findLast(e => e.workspace === workspace);
  if (!entry || entry.after !== item.snapshot) throw new ChangedDesign();
  const card = await archiveCard(info, id, log);
  if (card.damage?.blocked || !!card.damage !== !!item.damage) throw new ChangedDesign();
  if (card.damage) {
    const owned = await referenced(await safe(join(dir, "objects"), true), log, true);
    if (stored.files.some(name => !owned.has(name))) throw new ChangedDesign();
  }
  // A failed save or a lost older index leaves unreferenced objects beside a
  // healthy copy. The purge sweeps them once the surviving history is readable.
  else await recover(project, card);
  return { identity, orphan: false, files: stored.files };
}

// One log can contain several workspaces. Publish the surviving references before
// collecting unreferenced blobs. A failed working-file check restores the old log.
export async function purgeHistory(
  project: string,
  id: string,
  workspace: string,
  removeWorking?: () => Promise<void>,
  removal?: { item: ArchiveItem; identity: string; hasLiveCopy: (id: string) => Promise<boolean> },
) {
  const dir = z.string().uuid().safeParse(id).success
    ? await directory(project, id, false).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      })
    : undefined;
  if (!dir) {
    if (removal) throw new ChangedDesign();
    return removeWorking?.();
  }
  await serialize(dir, "log", async () => {
    const path = join(await safe(dir, true), "log.json");
    if (removal) {
      const check = await inspectRemoval(removal.item);
      if (check.identity !== removal.identity) throw new ChangedDesign();
      if (check.orphan) {
        if (await removal.hasLiveCopy(id)) throw new ChangedDesign();
        const objects = await safe(join(dir, "objects"), true);
        for (const name of check.files) await unlink(await safe(join(objects, name)));
        await rmdir(objects);
        await removeFile(path);
        await rmdir(dir);
        return;
      }
    }
    const raw = await read(path);
    const log = logFile.read(raw);
    const last = log.entries.findLast((e) => e.workspace === workspace);
    if (removal && last?.after !== removal.item.snapshot) throw new ChangedDesign();
    if (!last) return removeWorking?.();
    const objects = await safe(join(dir, "objects"), true);
    const poster = log.posterRoots?.[workspace] ?? workspace;
    const names = log.posterFiles?.[poster] ?? [];
    log.entries = log.entries.filter((e) => e.workspace !== workspace);
    delete log.latest?.[workspace];
    delete log.designKeys?.[workspace];
    delete log.posterRoots?.[workspace];
    delete log.posterFiles?.[poster];
    // Never publish a shortened log unless the remaining history can
    // still tell collection which objects must survive.
    if (removal && log.entries.length) await referenced(objects, log);
    if (!log.entries.length) {
      if ((await readdir(dir)).some((n) => n !== "log.json" && n !== "objects"))
        throw new ChangedDesign();
      for (const name of await readdir(objects)) await safe(join(objects, digest.parse(name)));
    }
    const next = logFile.write(log);
    await atomic(dir, "log.json", next, raw);
    try {
      await removeWorking?.();
    } catch (error) {
      await atomic(dir, "log.json", raw, next);
      throw error;
    }
    await purgePosters(poster, names);
    await collect(objects, log);
    if (!log.entries.length) {
      await rmdir(await safe(objects, true));
      await unlink(await safe(path));
      await rmdir(await safe(dir, true));
    }
  });
}

export async function searchMetadata(project: string, id: string, workspace: string) {
  if (!z.string().uuid().safeParse(id).success) return;
  const { log } = await loadLog(project, id);
  const entries = log.entries.filter((e) => e.workspace === workspace);
  if (!entries.length) return;
  return {
    brief: log.brief,
    chatTitle: log.chatTitle,
    agent: log.documentAgent,
    summaries: entries.flatMap((e) => (e.summary ? [e.summary] : [])),
  };
}

export async function previewHistory(project: string, id: string, workspace: string) {
  if (!z.string().uuid().safeParse(id).success) return;
  const history = await loadLog(project, id).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!history) return;
  const { dir, log } = history;
  const entries = log.entries.filter((e) => e.workspace === workspace);
  if (!entries.length) return;
  return {
    entries,
    agent: log.documentAgent,
    chat: log.chatTitle,
    key: log.designKeys?.[workspace],
    posterRoot: log.posterRoots?.[workspace] ?? workspace,
    files: async (snapshot: string) => restore(await safe(join(dir, "objects"), true), snapshot),
  };
}
