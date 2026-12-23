import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { imageSize } from "image-size";
import { documentContent, documentRoot } from "./documents";
import { DocumentError, safe, serialize } from "./files";
import { exportName } from "./exports";
import { wordFile, type Picture } from "./word";
import type { RpcInput } from "@getpaseo/plugin";
import { documentName, type exportDocument } from "../shared/document";

function localPictures(dir: string) {
  let remaining = 20_000_000;
  return async (href: string): Promise<Picture> => {
    const parts = decodeURIComponent(href).replace(/^\.\//, "").split("/");
    if (
      parts.some((p) => !p || p.startsWith(".") || /[:\\\p{Cc}]/u.test(p)) ||
      !/\.(png|jpe?g|gif|bmp)$/i.test(href)
    )
      throw Error("Unsupported image path");
    let path = dir;
    for (const [i, part] of parts.entries())
      path = await safe(join(path, part), i < parts.length - 1);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const { size } = await file.stat();
      if (size > Math.min(8_000_000, remaining)) throw Error("Image too large");
      remaining -= size;
      const data = await file.readFile();
      const { width, height, type } = imageSize(data);
      if (
        !width ||
        !height ||
        (type !== "png" && type !== "jpg" && type !== "bmp" && type !== "gif")
      )
        throw Error("Unsupported image");
      return { width, height, type, data };
    } finally {
      await file.close();
    }
  };
}

// Keep only real PNGs. A block whose picture is missing stays as code.
function drawnPictures(pictures: RpcInput<typeof exportDocument>["pictures"]) {
  const drawn = new Map<string, Picture>();
  for (const { source, png, width } of pictures) {
    const data = Buffer.from(png, "base64");
    try {
      const size = imageSize(data);
      if (size.type === "png" && size.width && size.height)
        drawn.set(source, { data, type: "png", width, height: (width * size.height) / size.width });
    } catch {
      // Not an image.
    }
  }
  return drawn;
}

async function checkDestination(path: string) {
  try {
    await safe(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw new DocumentError(
        "The Word destination must be a regular file. Check for a folder or link with that name, then retry.",
      );
  }
}

// A generated sibling never enters the Markdown revision log. Stage beside
// the destination so a failed export cannot truncate an earlier Word file.
export function exportWord(
  root: string,
  key: string,
  base: string,
  pictures: RpcInput<typeof exportDocument>["pictures"] = [],
) {
  documentName.parse(key);
  return serialize(root, key, async () => {
    const dir = await documentRoot(root);
    const file = await exportName(root, "document", key, (await documentContent(root, key)).title, dir, ".docx");
    const destination = join(dir, file);
    const current = async () => {
      const doc = await documentContent(root, key);
      if (doc.revision !== base)
        throw new DocumentError("Markdown changed. Review the latest version, then retry Export.");
      return doc.markdown;
    };
    await checkDestination(destination);
    const { data, warnings } = await wordFile(await current(), localPictures(dir), drawnPictures(pictures));
    const temp = join(await safe(dir, true), ".tmp-" + randomUUID());
    try {
      await writeFile(temp, data, { flag: "wx", mode: 0o644 });
      await current();
      await checkDestination(destination);
      await rename(temp, destination);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
    return { status: "exported" as const, file, warnings };
  });
}
