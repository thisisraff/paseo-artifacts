import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { boardIndex } from "./slides";
import { source } from "./library";
import { snapshot } from "./poster";

export const inspectVersion = defineRpc({
  name: "artifacts.gallery.preview",
  input: z.strictObject({
    source,
    previous: z.boolean(),
    board: boardIndex,
  }),
  output: z.object({
    summary: z.string(),
    at: z.number().optional(),
    compare: z.boolean(),
    labels: z.array(z.string()).optional(),
    capture: snapshot.nullable().optional(),
    markdown: z.string().optional(),
    agent: z.string().optional(),
    agentId: z.string().optional(),
    reason: z.string().optional(),
  }),
});
