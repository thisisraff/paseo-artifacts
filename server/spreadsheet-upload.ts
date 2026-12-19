import { randomUUID } from "node:crypto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { importSheet, uploadLimit, uploadTooLarge } from "../shared/spreadsheet";
import { importBytes, importKind } from "./spreadsheet-import";
import { sheetLimit, SpreadsheetError, tooLarge } from "./spreadsheet";
import { NewerArtifacts } from "./storage-format";

type Upload = {
  root: string;
  project: string;
  name: string;
  size: number;
  parts: Buffer[];
  offset: number;
  bytes: number;
  expiry: ReturnType<typeof setTimeout>;
};

// New artifact's Import, in the same ticketed parts as the deck export.
// The declared size is checked first, so an oversized file is refused before any bytes travel.
export function registerSheetImport(server: PluginServerContext) {
  const uploads = new Map<string, Upload>();
  function discard(ticket: string) {
    clearTimeout(uploads.get(ticket)?.expiry);
    uploads.delete(ticket);
  }
  server.handle(importSheet, async (input, { paseo }) => {
    try {
      if (input.action === "start") {
        const { workspaceId, name, size } = input;
        const csv = importKind(name);
        if (!size) throw new SpreadsheetError("This file is empty. Choose another file.");
        if (size > (csv ? sheetLimit : uploadLimit))
          throw csv ? tooLarge(name) : new SpreadsheetError(uploadTooLarge);
        const workspace = paseo.workspaces.ref(workspaceId);
        if (!(await workspace.refresh()) || !workspace.directory || workspace.current()?.archivingAt)
          throw new SpreadsheetError("Workspace unavailable. Reopen the workspace and retry.");
        if (uploads.size >= 4)
          throw new SpreadsheetError("Other imports are in progress. Retry in a few minutes.");
        const ticket = randomUUID();
        uploads.set(ticket, {
          root: workspace.directory,
          project: workspace.projectId ?? workspace.directory,
          name,
          size,
          parts: [],
          offset: 0,
          bytes: 0,
          expiry: setTimeout(() => discard(ticket), 120000),
        });
        return { status: "ready" as const, ticket };
      }
      const { ticket } = input;
      const upload = uploads.get(ticket);
      if (!upload) throw new SpreadsheetError("Upload expired. Retry the import.");
      if (input.action === "cancel") {
        discard(ticket);
        return { status: "ok" as const };
      }
      const { offset, data, last } = input;
      if (offset !== upload.offset || data.length % 4 || (!last && data.endsWith("=")))
        throw new SpreadsheetError("Upload out of order. Retry the import.");
      const chunk = Buffer.from(data, "base64");
      if (chunk.toString("base64") !== data)
        throw new SpreadsheetError("Upload damaged. Retry the import.");
      const bytes = upload.bytes + chunk.length;
      if (bytes > upload.size || (last && bytes !== upload.size))
        throw new SpreadsheetError("The file changed while uploading. Choose it again and retry.");
      clearTimeout(upload.expiry);
      upload.expiry = setTimeout(() => discard(ticket), 120000);
      upload.parts.push(chunk);
      upload.bytes = bytes;
      upload.offset += data.length;
      if (!last) return { status: "ok" as const };
      discard(ticket);
      const { key, title, warnings } = await importBytes(
        upload.root,
        upload.project,
        upload.name,
        Buffer.concat(upload.parts),
      );
      return { status: "imported" as const, key, title, warnings };
    } catch (error) {
      if ("ticket" in input) discard(input.ticket);
      const known = error instanceof SpreadsheetError || error instanceof NewerArtifacts;
      if (!known) console.error("Artifacts spreadsheet import failed", error);
      return {
        status: "failed" as const,
        message: known
          ? error.message
          : "Couldn’t import this file. Check the workspace is writable, then retry.",
      };
    }
  });
  return () => {
    for (const ticket of uploads.keys()) discard(ticket);
  };
}
