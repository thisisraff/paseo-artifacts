import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { slugSchema } from "./design";
import { archivedItem } from "./library";

// Limits for one design's saved data, shared by its boards.
export const dataLimit = 256 * 1024;
export const keyLimit = 1000;
const key = z.string().regex(/^(?!__proto__$)[^\p{Cc}]{1,128}$/u);
// Values cross as JSON text, so a page can't send anything JSON can't store.
export const dataRequest = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("get"), key }),
  z.strictObject({ op: z.literal("set"), key, value: z.string().max(dataLimit) }),
  z.strictObject({ op: z.literal("delete"), key }),
  z.strictObject({ op: z.literal("list") }),
]);
export type DataRequest = z.infer<typeof dataRequest>;
// The page shows `error` as it is, so it never holds a path.
const reply = z.union([z.strictObject({ value: z.string() }), z.strictObject({ error: z.string() })]);
export type DataReply = z.infer<typeof reply>;
export const boardData = defineRpc({
  name: "artifacts.board.data",
  input: z.strictObject({
    source: z.union([
      z.strictObject({ workspaceId: z.string().min(1), key: z.string().min(1) }),
      z.strictObject({ archive: archivedItem }),
    ]),
    board: slugSchema,
    request: dataRequest,
  }),
  output: reply,
});
