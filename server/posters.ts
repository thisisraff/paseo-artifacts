import { runs } from "../shared/design";
import { watch, type FSWatcher, watchFile, unwatchFile } from "node:fs";
import { join } from "node:path";
import { lstat, realpath, utimes } from "node:fs/promises";
import { parse, serialize as toHtml, type DefaultTreeAdapterTypes } from "parse5";
import { usesData } from "../shared/board-data";
import { imageRef } from "../shared/images";
import { snapshot, type Poster, type Snapshot } from "../shared/poster";
import { checkApp } from "./app";
import { validateBoard } from "./board";
import { atomic, folder, read, sourceRevision, serialize, ChangedDesign } from "./files";
import { dataRevision, readState, stateName } from "./board-data";
import { posterDirectory } from "./revisions";
import { designFile } from "./storage-format";

function validate(value: unknown) {
  const data = snapshot.parse(value);
  // Only an agent's own HTML needs a data-art-id. An empty one, which no page can have, stands in.
  validateBoard(data.html, new Set([""]));
  return data;
}

// An App may draw what a board can't have, such as a form, an outside link or an ID used twice.
// None of it does anything in a still, so leave it out instead of refusing the picture.
function inert(html: string) {
  const document = parse(html);
  const ids = new Set<string>();
  function visit(node: DefaultTreeAdapterTypes.Node) {
    if ("tagName" in node) {
      if (node.tagName === "form") node.tagName = node.nodeName = "div";
      node.attrs = node.attrs.filter(({ name, value }) => {
        if (name === "data-art-id") return value.trim() && value.length <= 120 && !ids.has(value) && ids.add(value);
        if (name === "href") return value.startsWith("#");
        if (name === "src")
          return value.startsWith("data:image/") || (node.tagName === "img" && imageRef.safeParse(value).success);
        return !/^(on.*|srcdoc|srcset|action|formaction|ping|poster|background|target|data-art-to)$/i.test(name);
      });
    }
    if (!("childNodes" in node)) return;
    node.childNodes = node.childNodes.filter((child) => !/^(animate.*|set)$/i.test(child.nodeName));
    node.childNodes.forEach(visit);
  }
  visit(document);
  return toHtml(document);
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
  if (allowStatic && board === design.boards[0] && !runs(board.mode))
    return { path, file: board.file, still: board };
  if (!board || !runs(board.mode)) throw new ChangedDesign();
  return { path, file: board.file, app: board.mode === "component" };
}

export async function loadPoster(root: string, key: string, board: string, expected?: string): Promise<Poster | null> {
  // A source-change notification may beat the studio's next design read.
  // A stale request must never signal that the old HTML needs to run.
  const { path, file, still, app } = await boardSource(root, key, board, expected === undefined);
  if (still) {
    // Static covers need no capture or cache. Apply the same inert snapshot limits.
    try {
      const html = await read(join(path, file));
      return validate({ html, width: still.width, height: still.height });
    } catch {
      return null;
    }
  }
  const source = await read(join(path, file));
  if (expected && sourceRevision(source) !== expected) throw new ChangedDesign();
  const workspace = sourceRevision(await realpath(root));
  return app
    ? appPoster(workspace, key, board, source, () => readState(path))
    : cachedPoster(workspace, key, board, source, () => readState(path));
}
// One file holds the latest still, then the ones before it. An App's can also name the
// version that crashed on its last run.
type Still = Snapshot & { revision: string; state?: string };
async function stills(dir: string, name: string) {
  const { edits = [], crashed, ...latest } = JSON.parse(await read(join(dir, name)));
  // An App that crashed before its first still leaves a file with only that.
  return { crashed, entries: [latest, ...edits].filter((entry) => entry.html) as Still[] };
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
    const hash = sourceRevision(html);
    const match = (await stills(dir, name)).entries.find((entry) => entry.revision === hash);
    if (!match) return null;
    const { revision: _revision, state: taken, ...data } = match;
    if (state && usesData(html) && taken !== dataRevision(await state())) return null;
    return validate(data);
  } catch {
    // Old unversioned caches, removed boards and invalid captures have no still.
    return null;
  }
}
// An App keeps its last good still while a newer version is broken or hasn't run yet.
export async function appPoster(
  workspace: string,
  key: string,
  board: string,
  source: string,
  state?: () => Promise<string | null>,
): Promise<Poster | null> {
  try {
    const hash = sourceRevision(source);
    const dir = await posterDirectory(workspace, false);
    const { crashed, entries } = await stills(dir, sourceRevision(JSON.stringify([key, board])) + ".json");
    const { revision: _revision, state: taken, ...data } = entries.find((entry) => entry.revision === hash) ?? entries[0];
    if (crashed === hash || (await checkApp(source)).problem) return { ...validate(data), needsFix: true };
    // Only an App that uses useBoardData names the saved data its still shows.
    if (state && taken && taken !== dataRevision(await state())) return null;
    return validate(data);
  } catch {
    return null;
  }
}
// What the Library shows. An App that has never worked has no still, but says so.
export async function readStill(root: string, key: string, id: string): Promise<Poster | null> {
  const still = await loadPoster(root, key, id);
  const { path, file, app } = await boardSource(root, key, id, true);
  if (still || !app) return still;
  return neverWorked(sourceRevision(await realpath(root)), key, id, await read(join(path, file)));
}
// The phone can't run a page, so it also gets an older still, dated by `staleSavedAt`.
// Desktop never sees one without that date.
export async function readerPoster(
  root: string,
  key: string,
  id: string,
  hash: string,
): Promise<{ capture: Poster | null; staleSavedAt?: number }> {
  const capture = await loadPoster(root, key, id, hash);
  try {
    const { dir, name } = await location(root, key, id, false);
    const path = join(dir, name);
    const before = await lstat(path);
    const { entries } = await stills(dir, name);
    if (capture && entries.some((entry) => entry.revision === hash && entry.html === capture.html)) return { capture };
    const { revision, state: _state, ...latest } = entries[0];
    // The file's time is when its newest still was saved. Don't misdate one that is being replaced.
    const after = await lstat(path);
    if (!/^[a-f0-9]{64}$/.test(revision) || before.ino !== after.ino || before.mtimeMs !== after.mtimeMs)
      return { capture: null };
    return {
      capture: { ...validate(latest), ...(capture?.needsFix && { needsFix: true }) },
      staleSavedAt: Math.floor(after.mtimeMs),
    };
  } catch {
    return { capture: null };
  }
}
// For an App without a still: says so if its current version crashed or doesn't compile.
export async function neverWorked(workspace: string, key: string, board: string, source: string): Promise<Poster | null> {
  const name = sourceRevision(JSON.stringify([key, board])) + ".json";
  const crashed = await posterDirectory(workspace, false)
    .then((dir) => stills(dir, name))
    .then((saved) => saved.crashed, () => undefined);
  return crashed === sourceRevision(source) || (await checkApp(source)).problem
    ? { html: "", width: 1, height: 1, needsFix: true }
    : null;
}
// The studio saw this version crash. Its next good run stores a still, which drops the mark.
export async function crashPoster(root: string, key: string, id: string, revision: string) {
  return serialize(root, key, async () => {
    const { path, file, app } = await boardSource(root, key, id);
    if (!app || sourceRevision(await read(join(path, file))) !== revision) throw new ChangedDesign();
    const { dir, name } = await location(root, key, id, true);
    const saved = await read(join(dir, name)).then((raw) => JSON.parse(raw)).catch(() => ({}));
    const old = await lstat(join(dir, name)).catch(() => undefined);
    await atomic(dir, name, JSON.stringify({ ...saved, crashed: revision }));
    // The file's time dates its newest still, which this report doesn't change.
    if (old) await utimes(join(dir, name), old.atime, old.mtime);
    captures.get(JSON.stringify([path, id]))?.forEach((changed) => changed());
    return true;
  });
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
    const { path, file, app } = await boardSource(root, key, id);
    const still = app ? { ...data, html: inert(data.html) } : data;
    if (sourceRevision(await read(join(path, file))) !== revision) throw new ChangedDesign();
    // Another window saved data since this capture. Keep the still that shows it.
    if (state && state !== dataRevision(await readState(path))) return false;
    await keepPoster(root, key, id, revision, still, state);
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
    const previous = [];
    const seen = new Set([revision]);
    for (const entry of (await stills(dir, name)).entries) {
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
