import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { safe, sourceRevision } from "./files";

// A failed payload check belongs only to those bytes. Listing probes metadata,
// never decodes a sheet to decide whether a previous failure still applies.
const failed = new Map<string, string>();

// Only plain text for the card. The viewer and Continue always use the
// complete digest-checked snapshot, never this excerpt.
export async function documentPrefix(path: string) {
  const file = await open(await safe(path), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const bytes = Buffer.alloc(4096);
    const { bytesRead } = await file.read(bytes);
    return bytes.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

async function stamp(path: string) {
  const s = await lstat(path, { bigint: true });
  if (!s.isFile() || s.nlink !== 1n) throw Error("Unsafe history file.");
  return { bytes: Number(s.size), key: [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs].join(":") };
}

export async function rememberFailure(path: string) {
  const current = await stamp(path).catch(() => undefined);
  if (current) failed.set(path, current.key);
}

export async function problem(path: string) {
  try {
    const current = await stamp(path);
    if (failed.get(path) === current.key) return "A saved file failed its integrity check.";
    failed.delete(path);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? "A saved file is missing."
      : "A saved file is unreadable or unsafe.";
  }
}

// Only needed for damaged cards and deletion. Report the whole history's
// on-disk bytes, since one object may be shared by multiple workspace copies.
export async function inventory(dir: string) {
  const names = await readdir(await safe(dir, true));
  let extra = names.some(n => n !== "log.json" && n !== "objects");
  const objects = join(dir, "objects");
  const files = names.includes("objects") ? (await readdir(await safe(objects, true))).sort() : [];
  let bytes = 0;
  const stamps: string[] = [];
  async function include(path: string) {
    const current = await stamp(path);
    bytes += current.bytes;
    stamps.push(current.key);
  }
  if (names.includes("log.json")) await include(join(dir, "log.json"));
  for (const name of files) {
    if (!/^[a-f0-9]{64}$/.test(name)) { extra = true; continue; }
    await include(join(objects, name));
  }
  return { bytes, files, extra, identity: sourceRevision(JSON.stringify([names.sort(), files, stamps])) };
}
