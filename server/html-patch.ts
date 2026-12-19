// Adapted from paseo-design-canvas 0.5.0, Copyright (c) 2026 961853266hyt. See LICENSE.canvas.
import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";
import type { Artboard } from "../shared/design";
import type { Edit } from "../shared/edit";
import { validateBoard } from "./board";
export function splitDeclarations(style: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let current = "";
  for (const char of style) {
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth++;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (char === ";" && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function escapeText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function sourceElement(html: string, element: string) {
  const document = parse(html, { sourceCodeLocationInfo: true });
  function find(node: Tree.Node): Tree.Element | undefined {
    if (
      "tagName" in node &&
      node.attrs.some((a) => a.name === "data-art-id" && a.value === element)
    )
      return node;
    if ("childNodes" in node)
      for (const child of node.childNodes) {
        const match = find(child);
        if (match) return match;
      }
  }
  return find(document);
}

export function patchPage(
  html: string,
  edit: Extract<Edit, { element: string }>,
  mode?: Artboard["mode"],
) {
  validateBoard(html, undefined, undefined, mode);
  const node = sourceElement(html, edit.element);
  if (node?.tagName === "script") throw Error("Scripts are not editable.");
  const loc = node?.sourceCodeLocation;
  if (!node || !loc?.startTag) throw Error("The named element is missing. Select it again.");
  const splice = (start: number, end: number, value: string) =>
    html.slice(0, start) + value + html.slice(end);
  if (edit.kind === "text") {
    if (
      node.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
      !loc.endTag ||
      /^(style|title|script|textarea|noscript|xmp|plaintext|noembed|noframes)$/i.test(
        node.tagName,
      ) ||
      node.childNodes.some((n) => n.nodeName !== "#text")
    )
      throw Error("Only plain HTML text is editable. Select a text-only element.");
    return splice(loc.startTag.endOffset, loc.endTag.startOffset, escapeText(edit.text));
  }
  const style = node.attrs.find((a) => a.name === "style");
  const kept = splitDeclarations(style?.value ?? "").filter((d) => !/^translate\s*:/i.test(d));
  kept.push("translate: " + edit.x + "px " + edit.y + "px");
  if (
    /^(span|a|strong|em|small|b|i|label)$/.test(node.tagName) &&
    !kept.some((d) => /^display\s*:/i.test(d))
  )
    kept.push("display: inline-block");
  const attr = 'style="' + escapeText(kept.join("; ")).replaceAll('"', "&quot;") + '"';
  const previous = loc.attrs?.style;
  if (previous) return splice(previous.startOffset, previous.endOffset, attr);
  const at = loc.startTag.endOffset - (html[loc.startTag.endOffset - 2] === "/" ? 2 : 1);
  return splice(at, at, " " + attr);
}
