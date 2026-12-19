import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { formatSchema } from "./library";
export const personalId = z.union([z.string().uuid(), z.string().regex(/^[a-f0-9]{64}$/)]);
export const starArtifact = defineRpc({
  name: "artifacts.gallery.star",
  input: z.strictObject({ artifactId: personalId, starred: z.boolean() }),
  output: z.literal(true),
});
export const openedArtifact = defineRpc({
  name: "artifacts.gallery.opened",
  input: z.strictObject({
    workspaceId: z.string().min(1),
    type: formatSchema,
    key: z.string().min(1),
  }),
  output: z.literal(true),
});
