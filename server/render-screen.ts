import { z } from "zod";
import { screenSchema } from "../shared/design";
import { notesLimit } from "../shared/slides";

export const renderScreen = screenSchema.extend({
  notes: z
    .string()
    .max(notesLimit)
    .optional()
    .describe("Plain speaker notes for a new deck slide only."),
});
