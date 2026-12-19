import { isUtf8 } from "node:buffer";
import { constants as fs } from "node:fs";
import { open } from "node:fs/promises";
import { promisify } from "node:util";
import { brotliCompress, brotliDecompress, constants } from "node:zlib";
import { safe, sourceRevision } from "./files";

const compress = promisify(brotliCompress);
const decompress = promisify(brotliDecompress);
const limit = 2_000_000;
const prefix = "br1:"; // Not a valid first row of a JSON Lines sheet.

export class SheetHistoryError extends Error {
  constructor(workingCopy = false) {
    super(
      "Spreadsheet history is corrupt or too large. " +
        (workingCopy
          ? "Your working sheet file is intact. Use “Continue in…” in the Library to edit a copy."
          : "Restore the affected snapshot from a backup."),
    );
  }
}

// Only on recovery. Compare bytes, since decoding invalid UTF-8 can mask a changed file.
export async function matchesSheetFile(path: string, value: string) {
  const expected = Buffer.from(value);
  if (expected.length > limit) return false;
  const file = await open(await safe(path), fs.O_RDONLY | fs.O_NOFOLLOW);
  try {
    const bytes = Buffer.alloc(expected.length);
    const { bytesRead } = await file.read(bytes);
    return bytesRead === expected.length && (await file.stat()).size === bytesRead && bytes.equals(expected);
  } finally {
    await file.close();
  }
}

// Keep the store's atomic text writer and 2 MB read bound. Cover the encoded
// bytes too, since Brotli can ignore bytes appended after the end of a stream.
export async function packSheet(text: string) {
  const size = Buffer.byteLength(text);
  if (size <= 64 * 1024) return text;
  if (size > limit) throw new SheetHistoryError();
  const bytes = await compress(text, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
  const body = bytes.toString("base64");
  const packed = prefix + sourceRevision(body) + ":" + body;
  return packed.length < size ? packed : text;
}

export async function unpackSheet(raw: string, digest: string) {
  if (sourceRevision(raw) === digest) return raw;
  const [marker, checksum, body, extra] = raw.split(":", 4);
  if (marker !== "br1" || !body || extra !== undefined || sourceRevision(body) !== checksum)
    throw new SheetHistoryError();
  try {
    const bytes = await decompress(Buffer.from(body, "base64"), { maxOutputLength: limit });
    if (!isUtf8(bytes)) throw new SheetHistoryError();
    const text = bytes.toString("utf8");
    if (sourceRevision(text) !== digest) throw new SheetHistoryError();
    return text;
  } catch {
    // Invalid or oversized streams fail before any workspace files are replaced.
    throw new SheetHistoryError();
  }
}
