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
    z.object({ png: z.string(), width: z.number(), height: z.number(), title: z.string() }),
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

const lines = (text: string, first: string, rest: string) =>
  text.replace(/^(?=[^\n])/gm, (_, at: number) => (at ? rest : first));

// Split where a preview draws a picture. Text between pictures stays together. A picture ends the
// list item or quote it is in, and what follows continues below it with its own numbers.
function split(tokens: Token[]): Part[] {
  const parts: Part[] = [];
  const add = (part: Part) => {
    const last = parts.at(-1);
    if (last && !last.picture && !part.picture) last.text += part.text;
    else if (part.picture || part.text.trim()) parts.push(part);
  };
  for (const token of tokens as MarkedToken[]) {
    const kind = pictureKind(token);
    if (kind) add({ text: token.raw, picture: { kind, source: (token as Tokens.Code).text } });
    else if (token.type === "def") continue;
    else if (token.type === "blockquote" && blocks([token]).length)
      for (const part of split(token.tokens))
        add(part.picture ? part : { text: lines(part.text, "> ", "> ") + "\n\n" });
    else if (token.type === "list" && blocks([token]).length)
      for (const item of token.items) {
        const [marker] = /^\s*(?:[-*+]|\d+[.)])[ \t]*/.exec(item.raw) ?? [""];
        if (!blocks([item]).length) add({ text: item.raw.trimEnd() + "\n" });
        else
          split(item.tokens).forEach((part, i) => {
            if (part.picture) {
              if (!i) add({ text: marker.trimEnd() + "\n" });
              add(part);
            } else if (i) add({ text: part.text.trimEnd() + "\n\n" });
            else add({ text: lines(part.text, marker, " ".repeat(marker.length)) + "\n" });
          });
      }
    else add({ text: token.raw });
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
  const size = /^\s*[\d.]+(?:px)?\s*$/.test(value ?? "") ? parseFloat(value!) : 0;
  return size > 0 && size < 100_000 ? size : undefined;
};
const perInch: Record<string, number> = { in: 1, cm: 2.54, mm: 25.4, q: 101.6, pt: 72, pc: 6 };
const length = (value?: string) => {
  const [, size, unit] = /^\s*([\d.]+)(in|cm|mm|q|pt|pc)\s*$/i.exec(value ?? "") ?? [];
  return positive(unit ? String((parseFloat(size) / perInch[unit.toLowerCase()]) * 96) : value);
};

// A renderer needs sized XML, so supply what markup written for HTML leaves out.
export function svgImage(source: string) {
  // This can't be interrupted, so every step reads the source once, whatever it holds.
  const start = source.search(/<svg[\s/>]/);
  if (start < 0) return null;
  const root = /^<svg(?:[^>"']|"[^"]*"|'[^']*')*>/.exec(source.slice(start, start + 20_000))?.[0];
  if (!root) return null;
  const box = attribute(root, "viewBox")?.trim().split(/[\s,]+/) ?? [];
  const [w, h] = [positive(box[2]), positive(box[3])];
  const ratio = w && h ? w / h : 2;
  const [givenWidth, givenHeight] = [length(attribute(root, "width")), length(attribute(root, "height"))];
  const width = givenWidth ?? (givenHeight ? givenHeight * ratio : w && h ? w : 300);
  const height = givenHeight ?? width / ratio;
  const names =
    (/\sxmlns\s*=/.test(root) ? "" : ' xmlns="http://www.w3.org/2000/svg"') +
    (/\sxmlns:xlink\s*=/.test(root) ? "" : ' xmlns:xlink="http://www.w3.org/1999/xlink"');
  const rest = root.slice(4).replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*')/g, "");
  const svg = `<svg${names} width="${width}" height="${height}"${rest}` + source.slice(start + root.length);
  // Still escaped, as in the source.
  const [, title = ""] = /^[^>]*>([^<]*)</.exec(source.split(/<title(?=[\s>])/, 2)[1] ?? "") ?? [];
  return { svg, width, height, title: title.trim() };
}
