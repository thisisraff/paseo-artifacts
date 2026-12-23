import { defineRpc } from "@getpaseo/plugin";
import { marked, type MarkedToken, type Token, type Tokens } from "marked";
import { z } from "zod";

export const diagramLimit = 100;
// Draws or refuses each Mermaid source on its own, in order.
export const drawDiagrams = defineRpc({
  name: "artifacts.document.diagrams",
  input: z.strictObject({ sources: z.array(z.string()).max(diagramLimit) }),
  output: z.array(z.union([z.object({ svg: z.string() }), z.object({ error: z.string() })])),
});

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
  mayHavePictures(markdown) ? blocks(lex(markdown)) : [];

type Picture = { kind: "mermaid" | "svg"; source: string };
export type Part = { text: string; picture?: Picture };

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
  // Each picture is a frame of its own, so a document can't ask for thousands.
  if (blocks(tokens).length > diagramLimit) return [{ text: markdown }];
  const parts = split(tokens);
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

// As an image an SVG runs no scripts or handlers and loads nothing, so its markup needs no
// filtering. An image has to be sized XML, so supply what markup written for HTML leaves out.
export function svgImage(source: string) {
  // Runs in Paseo's own page, so every step reads the source once, whatever it holds.
  const start = source.search(/<svg[\s/>]/);
  if (start < 0) return null;
  const root = /^<svg(?:[^>"']|"[^"]*"|'[^']*')*>/.exec(source.slice(start, start + 20_000))?.[0];
  if (!root) return null;
  const box = attribute(root, "viewBox")?.trim().split(/[\s,]+/) ?? [];
  const [w, h] = [positive(box[2]), positive(box[3])];
  const ratio = w && h ? w / h : 2;
  const [givenWidth, givenHeight] = [positive(attribute(root, "width")), positive(attribute(root, "height"))];
  const width = givenWidth ?? (givenHeight ? givenHeight * ratio : w && h ? w : 300);
  const height = givenHeight ?? width / ratio;
  const names =
    (/\sxmlns\s*=/.test(root) ? "" : ' xmlns="http://www.w3.org/2000/svg"') +
    (/\sxmlns:xlink\s*=/.test(root) ? "" : ' xmlns:xlink="http://www.w3.org/1999/xlink"');
  const rest = root.slice(4).replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*')/g, "");
  const svg = `<svg${names} width="${width}" height="${height}"${rest}` + source.slice(start + root.length);
  // Still escaped, as in the source.
  const [, title = ""] = /^[^>]*>([^<]*)</.exec(source.split(/<title(?=[\s>])/, 2)[1] ?? "") ?? [];
  try {
    return { uri: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg), width, height, title: title.trim() };
  } catch {
    // Half of a surrogate pair can't be encoded.
    return null;
  }
}
