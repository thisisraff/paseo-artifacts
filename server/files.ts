import { createHash, randomUUID } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function safe(path: string, directory = false) {
  const stat = await lstat(path);
  if (
    (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
    (await realpath(path)) !== path
  )
    throw new Error("Unsafe artifact path.");
  return path;
}

// The workspace folder that holds every artifact. Change its location only here.
export const artifactsFolder = "artifacts";
export const designRoot = (root: string, create = false) => artifactRoot(root, "designs", create);
export async function artifactRoot(
  root: string,
  kind: "designs" | "documents" | "spreadsheets" | ".previews",
  create = false,
) {
  let path = await realpath(root);
  for (const segment of [artifactsFolder, kind]) {
    path = join(path, segment);
    if (create) {
      try {
        await mkdir(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    await safe(path, true);
  }
  return path;
}

export async function folder(root: string, key: string, create = false) {
  if (!/^[a-z0-9][a-z0-9-]{0,95}$/.test(key)) throw new Error("Invalid design key.");
  const path = join(await designRoot(root, create), key);
  if (create) await mkdir(path);
  return safe(path, true);
}

export class ChangedDesign extends Error {}
// Only these fixed diagnostics may cross the tool boundary.
export class BoardValidationError extends Error {}
export function sourceRevision(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
// An export file name from a title: short, cut at a word boundary.
export function exportSlug(title: string, max = 40) {
  const s = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");
  return (s.length > max ? s.slice(0, max + 1).replace(/-[^-]*$/, "") : s).slice(0, max);
}

export async function atomic(dir: string, name: string, content: string, expected?: string | null) {
  const temp = join(await safe(dir, true), ".tmp-" + randomUUID());
  await writeFile(temp, content, { flag: "wx" });
  try {
    await safe(dir, true);
    if (typeof expected === "string" && (await read(join(dir, name))) !== expected)
      throw new ChangedDesign();
    if (expected === null) {
      await link(temp, join(dir, name));
      await unlink(temp);
    } else await rename(temp, join(dir, name));
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

export class DocumentError extends Error {}
export const documentLimit = 2_000_000;
export async function read(path: string) {
  const file = await open(await safe(path), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const size = (await file.stat()).size;
    if (/\.md$/i.test(path)) {
      if (size > documentLimit)
        throw new DocumentError("Document file too large. Reduce it to 2 MB or less.");
      const bytes = await file.readFile();
      if (!isUtf8(bytes) || bytes.includes(0))
        throw new DocumentError("Document must be plain UTF-8 text.");
      return bytes.toString("utf8");
    }
    if (size > 2_000_000) throw new Error("Design file too large.");
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

const writes = new Map<string, Promise<unknown>>();
export async function serialize<T>(root: string, key: string, write: () => Promise<T>) {
  const id = join(root, key);
  const current = (writes.get(id) ?? Promise.resolve()).catch(() => {}).then(write);
  writes.set(id, current);
  try {
    return await current;
  } finally {
    if (writes.get(id) === current) writes.delete(id);
  }
}
