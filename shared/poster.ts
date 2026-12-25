import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const posterLimit = 256_000;
const size = z.number().int().min(1).max(8192);
export const snapshot = z.strictObject({
  html: z.string().min(1).max(posterLimit),
  width: size,
  height: size,
});
export type Snapshot = z.infer<typeof snapshot>;
export const captureMessage = snapshot.extend({
  type: z.literal("artifact-poster"),
  instance: z.string().min(1).max(64),
  // The last data reply the page had when it was captured. Empty HTML means it was too large.
  seen: z.number(),
  html: z.string().max(posterLimit),
});
const address = z.strictObject({
  workspaceId: z.string().min(1),
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,95}$/),
  board: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
});
export type PosterAddress = z.infer<typeof address>;
export const posterChanged = defineSubscription({
  name: "artifacts.poster.changed",
  input: address,
  event: z.literal(true),
});
export const readPoster = defineRpc({
  name: "artifacts.poster",
  input: address.extend({
    sourceRevision: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  }),
  output: snapshot.nullable(),
});
export const savePoster = defineRpc({
  name: "artifacts.poster.save",
  input: address.extend({
    ...snapshot.shape,
    sourceRevision: z.string().regex(/^[0-9a-f]{64}$/),
    // The saved data a boardData page showed.
    state: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  }),
  output: z.boolean(),
});
