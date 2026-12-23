import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { boardData, dataLimit, keyLimit, type DataReply, type DataRequest } from "../shared/board-data";
import type { ArchiveItem } from "../shared/library";
import type { Source } from "./library";
import { atomic, folder, read, serialize, sourceRevision } from "./files";
import { archivedSnapshot, removeFile, stateDirectory } from "./revisions";
import { designFile, NewerArtifacts, storedFile } from "./storage-format";

// What a design's interactive boards saved. It travels with the design but stays out of its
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
  if (design.boards.find((b) => b.id === id)?.mode !== "interactive")
    throw new BoardDataError("This board can’t use saved data.");
  return design;
}

export function boardState(root: string, project: string, key: string, board: string, request: DataRequest) {
  return serialize(root, key, async () => {
    const dir = await folder(root, key);
    const design = requireBoard(await read(join(dir, "design.json")), board);
    const raw = await readState(dir);
    const { value, next } = apply(raw, request);
    if (next !== undefined && next !== raw) await atomic(dir, stateName, next, raw);
    // Archiving gives no chance to read the folder first, so keep the copy current here. Reads
    // refresh it too, which picks up an agent's own edit or an earlier failure.
    await keepState(project, root, design.artifactId, next ?? raw).catch(() => {});
    return { value, before: dataRevision(raw), after: dataRevision(next ?? raw) };
  });
}

// The latest data of one workspace's copy, for after that workspace is gone.
const copyName = (id: string, workspace: string) => sourceRevision(JSON.stringify([id, workspace])) + ".json";
export async function keepState(project: string, root: string, id: string | undefined, raw: string | null) {
  if (!id) return;
  const name = copyName(id, sourceRevision(root));
  // No file means no data. An old copy must not bring it back.
  if (raw === null) return forgetCopy(project, name);
  const dir = await stateDirectory(project, true);
  if ((await read(join(dir, name)).catch(() => null)) !== raw) await atomic(dir, name, raw);
}
export async function keptState({ project, artifactId, workspace }: ArchiveItem) {
  const dir = await stateDirectory(project, false).catch(orNull);
  return dir && read(join(dir, copyName(artifactId, workspace))).catch(orNull);
}

export async function forgetState(source: Source) {
  const [project, id, workspace] =
    "archive" in source
      ? [source.archive.project, source.archive.artifactId, source.archive.workspace]
      : [source.project, source.artifactId, sourceRevision(source.root)];
  await forgetCopy(project, copyName(id, workspace));
}
async function forgetCopy(project: string, name: string) {
  const dir = await stateDirectory(project, false).catch(orNull);
  if (dir) await removeFile(join(dir, name));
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

export function registerBoardData(server: PluginServerContext) {
  server.handle(boardData, async ({ source, board, request }, { paseo }): Promise<DataReply> => {
    try {
      if ("archive" in source) return await archivedState(source.archive, board, request);
      const workspace = paseo.workspaces.ref(source.workspaceId);
      if (!(await workspace.refresh()) || !workspace.directory || workspace.current()?.archivingAt)
        throw Error("Workspace unavailable.");
      const { directory: root, projectId } = workspace;
      return await boardState(root, projectId ?? root, source.key, board, request);
    } catch (error) {
      if (error instanceof BoardDataError || error instanceof NewerArtifacts) return { error: error.message };
      throw error;
    }
  });
}
