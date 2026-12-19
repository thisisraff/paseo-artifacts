import { z } from "zod";
import { slugSchema } from "../shared/design";
import { BoardValidationError } from "./board";
import { sourceElement } from "./html-patch";

// Paseo's JSON body parser counts UTF-8 bytes, including escapes. Leave room
// for the tool name, request ID and other framing supplied by the MCP client.
export const argumentBudget = 102400 - 1024;
export const sizeAdvice =
  "Too large for one MCP call. Use paseo_artifacts_patch with small operations on an existing board. For a new board, render a smaller complete screen first.";
export const argumentBytes = (input: unknown) => Buffer.byteLength(JSON.stringify(input));
export const elementId = z.string().min(1).max(120);
// An agent may pass the whole brief. The MCP argument budget still applies.
export const designHint = z.string().trim().min(1);
export const patchInput = z
  .object({
    design: designHint.describe(
      "Design named by the user, exactly. If unnamed, use the key from read. Never substitute the attached design for a different requested design.",
    ),
    id: slugSchema,
    baseRevision: z.string().regex(/^[a-f0-9]{64}$/),
    ops: z
      .array(
        z.union([
          z.strictObject({ element: elementId, outerHTML: z.string().min(1) }),
          z.strictObject({ find: z.string().min(1), replace: z.string() }),
        ]),
      )
      .min(1)
      .max(32),
  })
  .strict();
export type BoardPatch = z.infer<typeof patchInput>;

export function elementRange(html: string, id: string) {
  const loc = sourceElement(html, id)?.sourceCodeLocation;
  if (!loc?.startTag)
    throw new BoardValidationError(
      "No source element with this data-art-id. For generated content, read with find set to the visible text and patch the generating code.",
    );
  return loc;
}

// Source offsets preserve quoting, whitespace, and script bodies outside the edit.
export function applyOps(before: string, ops: BoardPatch["ops"]) {
  let html = before;
  for (const [index, op] of ops.entries()) {
    if ("element" in op) {
      const { startOffset, endOffset } = elementRange(html, op.element);
      html = html.slice(0, startOffset) + op.outerHTML + html.slice(endOffset);
    } else {
      const at = html.indexOf(op.find);
      if (at < 0 || html.indexOf(op.find, at + 1) >= 0)
        throw new BoardValidationError(
          "Operation " +
            (index + 1) +
            (at < 0 ? " has no match." : " matches more than once.") +
            " Read with find and include enough surrounding source for exactly one match.",
        );
      html = html.slice(0, at) + op.replace + html.slice(at + op.find.length);
    }
  }
  if (html === before)
    throw new BoardValidationError(
      "Nothing changed. Check the source and replacement before retrying.",
    );
  return html;
}

export function excerpts(html: string, find: string) {
  const matches: string[] = [];
  for (let at = html.indexOf(find); at >= 0; at = html.indexOf(find, at + 1)) {
    if (matches.length === 5) return { matches, truncated: true };
    matches.push(html.slice(Math.max(0, at - 120), at + find.length + 120));
  }
  return { matches, truncated: false };
}
