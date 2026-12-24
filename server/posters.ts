import { watch, type FSWatcher, watchFile, unwatchFile } from "node:fs";
import { join } from "node:path";
import { realpath } from "node:fs/promises";
import { usesData } from "../shared/board-data";
import { snapshot, type Snapshot } from "../shared/poster";
import { validateBoard } from "./board";
import { atomic, folder, read, sourceRevision, serialize, ChangedDesign } from "./files";
import { dataRevision, readState, stateName } from "./board-data";
import { posterDirectory } from "./revisions";
import { designFile } from "./storage-format";

function validate(value: unknown) {
  const data = snapshot.parse(value);
  validateBoard(data.html);
  return data;
}

// One bounded cache file per board. Preserve recent source versions
// across Run, Undo and Redo, including hand-edit projections.
async function location(root: string, key: string, board: string, create: boolean) {
  const dir = await posterDirectory(sourceRevision(await realpath(root)), create);
  return { dir, name: sourceRevision(JSON.stringify([key, board])) + ".json" };
}
async function boardSource(root: string, key: string, id: string, allowStatic = false) {
  const path = await folder(root, key);
  const design = designFile.read(await read(join(path, "design.json")));
  const board = design.boards.find((b) => b.id === id);
  if (allowStatic && board === design.boards[0] && board.mode !== "interactive")
    return { path, file: board.file, still: board };
  if (board?.mode !== "interactive") throw new ChangedDesign();
  return { path, file: board.file };
}

export async function loadPoster(root: string, key: string, board: string, expected?: string) {
  // A source-change notification may beat the studio's next design read.
  // A stale request must never signal that the old HTML needs to run.
  const { path, file, still } = await boardSource(root, key, board, expected === undefined);
  if (still) {
    // Static covers need no capture or cache. Apply the same inert snapshot limits.
    try {
      const html = await read(join(path, file));
      return validate({ html, width: still.width, height: still.height });
    } catch {
      return null;
    }
  }
  const html = await read(join(path, file));
  if (expected && sourceRevision(html) !== expected) throw new ChangedDesign();
  return cachedPoster(sourceRevision(await realpath(root)), key, board, html, () => readState(path));
}

// With `state`, a still taken with other saved data doesn't count as current.
export async function cachedPoster(
  workspace: string,
  key: string,
  board: string,
  html: string,
  state?: () => Promise<string | null>,
) {
  try {
    const dir = await posterDirectory(workspace, false);
    const name = sourceRevision(JSON.stringify([key, board])) + ".json";
    const { edits = [], ...latest } = JSON.parse(await read(join(dir, name)));
    const hash = sourceRevision(html);
    const match = [latest, ...edits].find((entry) => entry.revision === hash);
    if (!match) return null;
    const { revision: _revision, state: taken, ...data } = match;
    if (state && usesData(html) && taken !== dataRevision(await state())) return null;
    return validate(data);
  } catch {
    // Old unversioned caches, removed boards and invalid captures have no still.
    return null;
  }
}
// Watch the containing directory so atomic replacement does not leave the
// subscription on a detached inode. Only a hint crosses the wire. Every
// read still validates the source and cached HTML against the current files.
const captures = new Map<string, Set<() => void>>();
export async function watchPoster(root: string, key: string, id: string, changed: () => void) {
  const { path, file } = await boardSource(root, key, id, true);
  const identity = JSON.stringify([path, id]);
  const callbacks = captures.get(identity) ?? new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dataTimer: ReturnType<typeof setTimeout> | undefined;
  let watcher: FSWatcher | undefined;
  let closed = false;
  let fallback = false;
  const paths = [join(path, "design.json"), join(path, file)];
  function schedule() {
    if (closed) return;
    clearTimeout(timer);
    timer = setTimeout(changed, 100);
  }
  // A running board saves its new still right after its data. Give it time, so the old
  // still is replaced instead of disappearing first.
  function dataChanged() {
    if (closed) return;
    clearTimeout(dataTimer);
    dataTimer = setTimeout(changed, 1000);
  }
  function unavailable() {
    if (closed || fallback) return;
    fallback = true;
    watcher?.close();
    // Some sandboxes deny directory event streams. Only in that case
    // check timestamps locally. Do not read or transfer unchanged posters.
    for (const name of paths) watchFile(name, { persistent: false, interval: 1000 }, schedule);
    watchFile(join(path, stateName), { persistent: false, interval: 1000 }, dataChanged);
    schedule();
  }
  try {
    watcher = watch(path, { persistent: false }, (_, name) => {
      if (!name || name === "design.json" || name === file) schedule();
      if (!name || name === stateName) dataChanged();
    });
    watcher.on("error", unavailable);
  } catch {
    unavailable();
  }
  callbacks.add(changed);
  captures.set(identity, callbacks);
  return () => {
    closed = true;
    watcher?.close();
    if (fallback) {
      for (const name of paths) unwatchFile(name, schedule);
      unwatchFile(join(path, stateName), dataChanged);
    }
    clearTimeout(timer);
    clearTimeout(dataTimer);
    callbacks.delete(changed);
    if (!callbacks.size) captures.delete(identity);
  };
}

export async function storePoster(
  root: string,
  key: string,
  id: string,
  revision: string,
  data: Snapshot,
  state?: string,
) {
  return serialize(root, key, async () => {
    const { path, file } = await boardSource(root, key, id);
    if (sourceRevision(await read(join(path, file))) !== revision) throw new ChangedDesign();
    // Another window saved data since this capture. Keep the still that shows it.
    if (state && state !== dataRevision(await readState(path))) return false;
    await keepPoster(root, key, id, revision, data, state);
    return true;
  });
}

// For a caller that already holds the design's lock. A hand edit stores its still just before
// the page, so nobody sees the new page without one. Older revisions keep theirs in `edits`.
export async function keepPoster(
  root: string,
  key: string,
  id: string,
  revision: string,
  data: Snapshot,
  state?: string,
  handEdit = false,
) {
  const checked = validate(data);
  const { path } = await boardSource(root, key, id);
  const { dir, name } = await location(root, key, id, true);
  const current = { ...checked, revision, state };
  let value = JSON.stringify(current);
  try {
    const { edits = [], ...latest } = JSON.parse(await read(join(dir, name)));
    const previous = [];
    const seen = new Set([revision]);
    for (const entry of [latest, ...edits]) {
      if (seen.has(entry.revision)) continue;
      if (previous.length >= (handEdit ? 16 : 4)) break;
      seen.add(entry.revision);
      previous.push(entry);
      const candidate = JSON.stringify({ ...current, edits: previous });
      if (Buffer.byteLength(candidate) > 1_500_000) break;
      value = candidate;
    }
  } catch {
    // Missing or corrupt caches never prevent a fresh capture.
  }
  await atomic(dir, name, value);
  const identity = JSON.stringify([path, id]);
  captures.get(identity)?.forEach((changed) => changed());
}

// Static revisions are already inert markup. Keep their two most recent hashes
// separate from interactive captures, which only the active renderer can write.
export async function staticRevisionPoster(
  workspace: string,
  key: string,
  board: string,
  value: Snapshot,
) {
  const checked = validate(value);
  const revision = sourceRevision(value.html);
  const name = sourceRevision(JSON.stringify([key, board])) + ".static.json";
  try {
    const dir = await posterDirectory(workspace, true);
    return await serialize(dir, name, async () => {
      const old = await read(join(dir, name))
        .then((raw) => JSON.parse(raw))
        .catch(() => []);
      const entries = Array.isArray(old) ? old : [];
      const hit = entries.find(
        (item) => item?.revision === revision && item?.html === checked.html,
      );
      if (hit) return checked;
      const previous = entries.find((item) => item?.revision !== revision);
      const next = [{ ...checked, revision }];
      if (previous) next.push(previous);
      const json = JSON.stringify(next);
      if (Buffer.byteLength(json) <= 1_500_000) await atomic(dir, name, json);
      return checked;
    });
  } catch {
    return checked;
  }
}
