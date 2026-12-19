import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
const hit = z.object({
  artifactId: z.string(),
  field: z.enum(["Title", "Text", "Notes", "Brief", "Chat", "Change"]),
  snippet: z.string(),
});
export type Hit = z.infer<typeof hit>;
export const searchGallery = defineRpc({
  name: "artifacts.gallery.search",
  input: z.strictObject({
    query: z.string().trim().min(1).max(256),
    workspaceId: z.string().min(1).optional(),
  }),
  output: z.array(hit),
});
