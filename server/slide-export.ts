import { randomUUID } from "node:crypto";
import { crc32 } from "node:zlib";
import { realpath, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { deckBytes, exportDeck, tooLarge } from "../shared/slide-export";
import { designRoot, folder, safe, serialize } from "./files";
import { exportName } from "./exports";
import { dataRevision, readState } from "./board-data";
import { cachedPoster } from "./posters";
import { preview, sourceRevision } from "./store";
import { powerpoint } from "./powerpoint";

class ExportError extends Error {}
type Target = {
  workspaceId: string;
  root: string;
  key: string;
  revision: string;
  // The saved data the stills show. Unset when no slide uses it.
  data?: string;
};
type Upload = Target & {
  count: number;
  width: number;
  height: number;
  images: Buffer[];
  parts: Buffer[];
  offset: number;
  bytes: number;
  expiry: ReturnType<typeof setTimeout>;
};
type Paseo = PluginHandlerContext["paseo"];
async function workspace(paseo: Paseo, id: string) {
  const ref = paseo.workspaces.ref(id);
  if (!(await ref.refresh()) || !ref.directory || ref.current()?.archivingAt)
    throw new ExportError("Workspace unavailable. Reopen the workspace and retry.");
  return realpath(ref.directory);
}
// XML 1.0 cannot represent a few plain-text control characters or lone surrogates.
const invalidXML = /[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;
const changed = "Deck changed. Review the latest slides and retry Export.";
async function designs(root: string) {
  return designRoot(root).catch((error) => {
    if (error.code === "ENOENT") throw new ExportError("The deck was moved or deleted.");
    throw new ExportError(
      "The designs folder isn’t a normal accessible folder. Check for links or permissions.",
    );
  });
}
async function current(target: Target) {
  const deck = await preview(target.root, target.key).catch(async (error) => {
    await designs(target.root);
    if (error.code === "ENOENT") throw new ExportError("The deck was moved or deleted.");
    throw error;
  });
  if (deck.kind !== "deck" || deck.revision !== target.revision) throw new ExportError(changed);
  if (
    target.data !== undefined &&
    dataRevision(await readState(await folder(target.root, target.key))) !== target.data
  )
    throw new ExportError(changed);
  if (deck.generating) throw new ExportError("Wait for the deck to finish generating, then retry.");
  if (invalidXML.test(deck.title))
    throw new ExportError("Remove unsupported characters from the deck title and retry.");
  return deck;
}
async function destination(path: string) {
  try {
    await safe(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw new ExportError(
        "The PowerPoint destination must be a regular file. Check for a folder or link with that name, then retry.",
      );
  }
}

// Reject damaged, truncated or wrong-size images before any workspace write.
function png(image: Buffer, upload: Upload) {
  if (
    image.length < 57 ||
    image.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
    image.readUInt32BE(16) !== upload.width ||
    image.readUInt32BE(20) !== upload.height
  )
    return false;
  let pixels = false;
  for (let at = 8; at + 12 <= image.length;) {
    const length = image.readUInt32BE(at);
    const end = at + 8 + length;
    if (end + 4 > image.length || crc32(image.subarray(at + 4, end)) !== image.readUInt32BE(end))
      return false;
    const type = image.toString("latin1", at + 4, at + 8);
    if (at === 8 ? type !== "IHDR" || length !== 13 : type === "IHDR") return false;
    if (type === "IDAT" && length) pixels = true;
    if (type === "IEND") return pixels && length === 0 && end + 4 === image.length;
    at = end + 4;
  }
  return false;
}

async function finish(paseo: Paseo, upload: Upload) {
  const { root, key, images, count, workspaceId } = upload;
  if (images.length !== count || upload.offset)
    throw new ExportError("Incomplete upload. Retry Export.");
  const dir = await designs(root);
  const deck = await current(upload);
  const name = await exportName(root, "design", key, deck.title, dir, ".pptx");
  const path = join(dir, name);
  await destination(path);
  const bytes = await powerpoint(
    deck.title,
    deck.boards.map(({ title, notes }, index) => ({
      title: title?.replace(new RegExp(invalidXML, "gu"), "").trim(),
      notes,
      image: images[index],
    })),
  );
  const temp = join(dir, ".tmp-" + randomUUID());
  return serialize(root, key, async () => {
    try {
      await safe(dir, true);
      await writeFile(temp, bytes, { flag: "wx", mode: 0o644 });
      if ((await workspace(paseo, workspaceId)) !== root) throw new ExportError(changed);
      await current(upload);
      await safe(dir, true);
      await destination(path);
      await rename(temp, path);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
    return { status: "exported" as const, file: "artifacts/designs/" + name };
  });
}

export function registerSlideExport(server: PluginServerContext) {
  const uploads = new Map<string, Upload>();
  function discard(ticket: string) {
    const upload = uploads.get(ticket);
    if (upload) clearTimeout(upload.expiry);
    uploads.delete(ticket);
  }
  let assembling = false;
  server.handle(exportDeck, async (input, { paseo }) => {
    try {
      if (input.action === "start") {
        const { workspaceId, key, revision } = input;
        const root = await workspace(paseo, workspaceId);
        const target: Target = { workspaceId, key, revision, root };
        const { boards } = await current(target);
        for (const [index, board] of boards.entries()) {
          if (invalidXML.test(board.notes ?? ""))
            throw new ExportError(
              "Slide " +
                (index + 1) +
                " has unsupported characters in its notes. Remove them and retry.",
            );
          if (!board.html)
            throw new ExportError(
              "Slide " + (index + 1) + " is unavailable. Repair it before exporting.",
            );
          if (
            board.mode === "interactive" &&
            !(await cachedPoster(sourceRevision(root), key, board.id, board.html, async () => {
              const raw = await readState(await folder(root, key));
              target.data ??= dataRevision(raw);
              return raw;
            }))
          )
            return {
              status: "failed" as const,
              missingStill: board.id,
              message:
                "Slide " +
                (index + 1) +
                " (“" +
                (board.title || board.id) +
                "”) has no current still. Choose Run and save still, then retry export.",
            };
        }
        if (uploads.size >= 4)
          throw new ExportError("Other exports are in progress. Retry in a few minutes.");
        const ticket = randomUUID();
        const expiry = setTimeout(() => discard(ticket), 120000);

        const { width, height } = boards[0];
        uploads.set(ticket, {
          ...target,
          width,
          height,
          count: boards.length,
          images: [],
          parts: [],
          offset: 0,
          bytes: 0,
          expiry,
        });
        return { status: "ready" as const, ticket };
      }
      const { ticket } = input;
      const upload = uploads.get(ticket);
      if (!upload) throw new ExportError("Export expired. Retry Export.");
      if (input.action === "part") {
        const { index, offset, last, data } = input;
        if (
          upload.parts.length >= 256 ||
          index !== upload.images.length ||
          index >= upload.count ||
          offset !== upload.offset ||
          data.length % 4 ||
          (!last && data.endsWith("="))
        )
          throw new ExportError("Upload out of order. Retry Export.");
        const chunk = Buffer.from(data, "base64");
        if (chunk.toString("base64") !== data)
          throw new ExportError("Invalid slide data. Retry Export.");
        if (chunk.length + upload.bytes > deckBytes) throw new ExportError(tooLarge);
        const total = Array.from(uploads.values()).reduce((n, u) => n + u.bytes, 0);
        if (total + chunk.length > deckBytes)
          throw new ExportError("Wait for other exports to finish and retry.");
        clearTimeout(upload.expiry);
        upload.expiry = setTimeout(() => discard(ticket), 120000);
        upload.bytes += chunk.length;
        upload.offset += data.length;
        upload.parts.push(chunk);
        if (last) {
          const image = Buffer.concat(upload.parts);
          if (!png(image, upload))
            throw new ExportError("Invalid image for slide " + (index + 1) + ". Retry Export.");
          upload.images.push(image);
          upload.parts = [];
          upload.offset = 0;
        }
        return { status: "ok" as const };
      }
      discard(ticket);
      if (input.action === "cancel") return { status: "ok" as const };
      if (assembling) throw new ExportError("Another export is saving. Retry shortly.");
      assembling = true;
      try {
        return await finish(paseo, upload);
      } finally {
        assembling = false;
      }
    } catch (error) {
      if ("ticket" in input) discard(input.ticket);
      return {
        status: "failed" as const,
        message:
          error instanceof ExportError
            ? error.message
            : "Couldn’t export PowerPoint. Check the deck and workspace write access, then retry.",
      };
    }
  });
  return () => {
    for (const ticket of uploads.keys()) discard(ticket);
  };
}
