import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { createInflate } from "node:zlib";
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
// A picture takes 4 bytes for each pixel once it's shown, however small its file is. That comes and goes
// too fast for the browser's memory limit to catch, and a viewer shows all screens of a design at once.
const pictureLimit = 25_000_000;
const designLimit = 100_000_000;
const megapixels = (pixels: number) => Math.ceil(pixels / 1_000_000) + " megapixels";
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

// How many bytes a PNG's pixels take before compression. An interlaced one stores seven smaller pictures.
function pngBytes(head: Buffer) {
  const [width, height] = [head.readUInt32BE(0), head.readUInt32BE(4)];
  const bits = head[8] * ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[head[9]] ?? NaN);
  const passes = head[12] ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  return passes.reduce((sum, [x, y, dx, dy]) => {
    const [columns, rows] = [Math.ceil((width - x) / dx), Math.ceil((height - y) / dy)];
    return columns > 0 && rows > 0 ? sum + rows * (1 + Math.ceil((columns * bits) / 8)) : sum;
  }, 0);
}
// Whether all of the picture is there. A size in the header says nothing about the rest.
// shortcut: only a PNG is really decoded, the others are checked for a cut-off end. Chrome shows damage in the
// middle of one as if it were fine, so only looking at the picture finds that. Decode them if that isn’t enough.
const complete: Record<keyof typeof signatures, (bytes: Buffer) => boolean | Promise<boolean>> = {
  async png(bytes) {
    const data: Buffer[] = [];
    for (let at = 8; at + 8 <= bytes.length; ) {
      const end = at + 8 + bytes.readUInt32BE(at);
      if (bytes.toString("latin1", at + 4, at + 8) === "IDAT") data.push(bytes.subarray(at + 8, end));
      at = end + 4;
    }
    const needed = pngBytes(bytes.subarray(16, 29));
    let found = 0;
    const inflate = createInflate();
    inflate.end(Buffer.concat(data));
    try {
      for await (const part of inflate) if ((found += part.length) > needed + 100_000) break;
    } catch {
      return false;
    }
    return found >= needed;
  },
  jpeg(bytes) {
    // Up to the picture itself, past any thumbnail, which has an end of its own.
    for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff; )
      if (bytes[at + 1] === 0xda) return bytes.indexOf("ffd9", at, "hex") >= 0;
      else at += bytes[at + 1] === 0xff ? 1 : 2 + bytes.readUInt16BE(at + 2);
    return false;
  },
  gif(bytes) {
    // Past the header and a color table, whose size is in the three low bits of its flags.
    const table = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
    let at = 13 + table(bytes[10]);
    for (let frames = 0; at < bytes.length; at++) {
      if (bytes[at] === 0x3b) return frames > 0;
      if (bytes[at] === 0x2c) {
        if (at + 10 > bytes.length) return false;
        // A browser grows the picture to its first frame, whatever size the header gives.
        const [left, top, width, height] = [1, 3, 5, 7].map((offset) => bytes.readUInt16LE(at + offset));
        if (left + width > bytes.readUInt16LE(6) || top + height > bytes.readUInt16LE(8))
          throw new ImageError("This GIF is larger than it says. Save it again with an image editor, then import that.");
        frames++;
        at += 11 + table(bytes[at + 9]);
      } else if (bytes[at] === 0x21) at += 2;
      else return false;
      while (bytes[at]) at += bytes[at] + 1;
    }
    return false;
  },
  webp: (bytes) => bytes.length >= 8 + bytes.readUInt32LE(4),
};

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
  if (width * height > pictureLimit)
    throw new ImageError(`This picture is ${width}×${height}. Keep it to ${megapixels(pictureLimit)}. Save a smaller copy and import that.`);
  if (!(await complete[type](bytes)))
    throw new ImageError("This picture is damaged or cut off. Save or copy it again, then import that.");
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

// All pictures of a design together, each counted once. Takes the pages it would have after the save.
export async function pixelProblems(pages: string[]): Promise<ChangeProblem[]> {
  let total = 0;
  for (const ref of new Set(pages.flatMap(imageRefs))) {
    // `imageProblems` reports a missing one.
    const { width, height } = await location(ref).then((path) => readFile(path)).then(imageSize).catch(() => ({ width: 0, height: 0 }));
    total += width * height;
  }
  return total > designLimit
    ? [{
        code: "too-many-pixels", problem: `The pictures of this design come to ${megapixels(total)}. One design takes ${megapixels(designLimit)}.`,
        fix: "Import smaller copies, at about the size they’re shown.",
      }]
    : [];
}

// For drawing a page on the server, as the client does with `readImage`.
export async function embedImages(html: string) {
  const images: Record<string, string | null> = {};
  for (const ref of imageRefs(html)) images[ref] = await loadImage(({ image, offset }) => imagePart(image, offset), ref);
  return withImages(html, images);
}
