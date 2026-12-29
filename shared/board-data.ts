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
// What a still of this page shows can depend on the saved data.
export const usesData = (html: string) => html.includes("boardData");
export const dataHash = z.string().regex(/^[0-9a-f]{64}$/);
// `before` and `after` identify the data around the request. The page only gets `value` or `error`,
// and shows `error` as it is, so that never holds a path.
const reply = z.union([
  z.strictObject({ value: z.string(), before: dataHash, after: dataHash }),
  z.strictObject({ error: z.string() }),
]);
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
// For the person, from the studio. A page can't send this.
export const clearData = defineRpc({
  name: "artifacts.board.clear",
  input: z.strictObject({ workspaceId: z.string().min(1), key: z.string().min(1) }),
  output: z.strictObject({ error: z.string().optional() }),
});
