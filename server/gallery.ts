import { runs } from "../shared/design";
import { documentExcerpt, documentText } from "./gallery-text";
import { lstat, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { designListing, spreadsheetFile, NewerArtifacts } from "./storage-format";
import { artboardSchema } from "../shared/design";
import { documentName } from "../shared/document";
import { sheetFile } from "../shared/spreadsheet";
import { slideLimit } from "../shared/slides";
import { galleryItem, type GalleryItem } from "../shared/gallery";
import { opensApp, storageKeys, type StoredFormat as Format } from "../shared/library";
import { documentContent } from "./documents";
import { atomic, folder, read, safe, sourceRevision } from "./files";
import { operations } from "./formats";
import { spreadsheetFolder, spreadsheetStill } from "./spreadsheet";
import { documentIds, galleryDirectory, version, type Files } from "./revisions";

// Cache only small metadata. Board timestamps are checked even on a manifest hit.
const entry = z.object({
  stamp: z.string(),
  fingerprint: z.string().optional(),
  revision: z.string().optional(),
  completeExcerpt: z.boolean().optional(),
  item: galleryItem,
  files: z.array(z.union([artboardSchema.shape.file, sheetFile])).max(slideLimit),
});
type Entry = z.infer<typeof entry>;
function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

// Reuse the live gallery's matching thumbnail. Never open a workbook just
// to paint its archived card.
export async function cachedSheets(workspace: string) {
  const dir = await galleryDirectory();
  const rows = z.array(entry).parse(JSON.parse(await read(join(dir, workspace + ".json"))));
  return rows.filter(row => row.item.type === "spreadsheet" && row.item.still);
}

async function metadata(root: string, type: Format, key: string, path: string, edited: number) {
  if (type === "document") {
    const { title, markdown } = await documentContent(root, key);
    const excerpt = documentExcerpt(markdown);
    return {
      item: { type, key, title, edited, excerpt },
      files: [],
      completeExcerpt: documentText(markdown) === excerpt,
    };
  }
  if (type === "spreadsheet") {
    const manifest = spreadsheetFile.read(await read(path));
    const still = await spreadsheetStill(await spreadsheetFolder(root, key));
    const item = { type, key, title: manifest.title, edited, artifactId: manifest.artifactId, still };
    return { item, files: manifest.sheets.map((s) => s.file) };
  }
  const { title, manifest: design } = designListing(await read(path));
  const boards = design?.boards ?? [];
  return {
    item: {
      type,
      key,
      title,
      edited,
      artifactId: design?.artifactId,
      kind: design?.kind,
      ...opensApp(boards),
      boards: boards.length,
      poster: boards[0]?.id,
      interactive: runs(boards[0]?.mode),
    },
    files: boards.map((b) => b.file),
  };
}

async function inspect(
  root: string,
  dir: string,
  type: Format,
  key: string,
  previous?: Entry,
): Promise<Entry | undefined> {
  let edited = 0;
  try {
    const nested = type !== "document";
    const manifestFile = type === "design" ? "design.json" : "spreadsheet.json";
    const base = join(dir, key);
    if (nested) {
      const stat = await lstat(base);
      if (!stat.isDirectory() && !stat.isSymbolicLink()) return;
      await (type === "design" ? folder(root, key) : spreadsheetFolder(root, key));
    }
    const path = nested ? join(base, manifestFile) : base;
    const stat = await lstat(await safe(path));
    edited = stat.mtimeMs;
    const schema = { design: "v6", spreadsheet: "v7", document: "v8" }[type];
    const stamp = [schema, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
    let cached =
      previous?.stamp === stamp ? previous : await metadata(root, type, key, path, edited);
    const stamps = [stamp];
    for (const file of cached.files) {
      const board = await lstat(join(base, file)).catch(() => null);
      if (board?.isFile() && board.nlink === 1) {
        edited = Math.max(edited, board.mtimeMs);
        stamps.push([file, board.ino, board.size, board.mtimeMs, board.ctimeMs].join(":"));
      }
    }
    const fingerprint = sourceRevision(JSON.stringify(stamps));
    // A spreadsheet's still comes from its sheets, which change without touching the manifest.
    if (type === "spreadsheet" && cached === previous && previous.fingerprint !== fingerprint)
      cached = await metadata(root, type, key, path, edited);
    let revision = previous?.fingerprint === fingerprint ? previous.revision : undefined;
    if (!revision) {
      const files: Files = { [nested ? manifestFile : key]: await read(path) };
      for (const file of cached.files) files[file] = await read(join(base, file)).catch(() => null);
      revision = version(files);
    }
    return {
      stamp,
      revision,
      completeExcerpt: "completeExcerpt" in cached ? cached.completeExcerpt : undefined,
      fingerprint,
      files: cached.files,
      item: { ...cached.item, edited },
    };
  } catch (error) {
    if (missing(error)) return;
    return {
      stamp: "",
      files: [],
      item: { type, key, title: key, edited, broken: true, newer: error instanceof NewerArtifacts || undefined },
    };
  }
}

export async function gallery(workspace: string, project?: string): Promise<GalleryItem[]> {
  return (await scanGallery(workspace, project)).map((row) => row.item);
}

export async function scanGallery(workspace: string, project?: string) {
  const root = await safe(await realpath(workspace), true);
  const dir = await galleryDirectory().catch(() => null);
  const name = sourceRevision(workspace) + ".json";
  const old = dir ? await read(join(dir, name)).catch(() => null) : null;
  const previous = new Map<string, Entry>();
  if (old) {
    try {
      for (const row of z.array(entry).parse(JSON.parse(old)))
        previous.set(row.item.type + ":" + row.item.key, row);
    } catch {
      /* A partial or obsolete cache is a miss. */
    }
  }
  const rows: Entry[] = [];
  for (const type of storageKeys) {
    const base = await operations[type].root(root, false).catch((error) => {
      if (!missing(error)) throw error;
      return null;
    });
    if (!base) continue;
    for (const key of (await readdir(base)).sort()) {
      if (type === "document" && !documentName.safeParse(key).success) continue;
      const row = await inspect(root, base, type, key, previous.get(type + ":" + key));
      if (row) rows.push(row);
    }
  }
  const next = JSON.stringify(rows);
  if (dir && next !== old)
    await atomic(dir, name, next).catch(() => {
      /* Browsing works without a writable cache. */
    });
  const docs =
    project && rows.some((r) => r.item.type === "document")
      ? await documentIds(project, workspace)
      : undefined;
  return rows.map(({ item, fingerprint, completeExcerpt, revision }) => ({
    revision,
    fingerprint,
    completeExcerpt,
    item: {
      ...item,
      artifactId:
        item.artifactId ??
        docs?.get(item.key) ??
        sourceRevision(JSON.stringify([root, item.type, item.key])),
    },
  }));
}
