import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { controlsSchema } from "./design";
import { boardIndex } from "./slides";
import { poster } from "./poster";

// Static source can exceed the smaller poster capture budget.
export const viewPage = z.object({
  labels: z.array(z.string()),
  capture: poster.extend({ html: z.string().max(512_000) }).nullable(),
  interactive: z.boolean(),
  controls: controlsSchema.optional(),
});
export const viewBoard = defineRpc({
  name: "artifacts.board.view",
  input: z.strictObject({
    workspaceId: z.string().min(1),
    key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,95}$/),
    index: boardIndex,
  }),
  output: viewPage,
});
