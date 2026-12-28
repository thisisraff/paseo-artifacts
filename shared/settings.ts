import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

// Host scope: agents run on the host, whichever device the person changed it from.
export const creating = defineSettings({
  id: "creating",
  scope: "host",
  version: 1,
  schema: z.object({ automatic: z.boolean().default(true), pill: z.boolean().default(false) }),
});
