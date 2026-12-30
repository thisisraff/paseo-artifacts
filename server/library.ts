import { runs } from "../shared/design";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { rmdir, unlink } from "node:fs/promises";
import { designFile } from "./storage-format";
import type { Format, ArchiveItem } from "../shared/library";
import { requireApp } from "./app";
import { validateBoard } from "./board";
import { documentContent } from "./documents";
import { ChangedDesign, atomic, folder, read, serialize } from "./files";
import { gallery } from "./gallery";
import { appPoster, cachedPoster, neverWorked } from "./posters";
import { readerLayout } from "./read-board";
import { keepState, keptState, liveState, stateName } from "./board-data";
import { copyDocument, documentSnapshot } from "./restore-document";
import { archivedSnapshot, commit, recover, type Files } from "./revisions";
import { archivedSpreadsheetStill, copySpreadsheet, spreadsheetFiles, spreadsheetMarkdown } from "./spreadsheet";

export type Workspace = { root: string; project: string };
export type Live = Workspace & { type: Format; key: string; artifactId: string };
export type Source = Live | { archive: ArchiveItem };

export async function workingFiles(source: Live): Promise<Files> {
  const { root, key, type, project, artifactId } = source;
  const current = (await gallery(root, project)).find(
    (item) => item.type === type && item.key === key,
  );
  if (!current || current.broken || current.artifactId !== artifactId) throw new ChangedDesign();
  if (type === "document") return { [key]: (await documentContent(root, key)).markdown };
  if (type === "spreadsheet") return spreadsheetFiles(root, key, artifactId);
  const dir = await folder(root, key);
  const raw = await read(join(dir, "design.json"));
  const design = designFile.read(raw);
  if (design.artifactId && design.artifactId !== artifactId) throw new ChangedDesign();
  const files: Files = { "design.json": raw };
  for (const board of design.boards) files[board.file] = await read(join(dir, board.file));
  return files;
}

function manifest(files: Files, id: string) {
  const design = designFile.read(files["design.json"]!);
  if (design.artifactId && design.artifactId !== id) throw new ChangedDesign();
  return design;
}

// Never send interactive source to the archived viewer, even on a cache miss.
export async function readArchive(item: ArchiveItem, index: number, cover = false) {
  const snapshot = await archivedSnapshot(item.project, item);
  if (item.type === "document") {
    const [key] = snapshot.names;
    return { markdown: documentSnapshot({ [key]: await snapshot.file(key) }).markdown };
  }
  if (item.type === "spreadsheet") {
    const files: Files = {};
    for (const name of snapshot.names) files[name] = await snapshot.file(name);
    return cover ? { still: archivedSpreadsheetStill(files) } : { markdown: spreadsheetMarkdown(files) };
  }
  const design = manifest({ "design.json": await snapshot.file("design.json") }, item.artifactId);
  const board = design.boards[index];
  if (!board) throw new ChangedDesign();
  const html = await snapshot.file(board.file);
  const labels = design.boards.map((b) => b.title ?? b.id);
  let capture = null;
  // An App with an empty file is broken, not missing.
  if (typeof html === "string" && (html || board.mode === "component")) {
    if (runs(board.mode)) {
      if (snapshot.key)
        capture =
          board.mode === "component"
            ? ((await appPoster(snapshot.posterRoot, snapshot.key, board.id, html, () => keptState(item))) ??
              (await neverWorked(snapshot.posterRoot, snapshot.key, board.id, html)))
            : await cachedPoster(snapshot.posterRoot, snapshot.key, board.id, html, () => keptState(item));
    } else {
      try {
        validateBoard(html);
        capture = { html, width: board.width, height: board.height };
      } catch {
        /* Invalid static source stays out of the renderer. */
      }
    }
  }
  const reader = !cover && capture && typeof html === "string"
    ? readerLayout(html, board, design.kind === "deck", capture)
    : undefined;
  return { labels, capture, controls: design.controls, reader };
}

export function continueIn(
  source: Source,
  dest: Workspace,
  isLive: (id: string) => Promise<boolean>,
) {
  const item = "archive" in source ? source.archive : source;
  const id = item.artifactId;
  return serialize("library", id, async () => {
    const files =
      "archive" in source
        ? await recover(item.project, source.archive)
        : await workingFiles(source);
    const fork = !("archive" in source) || (await isLive(id));
    const artifactId = fork ? randomUUID() : id;
    const { project, root } = dest;
    if (item.type === "document") {
      return {
        artifactId,
        ...(await copyDocument(root, project, artifactId, files, fork ? id : undefined)),
      };
    }
    const preferred =
      "archive" in source
        ? ((await archivedSnapshot(item.project, source.archive)).key ?? "restored-" + id)
        : source.key;
    if (item.type === "spreadsheet")
      return {
        artifactId,
        ...(await copySpreadsheet(root, project, artifactId, files, preferred, fork ? id : undefined)),
      };
    const design = manifest(files, id);
    design.artifactId = artifactId;
    if (fork) design.copiedFrom = id;
    delete design.generating;
    delete design.owner;
    const copy: Files = { "design.json": designFile.write(design, 2) };
    for (const board of design.boards) {
      const html = files[board.file];
      if (!html) throw new ChangedDesign();
      if (board.mode === "component") await requireApp(html);
      else validateBoard(html, undefined, undefined, board.mode);
      copy[board.file] = html;
    }
    // Saved data comes along, but it isn't part of the snapshot.
    const state =
      "archive" in source
        ? await keptState(source.archive)
        : await liveState(source);
    for (let i = 1; i <= 1000; i++) {
      const key = i === 1 ? preferred : preferred.slice(0, 90) + "-" + i;
      const dir = await folder(root, key, true).catch((error) => {
        if (error.code === "EEXIST") return null;
        throw error;
      });
      if (!dir) continue;
      try {
        if (state !== null) await atomic(dir, stateName, state, null);
        await commit(dir, project, root, artifactId, "restore", {}, copy);
        await keepState(project, root, artifactId, state).catch(() => {});
        return { key, artifactId, renamed: key !== preferred };
      } catch (error) {
        if (state !== null) await unlink(join(dir, stateName)).catch(() => {});
        await rmdir(dir).catch(() => {});
        throw error;
      }
    }
    throw Error("No free design name.");
  });
}
