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

// The most elements one export draws, counting every repeat.
export const drawingLimit = 20_000;

// A filter step works on every pixel it covers. Weighed by the time a full page takes: at the limit,
// drawing takes about two seconds.
const filterWeights: Record<string, number> = {
  feTurbulence: 1000, feDiffuseLighting: 1000, feSpecularLighting: 1000,
  feMorphology: 7000, feConvolveMatrix: Infinity,
  feMergeNode: 1, fePointLight: 1, feSpotLight: 1, feDistantLight: 1,
  feFuncR: 1, feFuncG: 1, feFuncB: 1, feFuncA: 1,
};

// How many elements an SVG makes a browser draw. References repeat what they point to, and nest, so
// a few lines can ask for millions. Drawing can't be interrupted, so this has to be known first. It
// overestimates: any "#id" counts, once for each element that could inherit it.
export function drawingCost(source: string) {
  const start = source.search(/<svg[\s/>]/);
  if (start < 0) return 0;
  // An image inside the image could hide any amount of work.
  if (/data:\s*image\/svg/i.test(source)) return Infinity;
  const markup = source
    .slice(start)
    .replace(/<!--[^]*?-->|<\?[^]*?\?>/g, "")
    .replace(/<!\[CDATA\[([^]*?)\]\]>/g, (_, text: string) => text.replaceAll("<", " "));
  const plain = (text: string) =>
    text
      .replace(/&#(?:x([\da-f]{1,6})|(\d{1,7}));/gi, (_, hex, dec) => character(hex ? parseInt(hex, 16) : +dec))
      .replace(/\\([\da-f]{1,6})\s?/gi, (_, hex) => character(parseInt(hex, 16)));
  const references = (text: string) => plain(text).match(/#[^\s"'()#;,]+/g)?.map((id) => id.slice(1)) ?? [];

  type Element = {
    weight: number; names: string[]; children: Element[];
    copies: string[]; paints: string[]; cost?: number;
  };
  const root: Element = { weight: 0, names: [], children: [], copies: [], paints: [] };
  const elements: Element[] = [];
  const ids = new Map<string, Element>();
  // Declarations that may reach any element.
  const anywhere: string[] = [];
  function declare(element: Element, property: string, value: string) {
    if (property.startsWith("--") || value.includes("var(")) anywhere.push(...references(value));
    // Descendants inherit a fill, stroke or marker, but not these.
    else if (/^(?:clip-path|mask|filter)$/.test(property)) element.copies.push(...references(value));
    else element.paints.push(...references(value));
  }
  const declarations = (css: string) =>
    css.split(";").map((line) => [line.split(":", 1)[0].trim().toLowerCase(), line] as const);
  const rules: { names: string[]; css: string }[] = [];
  function sheet(text: string) {
    const css = text.replace(/\/\*[^]*?\*\//g, " ");
    const rest = css.replace(/([^{};]*)\{([^{}]*)\}/g, (_, selector: string, body: string) => {
      if (!references(body).length) return "";
      if (/[^\w\s.#,>+~-]/.test(selector) || !selector.trim()) anywhere.push(...references(body));
      else rules.push({ names: selector.match(/[.#]?[\w-]+/g) ?? [], css: body });
      return "";
    });
    anywhere.push(...references(rest));
  }

  const open = [root];
  for (const [, close, name, attributes, empty, text] of markup.matchAll(
    /<(\/?)([a-z_][\w:.-]*)((?:[^<>"']|"[^"]*"|'[^']*')*?)(\/?)>([^<]*)/gi,
  )) {
    if (close) {
      if (open.length > 1) open.pop();
      continue;
    }
    const local = name.split(":").at(-1)!;
    const weight = filterWeights[local] ?? (/^fe[A-Z]/.test(local) ? 300 : 1);
    const element: Element = { weight, names: [local], children: [], copies: [], paints: [] };
    if (local.endsWith("Gradient")) element.cost = 0;
    for (const [, key, double, single] of attributes.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const value = plain(double ?? single);
      if (key === "id") {
        ids.set(value, element);
        element.names.push("#" + value);
      } else if (key === "class") element.names.push(...value.split(/\s+/).map((c) => "." + c));
      else if (key === "style") for (const line of declarations(value)) declare(element, ...line);
      else if (/(?:^|:)href$|^(?:to|from|by|values)$/.test(key)) element.copies.push(...references(value));
      else declare(element, key, value);
    }
    if (local === "style") sheet(plain(text));
    elements.push(element);
    open.at(-1)!.children.push(element);
    if (!empty) open.push(element);
    if (open.length > 500) return Infinity;
  }
  if (rules.length * elements.length > 10_000_000) return Infinity;
  for (const { names, css } of rules)
    for (const element of elements)
      if (names.some((name) => element.names.includes(name)))
        for (const line of declarations(css)) declare(element, ...line);

  let depth = 0;
  function cost(element: Element): number {
    if (element.cost !== undefined) return element.cost;
    if (++depth > 1000) return Infinity;
    // A browser ignores a reference to an element that contains it.
    element.cost = 0;
    const sum = (names: string[]) =>
      names.reduce((total, id) => total + (ids.has(id) ? cost(ids.get(id)!) : 0), 0);
    let total = element.weight * (1 + sum(anywhere)) + sum(element.copies);
    for (const child of element.children) total += cost(child);
    total *= 1 + sum(element.paints);
    depth--;
    return (element.cost = total);
  }
  return cost(root);
}
const character = (code: number) => (code <= 0x10ffff ? String.fromCodePoint(code) : "");
