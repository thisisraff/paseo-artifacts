// Adapted from paseo-design-canvas 0.5.0, Copyright (c) 2026 961853266hyt. See LICENSE.canvas.
import { slideChange } from "./slides";
import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";
import { coordinate, slugSchema, controlsSchema } from "./design";
const target = { board: slugSchema, element: z.string().min(1).max(120) };
export const editSchema = z.discriminatedUnion("kind", [
  z.object({ ...target, kind: z.literal("move"), x: coordinate, y: coordinate }),
  z.object({
    ...target,
    kind: z.literal("text"),
    text: z.string().max(20000),
    base: z.string().optional(),
  }),
  z.object({
    kind: z.literal("controls"),
    values: controlsSchema,
    base: controlsSchema.optional(),
  }),
  z.object({ kind: z.literal("slide"), board: slugSchema, change: slideChange }),
  z.object({ kind: z.enum(["undo", "redo"]) }),
]);
export type Edit = z.infer<typeof editSchema>;
export const editDesign = defineRpc({
  name: "artifacts.edit",
  input: z.object({
    workspaceId: z.string().min(1),
    key: z.string(),
    revision: z.string(),
    edit: editSchema,
  }),
  output: z.object({ status: z.enum(["saved", "conflict", "failed"]), message: z.string() }),
});
