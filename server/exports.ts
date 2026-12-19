import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { atomic, exportSlug, read, serialize, sourceRevision } from "./files";
import { personalDirectory } from "./revisions";
import { storedFile } from "./storage-format";

type Type = "design" | "document" | "spreadsheet";
// Export files each artifact wrote, by workspace location, type and key. Outside history:
// an export is derived and never part of an artifact's revisions.
const name = "exports.json";
// A plain name was recorded without its title's slug, by an earlier build or by adoption. Delete
// takes it, but Export never reuses it.
const record = z.union([z.string(), z.strictObject({ name: z.string(), slug: z.string() })]);
type Records = Record<string, z.infer<typeof record>[]>;
const exportsFile = storedFile(z.strictObject({ records: z.record(z.string(), z.array(record)) }));
const fileName = (entry: z.infer<typeof record>) => (typeof entry === "string" ? entry : entry.name);

function records<T>(change: (state: Records) => T) {
  return serialize("gallery", name, async () => {
    const dir = await personalDirectory();
    const raw = await read(join(dir, name)).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    const state = raw === null ? {} : exportsFile.read(raw).records;
    const before = JSON.stringify(state);
    const result = change(state);
    if (JSON.stringify(state) !== before) await atomic(dir, name, exportsFile.write({ records: state }), raw);
    return result;
  });
}
const id = async (root: string, type: Type, key: string) =>
  JSON.stringify([sourceRevision(await realpath(root)), type, key]);
const exists = (path: string) =>
  lstat(path).then(
    () => true,
    (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );

// Reuse the name this artifact wrote for its current title's slug. Otherwise take the first name,
// from the title, that no file on disk and no recorded export holds, and record it with its slug
// before writing. Names written under an earlier title stay recorded, so Delete still finds them.
export async function exportName(root: string, type: Type, key: string, title: string, dir: string, extension: string) {
  const self = await id(root, type, key);
  const base = exportSlug(title) || type;
  const mine = (state: Records) =>
    state[self]?.findLast((entry): entry is { name: string; slug: string } => typeof entry !== "string" && entry.slug === base)
      ?.name;
  const recorded = await records(mine);
  if (recorded) return recorded;
  // Designs or documents in one workspace share an export folder. Each sheet has its own.
  const shared = type !== "spreadsheet";
  const folder = JSON.stringify(JSON.parse(self).slice(0, 2));
  for (let n = 1; n < 1000; n++) {
    const candidate = base + (n === 1 ? "" : "-" + n) + extension;
    if (await exists(join(dir, candidate))) continue;
    const chosen = await records((state) => {
      const already = mine(state);
      if (already) return already;
      // This artifact's names for other titles are kept for them, never overwritten.
      const held = Object.entries(state).some(
        ([owner, files]) =>
          (owner === self || (shared && JSON.stringify(JSON.parse(owner).slice(0, 2)) === folder)) &&
          files.some((entry) => fileName(entry) === candidate),
      );
      if (held) return undefined;
      (state[self] ??= []).push({ name: candidate, slug: base });
      return candidate;
    });
    if (chosen) return chosen;
  }
  throw Error("Too many exports share this title. Rename the artifact, then retry Export.");
}

// The build before export records (a8b736f) wrote <key>.xlsx into the sheet's own folder without
// recording it. Adopt exactly that file once, so Delete doesn't refuse on Artifacts' own export.
// Word and PowerPoint exports share a folder with other artifacts, so they are never adopted.
export async function adoptSheetExport(root: string, key: string, dir: string) {
  const self = await id(root, "spreadsheet", key);
  const name = key + ".xlsx";
  const file = await lstat(join(dir, name)).then(
    (stat) => stat.isFile(),
    () => false,
  );
  if (file)
    await records((state) => {
      if (!state[self]?.length) state[self] = [name];
    });
}

export async function recordedExports(root: string, type: Type, key: string) {
  const self = await id(root, type, key);
  return records((state) => (state[self] ?? []).map(fileName));
}

export async function forgetExports(root: string, type: Type, key: string) {
  const self = await id(root, type, key);
  await records((state) => {
    delete state[self];
  });
}
