import { defineRpc } from "@getpaseo/plugin";
import { marked, type MarkedToken, type Token, type Tokens } from "marked";
import { z } from "zod";

// A document shows this many different pictures, in Preview and in Word.
export const pictureLimit = 100;
export type Picture = { kind: "mermaid" | "svg"; source: string };
// Draws or refuses one picture. The ID ties together the pictures of one document.
export const drawPicture = defineRpc({
  name: "artifacts.document.picture",
  input: z.strictObject({ document: z.string(), kind: z.enum(["mermaid", "svg"]), source: z.string() }),
  output: z.union([
    // minWidth: the narrowest Preview shows it. Below that it scrolls.
    z.object({ png: z.string(), width: z.number(), height: z.number(), minWidth: z.number(), title: z.string() }),
    // again: the document ran out of time, so asking again may draw it.
    z.object({ reason: z.string(), again: z.boolean().optional() }),
  ]),
});
// Both sides work it out from the text, so they agree without sending it.
export function documentId(markdown: string) {
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (let i = 0; i < markdown.length; i++) {
    a = Math.imul(a ^ markdown.charCodeAt(i), 2654435761);
    b = Math.imul(b ^ markdown.charCodeAt(i), 1597334677);
  }
  return [markdown.length, a >>> 0, b >>> 0].join("-");
}

export function pictureKind(token: Token) {
  if (token.type !== "code") return undefined;
  return /^(mermaid|svg)(?:\s|$)/i.exec(token.lang ?? "")?.[1].toLowerCase() as
    | "mermaid"
    | "svg"
    | undefined;
}

const lex = (markdown: string) => marked.lexer(markdown.replace(/^\uFEFF/, ""), { gfm: true });
function blocks(tokens: Token[]) {
  const found = new Map<string, "mermaid" | "svg">();
  marked.walkTokens(tokens as Parameters<typeof marked.walkTokens>[0], (token) => {
    const kind = pictureKind(token);
    if (kind) found.set((token as { text: string }).text, kind);
  });
  return [...found].map(([source, kind]) => ({ source, kind }));
}
const mayHavePictures = (markdown: string) => /(?:`{3}|~{3})[ \t]*(?:mermaid|svg)/i.test(markdown);
export const pictureBlocks = (markdown: string) =>
  mayHavePictures(markdown) ? blocks(lex(markdown)).slice(0, pictureLimit) : [];

export type Part = { text: string; picture?: Picture; over?: boolean };

// Split where a preview draws a picture. Text between pictures stays together. A picture ends the
// list item or quote it is in, and what follows continues below it with its own numbers.
function split(tokens: Token[]): Part[] {
  const parts: Part[] = [];
  // The last piece ends in a nested list, which a later item or list outside it would join.
  let nested = false;
  const add = (part: Part, list = false) => {
    const last = parts.at(-1);
    if (last && !last.picture && !part.picture && !(list && nested)) last.text += part.text;
    else if (part.picture || part.text.trim()) parts.push(part);
    if (part.picture || part.text.trim()) nested = false;
  };
  for (const token of tokens as MarkedToken[]) {
    const kind = pictureKind(token);
    if (kind) add({ text: token.raw, picture: { kind, source: (token as Tokens.Code).text } });
    else if (token.type === "def") {
      // Its links are defined at the end of each piece. Here an empty one keeps the lists around it apart.
      if (parts.length && !parts.at(-1)!.picture) add({ text: "\n[//]: #\n\n" });
    }
    else if (token.type === "blockquote" && blocks([token]).length)
      split(token.tokens).forEach((part, i) => {
        // Blank lines are quoted too, or each would start another quote and another list.
        const text = part.text.trimEnd().replace(/^/gm, "> ") + "\n\n";
        if (part.picture || i) parts.push(part.picture ? part : { text });
        else add({ text });
      });
    else if (token.type === "list" && blocks([token]).length)
      token.items.forEach((item, at) => {
        // A renderer numbers only from the first item of a piece, so write the number each item has.
        const [, sign = "-"] = /^\s*\d*([-*+.)])/.exec(item.raw) ?? [];
        // As far in as the list, or what follows it as far in would become part of its last item.
        const marker = /^ */.exec(token.raw)![0] + (token.ordered ? Number(token.start) + at : "") + sign + " ";
        const write = (text: string) =>
          add({ text: (marker + text.replace(/\n(?=[^\n])/g, "\n" + " ".repeat(marker.length))).trimEnd() + "\n" }, true);
        if (!blocks([item]).length) return write(item.tokens.map((t) => t.raw).join(""));
        split(item.tokens).forEach((part, i) => {
          // Right under text, an empty first item would be read as that text, or make it a heading.
          if (!i) write(!part.picture ? part.text : !at && parts.length ? "&nbsp;" : "");
          if (part.picture) parts.push(part);
          else if (i) parts.push({ text: part.text.trimEnd() + "\n\n" });
        });
        nested = item.tokens.filter((t) => t.type !== "space" && t.type !== "def").at(-1)?.type === "list";
      });
    else add({ text: token.raw }, token.type === "list");
  }
  return parts;
}

export function documentParts(markdown: string): Part[] {
  if (!mayHavePictures(markdown)) return [{ text: markdown }];
  const tokens = lex(markdown);
  const parts = split(tokens);
  const over = new Set(blocks(tokens).slice(pictureLimit).map((picture) => picture.source));
  for (const part of parts) if (part.picture && over.has(part.picture.source)) part.over = true;
  // A link can be defined in another piece.
  const definitions = tokens.filter((t) => t.type === "def").map((t) => t.raw.trim()).join("\n");
  if (definitions)
    for (const part of parts)
      if (!part.picture) part.text = part.text.trimEnd() + "\n\n" + definitions;
  return parts;
}

const attribute = (tag: string, name: string) =>
  new RegExp("\\s" + name + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')").exec(tag)?.slice(1).find((v) => v !== undefined);
const positive = (value?: string) => {
  const size = /^\s*[\d.]+(?:e[-+]?\d+)?(?:px)?\s*$/i.test(value ?? "") ? parseFloat(value!) : 0;
  return size > 0 && size < 100_000 ? size : undefined;
};
const perInch: Record<string, number> = { in: 1, cm: 2.54, mm: 25.4, q: 101.6, pt: 72, pc: 6 };
const length = (value?: string) => {
  const [, size, unit] = /^\s*([\d.]+(?:e[-+]?\d+)?)(in|cm|mm|q|pt|pc)\s*$/i.exec(value ?? "") ?? [];
  return positive(unit ? String((parseFloat(size) / perInch[unit.toLowerCase()]) * 96) : value);
};

// A renderer needs sized XML, so supply what markup written for HTML leaves out. css: the sizes its
// CSS gives the whole picture, which replace those of the attributes.
export function svgImage(source: string, css: { width?: string; height?: string } = {}) {
  // This can't be interrupted, so every step reads the source once, whatever it holds.
  const start = source.search(/<svg[\s/>]/);
  if (start < 0) return null;
  const root = /^<svg(?:[^>"']|"[^"]*"|'[^']*')*>/.exec(source.slice(start, start + 20_000))?.[0];
  if (!root) return null;
  const box = attribute(root, "viewBox")?.trim().split(/[\s,]+/) ?? [];
  const [w, h] = [positive(box[2]), positive(box[3])];
  const ratio = w && h ? w / h : 2;
  const [givenWidth, givenHeight] = (["width", "height"] as const).map((name) => length(css[name]) ?? length(attribute(root, name)));
  // Without a viewBox, one side says nothing about the other.
  const width = givenWidth ?? (w && h ? (givenHeight ? givenHeight * ratio : w) : 300);
  const height = givenHeight ?? (w && h ? width / ratio : 150);
  // Only a viewBox shows everything whatever the size, so without one, name a size that can't be read.
  let [size, unread] = [w && h ? undefined : "", undefined as string | undefined];
  for (const name of ["width", "height"] as const) {
    const value = (css[name] ?? attribute(root, name))?.trim();
    if (value === undefined || length(value)) continue;
    const label = css[name] ? `CSS ${name}: ${value.slice(0, 20)}` : `${name}="${value.slice(0, 20)}"`;
    // Nothing shows at this size, even with a viewBox.
    if (/^(?:-[\d.]+|0+\.?0*|\.0+)(?:[a-z]+|%)?$/i.test(value)) unread ??= label;
    else if (size === undefined) continue;
    // A percentage is of a page that isn't known, and a browser skips what isn't a length.
    else if (css[name] || /^[\d.]+(?:e[-+]?\d+)?[a-z]+$|\(/i.test(value)) unread ??= label + " without a viewBox";
    else size ||= label;
  }
  const names =
    (/\sxmlns\s*=/.test(root) ? "" : ' xmlns="http://www.w3.org/2000/svg"') +
    (/\sxmlns:xlink\s*=/.test(root) ? "" : ' xmlns:xlink="http://www.w3.org/1999/xlink"');
  const rest = root.slice(4).replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*')/g, "");
  const svg = `<svg${names} width="${width}" height="${height}"${rest}` + source.slice(start + root.length);
  // Still escaped, as in the source.
  const [, title = ""] = /^[^>]*>([^<]*)</.exec(source.split(/<title(?=[\s>])/, 2)[1] ?? "") ?? [];
  // root: the attributes the source gives the picture as a whole, for the rules that read them.
  return { svg, width, height, size, unread, root: root.slice(4, -1), title: title.trim() };
}
