import { execFile } from "node:child_process";
import { readdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { boardData, clearData, dataLimit, keyLimit, type DataReply, type DataRequest } from "../shared/board-data";
import { runs } from "../shared/design";
import type { ArchiveItem } from "../shared/library";
import type { Live, Source } from "./library";
import { atomic, ChangedDesign, folder, read, serialize, sourceRevision } from "./files";
import { archivedSnapshot, commit, previewHistory, removeFile, stateDirectory, type Files } from "./revisions";
import { designFile, NewerArtifacts, storedFile } from "./storage-format";

// What a design's interactive boards and Apps saved. It travels with the design but stays out of its
// revisions, so ticking a box never pushes a real change out of history.
export const stateName = "state.json";
const stateFile = storedFile(z.object({ data: z.record(z.string(), z.unknown()) }));

// Only these messages may reach the page.
class BoardDataError extends Error {}

const orNull = (error: NodeJS.ErrnoException) => {
  if (error.code !== "ENOENT") throw error;
  return null;
};
export const readState = (dir: string) => read(join(dir, stateName)).catch(orNull);
export const dataRevision = (raw: string | null) => sourceRevision(raw ?? "");

function entries(raw: string | null) {
  if (raw === null) return new Map<string, unknown>();
  try {
    return new Map(Object.entries(stateFile.read(raw).data));
  } catch (error) {
    if (error instanceof NewerArtifacts) throw error;
    throw new BoardDataError("The saved data in state.json can’t be read. Fix or remove that file.");
  }
}
// One line per key keeps Git diffs readable.
function format(data: Map<string, unknown>) {
  const lines = [...data].map(([key, value]) => "\n" + JSON.stringify(key) + ":" + JSON.stringify(value));
  return '{"version":1,"data":{' + lines.join() + "\n}}\n";
}

function apply(raw: string | null, request: DataRequest): { value: string; next?: string } {
  const data = entries(raw);
  if (request.op === "list") return { value: JSON.stringify([...data.keys()]) };
  if (request.op === "get") return { value: JSON.stringify(data.get(request.key) ?? null) };
  if (request.op === "delete") return { value: "null", next: data.delete(request.key) ? format(data) : undefined };
  let value: unknown;
  try {
    value = JSON.parse(request.value);
  } catch {
    throw new BoardDataError("Save a JSON value.");
  }
  data.set(request.key, value);
  const next = format(data);
  if (data.size > keyLimit || Buffer.byteLength(next) > dataLimit)
    throw new BoardDataError(
      `This design can save up to ${keyLimit} keys and ${dataLimit / 1024} KB. Delete some saved data, then try again.`,
    );
  return { value: "null", next };
}

function requireBoard(manifest: string, id: string) {
  const design = designFile.read(manifest);
  if (!runs(design.boards.find((b) => b.id === id)?.mode))
    throw new BoardDataError("This board can’t use saved data.");
  return design;
}

export function boardState(root: string, project: string, key: string, board: string, request: DataRequest) {
  return serialize(root, key, async () => {
    const dir = await folder(root, key);
    const design = requireBoard(await read(join(dir, "design.json")), board);
    const { raw, keep } = await openState(dir, project, root, design.artifactId);
    const { value, next } = apply(raw, request);
    if (next !== undefined && next !== raw) await atomic(dir, stateName, next, raw);
    // Archiving gives no chance to read the folder first, so keep the copy current here. Reads
    // refresh it too, which picks up an agent's own edit or an earlier failure.
    await keep(next ?? raw).catch(() => {});
    if (next !== undefined && next !== raw && design.artifactId)
      await recordDesign(dir, project, root, design.artifactId).catch(() => {});
    return { value, before: dataRevision(raw), after: dataRevision(next ?? raw) };
  });
}
// An archived card needs a snapshot of the design, which a fresh checkout doesn't have yet.
async function recordDesign(dir: string, project: string, root: string, id: string) {
  if (await previewHistory(project, id, sourceRevision(root))) return;
  const manifest = await read(join(dir, "design.json"));
  const files: Files = { "design.json": manifest };
  for (const { file } of designFile.read(manifest).boards) files[file] = await read(join(dir, file));
  await commit(dir, project, root, id, "create", files, files, undefined, { observed: true });
}
export const liveState = ({ root, project, key, artifactId }: Live) =>
  serialize(root, key, async () => (await openState(await folder(root, key), project, root, artifactId)).raw);

// The latest data of one workspace's copy, for after that workspace is gone. The name also says
// which folder it came from, because Paseo can recreate a removed worktree at the same path.
// An empty copy records that the data was removed, so an older copy can't bring it back.
const copyName = (id: string, workspace: string) => sourceRevision(JSON.stringify([id, workspace])) + "-";
async function ownName(root: string, id: string) {
  const { ino, birthtimeNs } = await stat(root, { bigint: true });
  return copyName(id, sourceRevision(root)) + sourceRevision(`${ino}-${birthtimeNs}`) + ".json";
}
// Newest first.
async function storedCopies(project: string, id: string, workspace: string) {
  const dir = await stateDirectory(project, false).catch(orNull);
  if (!dir) return [];
  const copies = [];
  for (const name of await readdir(dir))
    if (name.startsWith(copyName(id, workspace)))
      copies.push({ dir, name, time: (await stat(join(dir, name))).mtimeMs });
  return copies.sort((a, b) => b.time - a.time);
}

const git = async (dir: string, ...args: string[]) =>
  (await promisify(execFile)("git", args, { cwd: dir, timeout: 5000, maxBuffer: 4_000_000 })).stdout;

// Whether Git has these exact bytes, from before the given time.
async function committedBefore(dir: string, raw: string, time: number) {
  try {
    if ((await git(dir, "cat-file", "blob", "HEAD:./" + stateName)) !== raw) return false;
    const seconds = await git(dir, "log", "-1", "--no-show-signature", "--format=%at", "--", stateName);
    return seconds !== "" && Number(seconds) * 1000 <= time;
  } catch {
    return false;
  }
}

// Whether a missing state.json is in Git, so recreating the folder would bring it back. Removing
// the file changes the folder's time, so an unchanged folder doesn't need Git again.
// shortcut: misses a HEAD that moves without touching the folder, compare HEAD too if that matters
const notInGit = new Map<string, bigint>();
async function removedFromGit(dir: string) {
  const { mtimeNs } = await stat(dir, { bigint: true });
  if (notInGit.get(dir) === mtimeNs) return false;
  try {
    await git(dir, "cat-file", "-e", "HEAD:./" + stateName);
    return true;
  } catch {
    notInGit.set(dir, mtimeNs);
    return false;
  }
}

// A recreated folder first takes over the data stored for the removed one, or its removal.
async function openState(dir: string, project: string, root: string, id: string | undefined) {
  const raw = await readState(dir);
  if (!id) return { raw, keep: async () => {} };
  const own = await ownName(root, id);
  const copies = await storedCopies(project, id, sourceRevision(root)).catch(() => null);
  // Without the store there's no telling what an earlier folder left, so record nothing yet.
  if (!copies) return { raw, keep: async () => {} };
  const keep = (next: string | null) => keepState(project, root, id, next, own);
  const [last] = copies;
  if (!last)
    return {
      raw,
      keep: async (next: string | null) => {
        if (next !== null || (await removedFromGit(dir))) await keep(next);
      },
    };
  if (copies.some(({ name }) => name === own)) return { raw, keep };
  const stored = (await read(join(last.dir, last.name))) || null;
  if (stored !== raw) {
    // Only Git's older bytes may be replaced or removed. Any other file may exist nowhere else, so keep both.
    if (raw !== null && !(await committedBefore(dir, raw, last.time))) return { raw, keep };
    if (stored !== null) await atomic(dir, stateName, stored, raw);
    else {
      if ((await readState(dir)) !== raw) throw new ChangedDesign();
      await removeFile(join(dir, stateName));
    }
    // Here rather than after the request, which can still be refused.
    await recordDesign(dir, project, root, id).catch(() => {});
  }
  await rename(join(last.dir, last.name), join(last.dir, own));
  return { raw: stored, keep };
}

export async function keepState(project: string, root: string, id: string, raw: string | null, own?: string) {
  // With its own name given, openState() has already decided that a missing file is worth recording.
  if (raw === null && !own && !(await storedCopies(project, id, sourceRevision(root))).length) return;
  const name = own ?? (await ownName(root, id));
  const dir = await stateDirectory(project, true);
  const stored = await read(join(dir, name)).catch(orNull);
  if (stored === (raw ?? "")) return;
  if (stored && isNewer(stored)) throw new NewerArtifacts();
  await atomic(dir, name, raw ?? "");
}
function isNewer(raw: string) {
  try {
    stateFile.decode(raw);
  } catch (error) {
    return error instanceof NewerArtifacts;
  }
  return false;
}
export async function keptState({ project, artifactId, workspace }: ArchiveItem) {
  const [last] = await storedCopies(project, artifactId, workspace);
  return last ? (await read(join(last.dir, last.name))) || null : null;
}

export async function forgetState(source: Source) {
  const [project, id, workspace] =
    "archive" in source
      ? [source.archive.project, source.archive.artifactId, source.archive.workspace]
      : [source.project, source.artifactId, sourceRevision(source.root)];
  for (const { dir, name } of await storedCopies(project, id, workspace)) await removeFile(join(dir, name));
}

// Also removes data that can't be read, but never what a newer Artifacts saved.
export function clearState(root: string, project: string, key: string) {
  return serialize(root, key, async () => {
    const dir = await folder(root, key);
    const { artifactId } = designFile.read(await read(join(dir, "design.json")));
    const { raw, keep } = await openState(dir, project, root, artifactId);
    if (raw === null) return;
    try {
      stateFile.read(raw);
    } catch (error) {
      if (error instanceof NewerArtifacts) throw error;
    }
    await removeFile(join(dir, stateName));
    await keep(null);
  });
}

// For the agent when an App crashed. A key made from data can hold what someone typed, so this names
// only keys that the App's code contains.
export async function savedKeys(root: string, key: string, source: string) {
  const raw = await folder(root, key).then(readState);
  const keys = source.includes("useBoardData") ? [...entries(raw).keys()] : [];
  const named = keys.filter((name) => ["\"", "'", "`"].some((quote) => source.includes(quote + name + quote)));
  return { named, others: keys.length - named.length };
}

async function archivedState(item: ArchiveItem, board: string, request: DataRequest) {
  const manifest = await (await archivedSnapshot(item.project, item)).file("design.json");
  requireBoard(manifest!, board);
  if (request.op === "set" || request.op === "delete")
    throw new BoardDataError("This copy is read-only. Choose Continue in… to save changes.");
  const raw = await keptState(item);
  const revision = dataRevision(raw);
  return { value: apply(raw, request).value, before: revision, after: revision };
}

async function live(paseo: PluginHandlerContext["paseo"], id: string) {
  const workspace = paseo.workspaces.ref(id);
  if (!(await workspace.refresh()) || !workspace.directory || workspace.current()?.archivingAt)
    throw Error("Workspace unavailable.");
  return { root: workspace.directory, project: workspace.projectId ?? workspace.directory };
}

export function registerBoardData(server: PluginServerContext) {
  server.handle(clearData, async ({ workspaceId, key }, { paseo }) => {
    const { root, project } = await live(paseo, workspaceId);
    try {
      await clearState(root, project, key);
      return {};
    } catch (error) {
      if (error instanceof NewerArtifacts) return { error: error.message };
      throw error;
    }
  });
  server.handle(boardData, async ({ source, board, request }, { paseo }): Promise<DataReply> => {
    try {
      if ("archive" in source) return await archivedState(source.archive, board, request);
      const { root, project } = await live(paseo, source.workspaceId);
      return await boardState(root, project, source.key, board, request);
    } catch (error) {
      if (error instanceof BoardDataError || error instanceof NewerArtifacts) return { error: error.message };
      throw error;
    }
  });
}
