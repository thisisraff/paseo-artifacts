import { randomUUID } from "node:crypto";
import { lstat, readdir, realpath, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { designFile } from "./storage-format";
import { storedFormat, type StoredFormat } from "../shared/library";
import { documentRoot } from "./documents";
import { ChangedDesign, folder, read, safe, serialize, sourceRevision } from "./files";
import { workingFiles, type Source, type Live, type Workspace } from "./library";
import { gallery } from "./gallery";
import { documentName } from "../shared/document";
import { sheetFile } from "../shared/spreadsheet";
import { purgeHistory, purgePosters, archived, inspectRemoval, version } from "./revisions";
import { forgetSearch } from "./gallery-search";
import { forgetIfLast } from "./personal";
import { forgetPreviews } from "./previews";
import { forgetState, readState, stateName } from "./board-data";
import { spreadsheetFolder } from "./spreadsheet";
import { adoptSheetExport, forgetExports, recordedExports } from "./exports";

async function inspect(source: Live) {
  const { root, key, type } = source;
  const dir =
    type === "design"
      ? await folder(root, key)
      : type === "spreadsheet"
        ? await spreadsheetFolder(root, key)
        : await documentRoot(root);
  const { dev, ino } = await lstat(dir);
  const files = await workingFiles(source);
  const state = type === "design" ? await readState(dir) : null;
  if (state !== null) files[stateName] = state;
  const names = Object.keys(files);
  const stamps = [];
  for (const name of names) {
    const stat = await lstat(await safe(join(dir, name)));
    stamps.push([stat.dev, stat.ino, stat.ctimeMs, stat.mtimeMs]);
  }
  return { dir, files, names, identity: JSON.stringify([dir, dev, ino, version(files), stamps]) };
}

const refusal = (file: string) => Error(`Move “${file}” out of this artifact’s folder, then delete again.`);

// An artifact the Library can't read has no trustworthy manifest. Take only names Artifacts
// writes into its own folder, as plain files, and refuse anything else.
export type Broken = Workspace & { type: StoredFormat; key: string; workspaceId?: string };
// The manifest and any name its schema allows for a board or sheet file.
const written: Record<Exclude<StoredFormat, "document">, (name: string) => boolean> = {
  design: (n) => n === "design.json" || n === stateName || /^[a-z0-9][a-z0-9_-]*\.(?:html|tsx)$/.test(n),
  spreadsheet: (n) => n === "spreadsheet.json" || sheetFile.safeParse(n).success,
};
async function inspectBroken(source: Broken) {
  const { root, project, key, type } = source;
  const current = (await gallery(root, project)).find((item) => item.type === type && item.key === key);
  // Data from a newer Artifacts stays untouched.
  if (!current?.broken || current.newer) throw new ChangedDesign();
  let dir: string, names: string[];
  if (type === "document") [dir, names] = [await documentRoot(root), [documentName.parse(key)]];
  else {
    // Both resolve with safe(): a linked folder is refused, never followed.
    dir = type === "design" ? await folder(root, key) : await spreadsheetFolder(root, key);
    if (type === "spreadsheet") await adoptSheetExport(root, key, dir);
    const exported = type === "spreadsheet" ? await recordedExports(root, type, key) : [];
    names = (await readdir(dir)).sort();
    const foreign = names.find(
      (n) => !written[type](n) && !/^\.tmp-[0-9a-f-]{36}$/.test(n) && n !== ".DS_Store" && !exported.includes(n),
    );
    if (foreign) throw refusal(foreign);
  }
  const stamps = [];
  for (const name of names) {
    const stat = await lstat(join(dir, name));
    if (!stat.isFile() || stat.nlink !== 1) throw refusal(name);
    stamps.push([name, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
  }
  const { dev, ino } = await lstat(dir);
  return { dir, names, identity: JSON.stringify([dir, dev, ino, stamps]) };
}

// Capture a read-only offer before presenting the dialog. Confirm never accepts a path.
const offers = new Map<string, { source: Source | Broken; identity?: string; expires: number }>();
function offer(source: Source | Broken, identity?: string) {
  const ticket = randomUUID();
  for (const [key, offer] of offers) if (offer.expires <= Date.now()) offers.delete(key);
  offers.set(ticket, { source, identity, expires: Date.now() + 300000 });
  return ticket;
}
export async function prepareDelete(source: Source) {
  let identity: string | undefined;
  if ("archive" in source) identity = (await inspectRemoval(source.archive)).identity;
  else identity = (await inspect(source)).identity;
  return offer(source, identity);
}
export async function prepareBrokenDelete(source: Broken) {
  const { names, identity } = await inspectBroken(source);
  return { ticket: offer(source, identity), files: names };
}

async function removeBroken(source: Broken, identity: string) {
  const { root, key, type } = source;
  await serialize(root, key, async () => {
    const { dir, names, identity: current } = await inspectBroken(source);
    if (identity !== current) throw new ChangedDesign();
    // unlink removes a name, never a link's target.
    for (const name of names) await unlink(join(dir, name));
    if (type !== "document") await rmdir(dir);
    if (type === "design") await forgetPreviews(root, key);
    await forgetExports(root, storedFormat(type), key);
  });
}

async function removeLive(source: Live, identity: string) {
  const { root, key, type, project, artifactId } = source;
  await serialize(root, key, async () => {
    const { dir, files, names, identity: current } = await inspect(source);
    if (identity !== current) throw new ChangedDesign();
    const nested = type !== "document";
    const extras = nested ? (await readdir(dir)).filter((n) => !names.includes(n)) : [];
    // A spreadsheet's own exports go with it. Anything else in its folder is the user's.
    if (type === "spreadsheet") await adoptSheetExport(root, key, dir);
    const exported = type === "spreadsheet" ? await recordedExports(root, type, key) : [];
    const foreign = extras.find((n) => n !== ".DS_Store" && !exported.includes(n));
    if (foreign) throw refusal(foreign);
    const boards =
      type === "design" ? designFile.read(files["design.json"]!).boards : [];
    const location = sourceRevision(await realpath(root));
    await purgeHistory(project, artifactId, sourceRevision(root), async () => {
      // Check again after acquiring the history lock. Never recursively remove a folder.
      for (const name of names)
        if ((await read(join(dir, name))) !== files[name]) throw new ChangedDesign();
      for (const name of [...extras, ...names.slice().reverse()])
        await unlink(await safe(join(dir, name)));
      if (nested) await rmdir(dir);
    });
    await forgetExports(root, storedFormat(type), key);
    if (type === "design") await forgetPreviews(root, key);
    await purgePosters(
      location,
      boards.map((b) => sourceRevision(JSON.stringify([key, b.id]))),
    );
  });
}

export async function confirmDelete(
  ticket: string,
  confirmed: boolean,
  hasLiveCopy: (id: string) => Promise<boolean>,
  verify?: (source: Source | Broken) => Promise<void>,
) {
  const offer = offers.get(ticket);
  if (!confirmed || !offer || offer.expires <= Date.now()) throw new ChangedDesign();
  offers.delete(ticket);
  const { source } = offer;
  if (!("archive" in source) && !("artifactId" in source)) {
    // No readable ID: its history and star, if any, stay with that ID.
    await serialize("library", JSON.stringify([source.root, source.type, source.key]), async () => {
      await verify?.(source);
      await removeBroken(source, offer.identity!);
    });
    return;
  }
  const id = "archive" in source ? source.archive.artifactId : source.artifactId;
  await serialize("library", id, async () => {
    await verify?.(source);
    if ("archive" in source) {
      const item = source.archive;
      await purgeHistory(item.project, id, item.workspace, undefined, {
        item, identity: offer.identity!, hasLiveCopy,
      });
    } else await removeLive(source, offer.identity!);
    await forgetState(source);
    await forgetSearch(source);
    // An unavailable workspace cannot prove this was the last copy.
    await forgetIfLast(
      id,
      async () =>
        (await archived()).some((item) => item.artifactId === id) || (await hasLiveCopy(id)),
    ).catch(() => {});
  });
}
