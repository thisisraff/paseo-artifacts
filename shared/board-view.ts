import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { controlsSchema, slugSchema } from "./design";
import { boardIndex } from "./slides";
import { pinSchema } from "./feedback";
import { poster } from "./poster";

// Set when the phone lays the board out as a page that scrolls itself. Slides and fixed boards have none.
export const readerPage = z.object({ deviceWidth: z.boolean() }).optional();

export const readerComments = z.object({
  revision: z.string(),
  board: slugSchema,
  owner: z.string().optional(),
  status: z.enum(["interrupted","working","ready"]).optional(),
  generationAgentId: z.string().optional(),
  pins: z.array(pinSchema),
  sourceIds: z.array(z.string()).optional(),
  app: z.boolean(),
});
export type ReaderComments = z.infer<typeof readerComments>;
export const viewPage = z.object({
  labels: z.array(z.string()),
  comments: readerComments.optional(),
  // Static source can exceed the smaller poster capture budget.
  capture: poster.extend({ html: z.string().max(512_000) }).nullable(),
  interactive: z.boolean(),
  deck: z.boolean().optional(),
  // The interactive board to watch for a new still or source.
  board: slugSchema.optional(),
  // When an older still was saved. A still of the current page has none.
  staleSavedAt: z.number().int().optional(),
  page: readerPage,
  controls: controlsSchema.optional(),
});
export const viewBoard = defineRpc({
  name: "artifacts.board.view",
  input: z.strictObject({
    workspaceId: z.string().min(1),
    key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,95}$/),
    index: boardIndex,
    comments: z.boolean().optional(),
  }),
  output: viewPage,
});
