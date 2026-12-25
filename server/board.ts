import { linkLimit, linkSchema, type Artboard } from "../shared/design";
import { imageRef } from "../shared/images";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { BoardValidationError } from "./files";
export { BoardValidationError };
export type BoardProblem = {
  code: string;
  line?: number;
  element?: string;
  problem: string;
  fix: string;
};
type Element = DefaultTreeAdapterTypes.Element;
type Report = (code: string, fix: string, node: Element | undefined, found: string) => void;
const refuse: Report = (_, fix) => {
  throw new BoardValidationError(fix);
};

// Spell out CSS escapes, as in Tailwind's .py-2\.5, so the checks read what a browser reads.
// An escaped quote, # or space is only text to a browser, so it must not pass for syntax here:
// url(\"#x) loads a file named "#x. Those become a character no check accepts.
const unescaped = (css: string) =>
  css.replace(/\\(?:([\da-f]{1,6})(?:\r\n|\s)?|([^]))/gi, (_, hex?: string, literal?: string) => {
    const code = hex ? parseInt(hex, 16) : 0;
    const char = literal ?? (code <= 0x10ffff ? String.fromCodePoint(code) : "");
    return /^[\w@(-]$/.test(char) ? char : "\ufffd";
  });

function inlineOnly(source: string, node: Element, report: Report) {
  const css = unescaped(source);
  // Each match takes in the whole address, so an @import or image-set isn't listed again for its url().
  const external =
    /@import\b(?:\s*(?:url\([^)]*\)?|"[^"]*"|'[^']*'))?|image-set\s*\((?:[^()]|\([^()]*\))*\)?|url\((?!\s*["']?#)[^)]*\)?/gi;
  for (const found of new Set(css.match(external)))
    report("external-asset", "Use inline styles and local SVG fragments only.", node, found);
}

// HTML only. server/app.ts checks Apps. Each artboard is self-contained. The host frame also enforces its own CSP.
export function validateBoard(
  html: string,
  ids = new Set<string>(),
  onElement?: (id: string, element: Element) => void,
  mode: Artboard["mode"] = "static",
  onScript?: (node: Element) => void,
) {
  return check(html, ids, mode, refuse, onElement, onScript);
}

// The same rules, listing what to repair in one pass instead of stopping at the first.
export function boardProblems(html: string, mode?: Artboard["mode"], most = 12) {
  const problems: BoardProblem[] = [];
  let more = 0;
  const clip = (text: string) => (text.length > 120 ? text.slice(0, 119) + "…" : text);
  check(html, new Set(), mode, (code, fix, node, found) => {
    const at = node?.sourceCodeLocation;
    const tag = at && ("startTag" in at && at.startTag ? at.startTag : at);
    if (problems.length >= most) more++;
    else
      problems.push({
        code,
        line: at?.startLine,
        element: tag ? clip(html.slice(tag.startOffset, tag.endOffset)) : undefined,
        problem: node ? "This page can’t use " + clip(found) : found,
        fix: code === "external-asset" && node?.tagName === "img" ? "Import the file with paseo_artifacts_import_image and use the src it returns." : fix,
      });
  });
  if (more)
    problems.push({
      code: "more-problems",
      problem: `This screen has ${more} more problem${more > 1 ? "s" : ""} that ${more > 1 ? "aren’t" : "isn’t"} listed.`,
      fix: "Fix the same mistakes everywhere on it.",
    });
  return problems;
}

function check(
  html: string,
  ids: Set<string>,
  mode: Artboard["mode"] = "static",
  report: Report,
  onElement?: (id: string, element: Element) => void,
  onScript?: (node: Element) => void,
) {
  if (!/<\/body>\s*<\/html>\s*$/i.test(html.trim()) || html.length > 512_000)
    report(
      "incomplete-html",
      "Send a complete HTML document under 512,000 characters.",
      undefined,
      "This page doesn’t end in </body></html>, or it’s too long.",
    );
  const links: { element: string; to: string }[] = [];

  const interactive = mode === "interactive";
  const document = parse(html, { sourceCodeLocationInfo: report !== refuse });
  function visit(node: DefaultTreeAdapterTypes.Node) {
    if ("tagName" in node) {
      if (
        /^(iframe|frame|frameset|embed|object|base|link|form|template|noscript|foreignObject|animate.*|set)$/i.test(
          node.tagName,
        )
      )
        report(
          "unsupported-element",
          "Remove <" +
            (/^animate/i.test(node.tagName) ? "animate" : node.tagName) +
            ">. Use self-contained HTML with inline styles and inline SVG.",
          node,
          "<" + node.tagName + ">",
        );
      if (!interactive && /^script$/i.test(node.tagName))
        report("script", "Static boards cannot use scripts.", node, "<script>");
      if (interactive) {
        if (
          /^script$/i.test(node.tagName) &&
          (node.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
            node.attrs.some(
              (a) => a.name !== "type" || !/^((text|application)\/javascript)?$/i.test(a.value),
            ))
        )
          report(
            "script",
            "Use inline classic JavaScript without script attributes or external dependencies.",
            node,
            "this <script>",
          );
        if (
          /^(a|area)$/i.test(node.tagName) ||
          node.attrs.some((a) => /^(target|form|download|data-art-to)$/i.test(a.name))
        )
          report(
            "navigation",
            "Interactive boards cannot use navigation or form markup.",
            node,
            "links or form targets",
          );
      }
      if (node.tagName === "script") onScript?.(node);
      if (node.tagName === "style") {
        // The browser joins text split by comments (e.g. inside SVG), so check it joined.
        inlineOnly(node.childNodes.map((child) => ("value" in child ? child.value : "")).join(""), node, report);
      }
      const target = node.attrs.find((a) => a.name === "data-art-to");
      if (target) {
        const link = linkSchema.safeParse({
          element: node.attrs.find((a) => a.name === "data-art-id")?.value,
          to: target.value,
        });
        if (link.success) links.push(link.data);
        else
          report(
            "screen-link",
            "Give each screen link a data-art-id and a valid data-art-to screen ID.",
            node,
            "data-art-to=" + JSON.stringify(target.value),
          );
      }
      for (const { name, value } of node.attrs) {
        if (name === "style" || node.namespaceURI === "http://www.w3.org/2000/svg")
          inlineOnly(value, node, report);
        if (name === "data-art-id") {
          if (!value.trim() || value.length > 120 || ids.has(value))
            report("element-id", "Use unique data-art-id values.", node, "data-art-id=" + JSON.stringify(value) + ". It’s empty, too long or already used");
          ids.add(value);
          onElement?.(value, node);
        }
        if (
          /^(on.*|srcdoc|srcset|http-equiv|action|formaction|ping|poster|background)$/i.test(
            name,
          ) ||
          (name === "href" && !value.startsWith("#")) ||
          (name === "src" &&
            !/^data:image\/(png|jpeg|webp|gif);base64,/i.test(value) &&
            !(node.tagName === "img" && imageRef.safeParse(value).success))
        )
          report(
            /^on/i.test(name)
              ? "event-handler"
              : /^(src|srcset|poster|background)$/i.test(name)
                ? "external-asset"
                : "navigation",
            "Use local inline assets only, with no navigation or event handlers.",
            node,
            name + "=" + JSON.stringify(value),
          );
      }
    }
    if ("childNodes" in node) node.childNodes.forEach(visit);
  }
  visit(document);
  if (links.length > linkLimit)
    report(
      "too-many-links",
      `Keep a screen to ${linkLimit} links to other screens.`,
      undefined,
      `This page has ${links.length} links to other screens. The limit is ${linkLimit}.`,
    );
  if (!ids.size)
    report(
      "missing-element-ids",
      "Give visible elements stable data-art-id attributes.",
      undefined,
      "No element has a data-art-id attribute.",
    );
  return links;
}
