import { defineRpc } from "@getpaseo/plugin";
import { marked, type Token } from "marked";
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

// Paseo's Markdown draws Mermaid but not SVG, and says nothing about a diagram it can't draw. Split
// where a preview has to add something. Text between pictures stays together.
// shortcut: an SVG inside a list or quote shows as code, until Markdown accepts custom blocks.
export type Part = { text: string; svg?: string; diagrams: string[] };
export function documentParts(markdown: string): Part[] {
  if (!mayHavePictures(markdown)) return [{ text: markdown, diagrams: [] }];
  const tokens = lex(markdown);
  const parts: Part[] = [];
  let open: Part | undefined;
  for (const token of tokens) {
    if (token.type === "def") continue;
    const inside = blocks([token]);
    const diagrams = inside.filter((b) => b.kind === "mermaid").map((b) => b.source);
    if (pictureKind(token) === "svg") {
      open = undefined;
      parts.push({ text: token.raw, svg: inside[0].source, diagrams });
    } else if (diagrams.length) {
      open = undefined;
      parts.push({ text: token.raw, diagrams });
    } else if (open) open.text += token.raw;
    else if (token.type !== "space") parts.push((open = { text: token.raw, diagrams }));
  }
  // A link can be defined in another piece.
  const definitions = tokens.filter((t) => t.type === "def").map((t) => t.raw.trim()).join("\n");
  if (definitions) for (const part of parts) part.text = part.text.trimEnd() + "\n\n" + definitions;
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
  const match = /<svg(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/.exec(source);
  if (!match) return null;
  const [root] = match;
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
  const svg = `<svg${names} width="${width}" height="${height}"${rest}` + source.slice(match.index + root.length);
  // Still escaped, as in the source.
  const title = /<title[^>]*>([^<]*)</.exec(source)?.[1].trim() ?? "";
  try {
    return { uri: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg), width, height, title };
  } catch {
    // Half of a surrogate pair can't be encoded.
    return null;
  }
}
