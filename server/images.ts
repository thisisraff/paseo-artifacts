import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { imageSize } from "image-size";
import { imageRef, imageRefs, loadImage, withImages } from "../shared/images";
import { chunkSize } from "../shared/slide-export";
import { safe } from "./files";
import { imageDirectory } from "./revisions";
import { SpreadsheetError } from "./spreadsheet";
import { inputBytes } from "./spreadsheet-import";
import type { ChangeProblem } from "./store";

export const importName = "paseo_artifacts_import_image";
export const imageLimit = 5_000_000;
const screenLimit = 10_000_000;
const sideLimit = 8192;
// `inputBytes` passes only its own kind of error on.
export class ImageError extends SpreadsheetError {}
const megabytes = (bytes: number) => (bytes / 1_000_000).toFixed(1) + " MB";

const signatures = {
  png: (bytes: Buffer) => bytes.toString("hex", 0, 8) === "89504e470d0a1a0a",
  jpeg: (bytes: Buffer) => bytes.toString("hex", 0, 3) === "ffd8ff",
  gif: (bytes: Buffer) => /^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6)),
  webp: (bytes: Buffer) => bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP",
};
const kinds = Object.keys(signatures) as (keyof typeof signatures)[];

// The name says what the bytes are, so importing the same picture again changes nothing.
export async function importImage(root: string, path: string, signal?: AbortSignal) {
  // An agent may name the workspace folder as it was given or by its real path.
  const base = [root, await realpath(root)].find((dir) => path.startsWith(dir + sep)) ?? root;
  const inside = isAbsolute(path) ? relative(base, path).split(sep).join("/") : path.replace(/^\.\//, "");
  const bytes = await inputBytes(root, inside, imageLimit, signal, () =>
    new ImageError(`This picture is over the ${megabytes(imageLimit)} limit. Save a smaller copy and import that.`),
  ).catch((error) => {
    if (error instanceof ImageError || signal?.aborted) throw error;
    throw new ImageError("Name a regular file inside this workspace, without links. If the picture is somewhere else, copy it into the workspace first.");
  });
  const type = kinds.find((kind) => signatures[kind](bytes));
  if (!type) throw new ImageError("This file isn’t a PNG, JPEG, WebP or GIF, whatever its name says. Put an SVG inline in the page instead.");
  let size;
  try {
    size = imageSize(bytes);
  } catch {
    size = { width: 0, height: 0 };
  }
  const { width, height } = size;
  if (!width || !height) throw new ImageError("This picture is damaged. Its size can’t be read.");
  if (width > sideLimit || height > sideLimit)
    throw new ImageError(`This picture is ${width}×${height}. Keep each side to ${sideLimit} pixels.`);
  const file = createHash("sha256").update(bytes).digest("hex") + "." + type;
  const dir = await imageDirectory(true);
  const temp = join(dir, ".tmp-" + randomUUID());
  try {
    await writeFile(temp, bytes, { flag: "wx", mode: 0o600 });
    await rename(temp, join(dir, file));
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
  return { src: "artifact-image:" + file, type, width, height, bytes: bytes.length };
}

const location = async (ref: string) =>
  safe(join(await imageDirectory(false), imageRef.parse(ref).slice("artifact-image:".length)));
export async function imagePart(ref: string, offset: number) {
  let file;
  try {
    file = await open(await location(ref), constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const { size } = await file.stat();
    const part = Buffer.alloc(Math.min((chunkSize / 4) * 3, Math.max(0, size - offset)));
    await file.read(part, 0, part.length, offset);
    const next = offset + part.length;
    return { data: part.toString("base64"), ...(part.length && next < size && { next }) };
  } finally {
    await file.close();
  }
}

// What stops a page from being saved: a picture that was never imported, or too much of it.
export async function imageProblems(html: string): Promise<ChangeProblem[]> {
  let total = 0;
  const problems: ChangeProblem[] = [];
  for (const ref of imageRefs(html)) {
    const size = await location(ref).then(async (path) => (await lstat(path)).size, () => undefined);
    if (size === undefined)
      problems.push({
        code: "missing-image", problem: `There’s no imported picture ${ref.slice(0, 27)}….`,
        fix: `Import the file with ${importName} and copy the src it returns exactly.`,
      });
    else total += size;
  }
  if (total > screenLimit)
    problems.push({
      code: "images-too-large", problem: `The pictures on this page come to ${megabytes(total)}. One page takes ${megabytes(screenLimit)}.`,
      fix: "Use fewer or smaller pictures.",
    });
  return problems;
}

// For drawing a page on the server, as the client does with `readImage`.
export async function embedImages(html: string) {
  const images: Record<string, string | null> = {};
  for (const ref of imageRefs(html)) images[ref] = await loadImage(({ image, offset }) => imagePart(image, offset), ref);
  return withImages(html, images);
}
