import { z } from "zod";
import { anchor, selection } from "./feedback";

// What scripts/app-inspect.mjs posts from an App's frame. An App can forge these, so they only
// place markers and open an empty pin.
const element = selection.shape.element;
const block = z.object({
  element,
  tag: z.string().max(64),
  left: z.number(),
  top: z.number(),
  width: z.number(),
  height: z.number(),
});
export type AppBlock = z.infer<typeof block>;
export const fromApp = z.discriminatedUnion("type", [
  z.object({ type: z.literal("app-blocks"), blocks: z.array(block).max(500) }),
  z.object({ type: z.literal("app-hover"), element: element.nullable() }),
  anchor.pick({ u: true, v: true }).extend({ type: z.literal("app-pick"), element: element.nullable(), seen: z.string().max(180) }),
  z.object({ type: z.literal("app-exit") }),
]);
