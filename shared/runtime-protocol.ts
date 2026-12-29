// Adapted from paseo-design-canvas 0.5.0, Copyright (c) 2026 961853266hyt. See LICENSE.canvas.
import { generatedDescriptor, type Descriptor } from "./feedback";
import { z } from "zod";
import { slugSchema, type Artboard } from "./design";

export const elementSchema = z.object({
  element: z.string().min(1).max(120),
  tag: z.string(),
  descriptor: generatedDescriptor.optional(),
  depth: z.number(),
  left: z.number(),
  top: z.number(),
  width: z.number(),
  height: z.number(),
  x: z.number(),
  y: z.number(),
  text: z.string().nullable(),
  reason: z.string(),
});
export type ElementInfo = z.infer<typeof elementSchema>;
const base = { board: slugSchema };
export const fromRuntimeSchema = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("navigate"), element: z.string().min(1).max(120) }).strict(),
  z.object({ ...base, type: z.literal("geometry"), elements: z.array(elementSchema).max(3000), frame: z.number().optional(), content: z.number().optional() }),
  z.object({ ...base, type: z.literal("exit") }).strict(),
  z
    .object({ ...base, type: z.literal("wheel"), deltaY: z.number(), x: z.number(), y: z.number() })
    .strict(),
]);
type Target = Pick<Artboard, "id" | "links"> & Partial<Pick<Artboard, "mode">> & { html: string | null; error: string | null };
// Unknown messages are ignored. A valid link without a readable destination is actionable.
export function destination(message: unknown, active: Target, boards: Target[]) {
  const event = fromRuntimeSchema.safeParse(message).data;
  if (event?.type !== "navigate" || event.board !== active.id || active.error) return;
  const link = active.links.find((l) => l.element === event.element);
  if (!link) return;
  const board = boards.find((b) => b.id === link.to);
  // An App has no HTML here, and its own view explains an error.
  return board && (board.mode === "component" || (board.html && !board.error)) ? board.id : null;
}

// A path breaks ties between repeated labels. Never attach a removed label
// to a different item just because it inherited the same child index.
type Block = { element: string; descriptor?: Descriptor };
export function resolveTarget<T extends Block>(elements: T[], target: Block): T | undefined {
  const d = target.descriptor;
  if (!d) return elements.find((e) => !e.descriptor && e.element === target.element);
  if (d.renderedId) return elements.find((e) => e.descriptor?.renderedId === d.renderedId);
  const matches = elements.filter(
    ({ descriptor: x }) =>
      x &&
      !x.renderedId &&
      x.ancestor === d.ancestor &&
      x.tag === d.tag &&
      x.role === d.role &&
      x.text === d.text,
  );
  if (matches.length === 1 && d.text) return matches[0];
  return matches.find((e) => e.descriptor!.path.join(".") === d.path.join("."));
}
