// Adapted from paseo-design-canvas 0.5.0, Copyright (c) 2026 961853266hyt. See LICENSE.canvas.
import { notesLimit, sizeError, slideLimit } from "./slides";
import { pinSchema } from "./feedback";
import { z } from "zod";

export const slugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
export const coordinate = z.number().int().min(-1_000_000).max(1_000_000);
export const linkLimit = 256;
export const linkSchema = z
  .object({ element: z.string().min(1).max(120), to: slugSchema })
  .strict();
export const screenSchema = z.object({
  mode: z
    .enum(["static", "interactive", "component"])
    .optional()
    .describe(
      "Static by default. Only opt into interactive for an explicitly requested self-contained JavaScript prototype, or a page that must remember what a person enters. Use component only for an App, with source instead of html.",
    ),
  id: slugSchema,
  title: z.string().trim().min(1).max(120),
  width: z.number().int().min(160).max(4096),
  height: z.number().int().min(120).max(8192),
  group: z.string().trim().min(1).max(120).optional(),
});
export const artboardSchema = z
  .looseObject({
    ...screenSchema.shape,
    title: screenSchema.shape.title.optional(),
    notes: z.string().max(notesLimit).optional(),
    file: z.string().regex(/^[a-z0-9][a-z0-9_-]*\.(?:html|tsx)$/),
    sourceRevision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    x: coordinate.optional(),
    y: coordinate.optional(),
    links: z.array(linkSchema).max(linkLimit).default([]),
  })
  .refine((b) => (b.x === undefined) === (b.y === undefined), "Supply both position coordinates")
  .refine((b) => (b.mode === "component") === b.file.endsWith(".tsx"), "An App's source is a .tsx file");
// Boards that run code. Their file is never shown as a page; the Library uses a saved still.
export const runs = (mode: z.infer<typeof screenSchema>["mode"]) =>
  mode === "interactive" || mode === "component";
export const controlsSchema = z.object({
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  spacing: z.number().int().min(0).max(96),
});
export type Controls = z.infer<typeof controlsSchema>;
export const manifestSchema = z
  .looseObject({
    title: z.string().trim().min(1).max(200),
    owner: z.string().optional(),
    pins: z.array(pinSchema).optional(),
    nextPin: z.number().int().positive().optional(),
    generating: z.boolean().optional(),
    artifactId: z.string().uuid().optional(),
    controls: controlsSchema.optional(),
    kind: z.literal("deck").optional(),
    // How many slides a deck should end up with, while some are still missing.
    planned: z.number().int().min(1).max(slideLimit).optional(),
    boards: z.array(artboardSchema).min(1).max(slideLimit),
  })
  .superRefine(({ boards, kind }, ctx) => {
    if (!kind && boards.length > 24)
      ctx.addIssue({ code: "custom", path: ["boards"], message: "Use at most 24 boards." });
    if (kind === "deck")
      boards.forEach((board, index) => {
        const message = sizeError(board, boards[0]);
        if (message) ctx.addIssue({ code: "custom", path: ["boards", index], message });
      });
    const ids = new Set<string>(),
      files = new Set<string>();
    boards.forEach(({ id, file, links }, i) => {
      if (ids.has(id) || files.has(file))
        ctx.addIssue({
          code: "custom",
          path: ["boards", i],
          message: "Duplicate artboard id or file",
        });
      if (new Set(links.map((link) => link.element)).size !== links.length)
        ctx.addIssue({ code: "custom", path: ["boards", i, "links"], message: "Ambiguous link" });
      ids.add(id);
      files.add(file);
    });
  });
export type Manifest = z.infer<typeof manifestSchema>;
export type Artboard = z.infer<typeof artboardSchema>;
export type Rect = { x: number; y: number; width: number; height: number };
