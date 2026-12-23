import { PluginAttachmentItemSchema, defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Agent metadata naming the document an Ask asked this chat to revise.
export const documentRequest = "paseo-artifacts.document-request";
// Word exports sit beside the Markdown; the RPC returns just the file name.
export const wordPath = (file: string) => "artifacts/documents/" + file;

// One ordinary filename, never an absolute path or a nested resource.
export const documentName = z
  .string()
  .max(255)
  .regex(/^[^.\\/:\p{Cc}][^\\/:\p{Cc}]*\.md$/iu);
export const readDocument = defineRpc({
  name: "artifacts.document",
  input: z.object({ workspaceId: z.string().min(1), key: documentName }).strict(),
  output: z.object({
    key: documentName,
    revision: z.string().nullable(),
    markdown: z.string().nullable(),
    title: z.string(),
    status: z.enum(["working", "approval", "failed", "ready"]),
    error: z.string().nullable(),
    agentId: z.string().optional(),
    undo: z.boolean().default(false),
    redo: z.boolean().default(false),
    changeSource: z.enum(["agent", "disk", "studio"]).optional(),
  }),
});

export const saveDocument = defineRpc({
  name: "artifacts.document.save",
  input: z
    .object({
      workspaceId: z.string().min(1),
      key: documentName,
      base: z.string().regex(/^[a-f0-9]{64}$/),
      markdown: z.string(),
    })
    .strict(),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("saved"), revision: z.string() }),
    z.object({ status: z.enum(["failed", "conflict"]), message: z.string() }),
  ]),
});

const current = {
  workspaceId: z.string().min(1),
  key: documentName,
  base: z.string().regex(/^[a-f0-9]{64}$/),
};
export const exportDocument = defineRpc({
  name: "artifacts.document.export",
  input: z
    .object({
      ...current,
      // Mermaid and SVG blocks as the client drew them, found by their text. Width is on the page.
      pictures: z
        .array(z.strictObject({ source: z.string(), png: z.base64(), width: z.number().positive() }))
        .default([]),
    })
    .strict(),
  output: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("exported"),
      file: z.string().regex(/^[^\\/:\p{Cc}]+\.docx$/u),
      warnings: z.array(z.string()),
    }),
    z.object({ status: z.literal("failed"), message: z.string() }),
  ]),
});
export const reconcileDocument = defineRpc({
  name: "artifacts.document.reconcile",
  input: z.discriminatedUnion("action", [
    z.object({ ...current, action: z.enum(["keep", "take"]), markdown: z.string() }).strict(),
    z.object({ ...current, action: z.enum(["undo", "redo"]) }).strict(),
  ]),
  output: saveDocument.output,
});
export const askDocument = defineRpc({
  name: "artifacts.document.ask",
  input: z.object({
    ...current,
    agentId: z.string().min(1),
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
  }),
  output: PluginAttachmentItemSchema,
});
