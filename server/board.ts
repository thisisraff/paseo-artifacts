import { linkSchema, type Artboard } from "../shared/design";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { BoardValidationError } from "./files";
export { BoardValidationError };

// Spell out CSS escapes, as in Tailwind's .py-2\.5, so the checks read what a browser reads.
// An escaped quote, # or space is only text to a browser, so it must not pass for syntax here:
// url(\"#x) loads a file named "#x. Those become a character no check accepts.
const unescaped = (css: string) =>
  css.replace(/\\(?:([\da-f]{1,6})(?:\r\n|\s)?|([^]))/gi, (_, hex?: string, literal?: string) => {
    const code = hex ? parseInt(hex, 16) : 0;
    const char = literal ?? (code <= 0x10ffff ? String.fromCodePoint(code) : "");
    return /^[\w@(-]$/.test(char) ? char : "\ufffd";
  });

function inlineOnly(source: string) {
  const css = unescaped(source);
  if (/@import\b|image-set\s*\(/i.test(css) || /url\((?!\s*["']?#)/i.test(css)) {
    throw new BoardValidationError("Use inline styles and local SVG fragments only.");
  }
}

// HTML only. server/app.ts checks Apps. Each artboard is self-contained. The host frame also enforces its own CSP.
export function validateBoard(
  html: string,
  ids = new Set<string>(),
  onElement?: (id: string, element: DefaultTreeAdapterTypes.Element) => void,
  mode: Artboard["mode"] = "static",
  onScript?: (node: DefaultTreeAdapterTypes.Element) => void,
) {
  if (!/<\/body>\s*<\/html>\s*$/i.test(html.trim()) || html.length > 512_000)
    throw new BoardValidationError("Send a complete HTML document under 512,000 characters.");
  const links: { element: string; to: string }[] = [];

  const interactive = mode === "interactive";
  const document = parse(html);
  function visit(node: DefaultTreeAdapterTypes.Node) {
    if ("tagName" in node) {
      if (
        /^(iframe|frame|frameset|embed|object|base|link|form|template|noscript|foreignObject|animate.*|set)$/i.test(
          node.tagName,
        )
      )
        throw new BoardValidationError(
          "Remove <" +
            (/^animate/i.test(node.tagName) ? "animate" : node.tagName) +
            ">. Use self-contained HTML with inline styles and inline SVG.",
        );
      if (!interactive && /^script$/i.test(node.tagName))
        throw new BoardValidationError("Static boards cannot use scripts.");
      if (interactive) {
        if (
          /^script$/i.test(node.tagName) &&
          (node.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
            node.attrs.some(
              (a) => a.name !== "type" || !/^((text|application)\/javascript)?$/i.test(a.value),
            ))
        )
          throw new BoardValidationError(
            "Use inline classic JavaScript without script attributes or external dependencies.",
          );
        if (
          /^(a|area)$/i.test(node.tagName) ||
          node.attrs.some((a) => /^(target|form|download|data-art-to)$/i.test(a.name))
        )
          throw new BoardValidationError(
            "Interactive boards cannot use navigation or form markup.",
          );
      }
      if (node.tagName === "script") onScript?.(node);
      if (node.tagName === "style") {
        // The browser joins text split by comments (e.g. inside SVG), so check it joined.
        inlineOnly(node.childNodes.map((child) => ("value" in child ? child.value : "")).join(""));
      }
      const target = node.attrs.find((a) => a.name === "data-art-to");
      if (target) {
        const link = linkSchema.safeParse({
          element: node.attrs.find((a) => a.name === "data-art-id")?.value,
          to: target.value,
        });
        if (!link.success)
          throw new BoardValidationError(
            "Give each screen link a data-art-id and a valid data-art-to screen ID.",
          );
        links.push(link.data);
      }
      for (const { name, value } of node.attrs) {
        if (name === "style" || node.namespaceURI === "http://www.w3.org/2000/svg")
          inlineOnly(value);
        if (name === "data-art-id") {
          if (!value.trim() || value.length > 120 || ids.has(value))
            throw new BoardValidationError("Use unique data-art-id values.");
          ids.add(value);
          onElement?.(value, node);
        }
        if (
          /^(on.*|srcdoc|srcset|http-equiv|action|formaction|ping|poster|background)$/i.test(
            name,
          ) ||
          (name === "href" && !value.startsWith("#")) ||
          (name === "src" && !/^data:image\/(png|jpeg|webp|gif);base64,/i.test(value))
        )
          throw new BoardValidationError(
            "Use local inline assets only, with no navigation or event handlers.",
          );
      }
    }
    if ("childNodes" in node) node.childNodes.forEach(visit);
  }
  visit(document);
  if (!ids.size)
    throw new BoardValidationError("Give visible elements stable data-art-id attributes.");
  return links;
}
