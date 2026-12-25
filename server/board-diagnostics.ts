import { parse, type DefaultTreeAdapterTypes } from "parse5";

type Element = DefaultTreeAdapterTypes.Element;
type Style = Record<string, string>;
type Size = { width: number; height: number };
const pixels = (s = "") => (/^-?[\d.]+px$/.test(s) ? parseFloat(s) || 0 : 0);
const attr = (e: Element, name: string) => e.attrs.find((a) => a.name === name)?.value ?? "";
const children = (e: DefaultTreeAdapterTypes.ParentNode) =>
  e.childNodes.filter((n): n is Element => "tagName" in n);

// Only literal declarations and simple selectors. Do not fetch, evaluate, or quote board content.
function declarations(source: string) {
  const style: Style = Object.create(null);
  for (const part of source.split(";")) {
    const [name, value] = part.split(":");
    const key = name.trim().toLowerCase();
    // Only the pixel size and optional line height of a literal font shorthand.
    if (key === "font" && value && value.length <= 256) {
      const match = /(?:^|\s)([\d.]+px)(?:\/([\d.]+(?:px)?))?(?:\s|$)/.exec(value.trim());
      if (match) {
        style["font-size"] = match[1];
        style["line-height"] = match[2] ?? "normal";
      }
    }
    if (
      value &&
      value.length <= 100 &&
      /^(display|box-sizing|position|left|top|visibility|transform|flex-direction|grid(-[\w-]+)?|gap|row-gap|font-size|line-height|overflow(-y)?|(padding|margin)(-top|-bottom)?|(min-|max-)?(height|width))$/.test(
        key,
      )
    )
      style[key] = value.trim().toLowerCase();
  }
  return style;
}

function styles(doc: DefaultTreeAdapterTypes.Document) {
  const rules = new Map<string, Style>();
  type FieldRule = { direct: boolean; order: number; style: Style };
  const controls = new Map<string, Map<string, FieldRule[]>>();
  const pairStarts = new Set<string>();
  let order = 0;
  function collect(node: DefaultTreeAdapterTypes.ParentNode) {
    for (const child of children(node)) {
      if (child.tagName !== "style") {
        if (child.tagName !== "svg") collect(child);
        continue;
      }
      for (const text of child.childNodes) {
        if (!("value" in text)) continue;
        // Keep unconditional rules before a trailing media query. Never flatten its overrides.
        for (const block of text.value.split("@", 1)[0].split("}")) {
          const [selectors, body] = block.split("{");
          if (!body || body.length > 4096) continue;
          const style = declarations(body);
          for (const selector of selectors.split(",")) {
            if (++order > 1200) return;
            const key = selector.trim();
            const field = /^\.([\w-]+)(\s*>\s*|\s+)(input|textarea|select|button|label)$/.exec(key);
            if (field) {
              const [, name, combinator, tag] = field;
              const byClass = controls.get(tag) ?? new Map<string, FieldRule[]>();
              const list = byClass.get(name) ?? [];
              list.push({ direct: combinator.includes(">"), order, style });
              byClass.set(name, list);
              controls.set(tag, byClass);
              continue;
            }
            const pair = /^\.([\w-]+)\.[\w-]+$/.exec(key);
            if (pair) pairStarts.add(pair[1]);
            if (pair || /^(\*|[.#]?[\w-]+|\.[\w-]+ (td|th|h[1-6]|p))$/.test(key)) {
              const target = rules.get(key) ?? Object.create(null);
              rules.set(key, Object.assign(target, style));
            }
          }
        }
      }
    }
  }
  collect(doc);
  // parse5 inserts a row group even when the source omits tbody.
  const parent = (node?: Element) =>
    node?.parentNode && "tagName" in node.parentNode ? node.parentNode : undefined;
  const classesByElement = new WeakMap<Element, string[]>();
  return (e: Element): Style => {
    const classes = attr(e, "class").split(/\s+/, 12);
    classesByElement.set(e, classes);
    const table = e.tagName === "td" || e.tagName === "th" ? parent(parent(parent(e))) : undefined;
    const container = /^(h[1-6]|p)$/.test(e.tagName) ? parent(e) : table;
    const context = container && classesByElement.get(container);
    // .field input and .field > input have equal specificity. Apply matching
    // declarations in source order, looking through a bounded number of wrappers.
    const scoped = controls.get(e.tagName);
    const matches: FieldRule[] = [];
    if (scoped) {
      const seen = new Set<string>();
      let node = parent(e);
      for (let depth = 0; node && depth < 12; depth++, node = parent(node)) {
        for (const name of classesByElement.get(node) ?? []) {
          if (seen.has(name)) continue;
          seen.add(name);
          for (const rule of scoped.get(name) ?? [])
            if (!rule.direct || depth === 0) matches.push(rule);
        }
      }
      matches.sort((a, b) => a.order - b.order);
    }
    // A full-width field often uses .field.full. Match both classes on this element
    // without scanning all selectors or depending on the class attribute order.
    const pairs = classes
      .filter((c) => pairStarts.has(c))
      .flatMap((a) => classes.map((b) => rules.get("." + a + "." + b)));
    return Object.assign(
      Object.create(null),
      rules.get("*"),
      rules.get(e.tagName),
      ...classes.map((c) => rules.get("." + c)),
      ...(context ?? []).map((c) => rules.get("." + c + " " + e.tagName)),
      ...matches.map((rule) => rule.style),
      ...pairs,
      rules.get("#" + attr(e, "id")),
      declarations(attr(e, "style")),
    );
  };
}

function vertical(s: Style, name: string, topOnly = false) {
  const values = s[name]?.split(/\s+/) ?? [];
  const top = pixels(s[name + "-top"] ?? values[0]);
  return topOnly ? top : top + pixels(s[name + "-bottom"] ?? values[2] ?? values[0]);
}

const rowGap = (s: Style) => pixels(s["row-gap"] ?? s.gap?.split(/\s+/, 1)[0]);

type Cell = { style: Style; height: number };

// Count simple tracks without expanding repeat(). Unknown layouts fall back to one row.
function gridHeight(s: Style, cells: Cell[]) {
  // Default row flow creates one implicit column, often inside one side of a split.
  // Shorthands, named areas and manual placement can create other tracks.
  if (
    s.grid ||
    s["grid-template"] ||
    s["grid-template-areas"] ||
    (s["grid-auto-flow"] ?? "row") !== "row"
  )
    return 0;
  const template = s["grid-template-columns"] ?? "auto";
  const repeat = /^repeat\(\s*(\d{1,3})\s*,\s*(?:[\d.]+(?:fr|px)|auto)\s*\)$/.exec(template);
  const tracks = template.split(/\s+/);
  if (!repeat && !tracks.every((t) => /^([\d.]+(fr|px)|auto)$/.test(t))) return 0;
  const count = repeat ? Number(repeat[1]) : tracks.length;
  let total = 0,
    column = 0,
    row = 0;
  const gap = rowGap(s);
  for (const cell of cells) {
    const css = cell.style;
    if (
      css["grid-area"] ||
      css["grid-row"] ||
      css["grid-row-start"] ||
      css["grid-row-end"] ||
      css["grid-column-start"] ||
      css["grid-column-end"]
    )
      return 0;
    const placement = css["grid-column"] ?? "auto";
    const span =
      placement === "auto"
        ? 1
        : /^1\s*\/\s*-1$/.test(placement)
          ? count
          : Number(/^span\s+(\d{1,3})$/.exec(placement)?.[1]);
    if (!span || span > count) return 0;
    if (column + span > count) {
      total += row + gap;
      row = column = 0;
    }
    row = Math.max(row, cell.height);
    column += span;
  }
  return total + row;
}

// Estimate pixel constraints. Ignore wrapping, transforms, dynamic content and font metrics.
function measure(html: string, size: Size, tools: string) {
  const doc = parse(html);
  const style = styles(doc);
  let width = 0,
    height = 0,
    clipped = false;
  function visit(e: Element, inherited: number, leading: string, s: Style): number {
    if (e.tagName === "svg" || s.visibility === "hidden" || s.transform) return 0;
    const font = pixels(s["font-size"]) || inherited;
    const spacing = s["line-height"] ?? leading;
    const line = pixels(spacing) || (Number(spacing) || 1) * font;
    const text = e.childNodes.some((n) => "value" in n && n.value.trim());
    const elements = children(e);
    // Inputs have no text nodes. Count a styled line only when its size is
    // explicit and a fixed height does not already determine the box.
    const inputLine =
      e.tagName === "input" &&
      !pixels(s.height) &&
      (s["font-size"] || s["line-height"]) &&
      !/^(hidden|checkbox|radio|range|color|image)$/i.test(attr(e, "type"));
    const lines = text || inputLine ? 1 + elements.filter((n) => n.tagName === "br").length : 0;
    const column = s.display === "flex" && s["flex-direction"] === "column";
    const gap = column ? rowGap(s) : 0;
    const stack =
      column ||
      ((s.display ?? "block") === "block" &&
        /^(html|body|header|footer|main|div|section|aside|article|nav|ul|ol|table|tbody)$/.test(
          e.tagName,
        ));
    let content = 0,
      inline = 0;
    const grid = s.display === "grid" ? ([] as Cell[]) : undefined;
    for (const child of elements) {
      if (
        ["head", "script", "style"].includes(child.tagName) ||
        child.attrs.some((a) => a.name === "hidden")
      )
        continue;
      const css = style(child);
      if (css.display === "none") continue;
      const h = visit(child, font, spacing, css);
      // An unmeasured illustration still occupies a grid slot.
      if (css.position === "absolute" || css.position === "fixed") continue;
      grid?.push({ style: css, height: h });
      if (
        stack &&
        !column &&
        (css.display === "inline" ||
          (!css.display && /^(span|a|b|i|small|strong|em|code|time)$/.test(child.tagName)))
      ) {
        inline = Math.max(inline, h);
        continue;
      }
      content += inline;
      inline = 0;
      if (gap && content && h) content += gap;
      content = stack ? content + h : Math.max(content, h);
    }
    content += inline;
    if (grid) content = Math.max(content, gridHeight(s, grid));
    // A fixed border box already reserves the bottom padding. Its children can
    // extend into that space without increasing the height of the next row.
    const padding = vertical(
      s,
      "padding",
      pixels(s.height) > 0 && s["box-sizing"] === "border-box",
    );
    const fixed = Math.max(pixels(s.height), pixels(s["min-height"]));
    const limit = pixels(s["max-height"]) || pixels(s.height);
    const hidden = ["hidden", "clip"].includes(s["overflow-y"] ?? s.overflow);
    const needed = Math.max(content, lines * line) + padding;
    if (hidden && limit && Math.max(lines * line, content) > limit) clipped = true;
    const box = hidden && limit ? limit : Math.max(fixed, needed);
    const absolute = s.position === "absolute" || s.position === "fixed";
    width = Math.max(
      width,
      (absolute ? pixels(s.left) : 0) + Math.max(pixels(s.width), pixels(s["min-width"])),
    );
    if (absolute) {
      height = Math.max(height, pixels(s.top) + box);
      return 0;
    }
    return box + vertical(s, "margin");
  }
  const root = children(doc)[0];
  // Reserve one 16px line for unstyled text.
  if (root && !root.attrs.some((a) => a.name === "hidden")) {
    const css = style(root);
    if (css.display !== "none") height = Math.max(visit(root, 16, "normal", css), height);
  }
  const warnings: string[] = [];
  if (height > size.height)
    warnings.push(
      `Possible vertical overflow. Content reaches about ${Math.ceil(height)}px against a board height of ${size.height}px (${Math.ceil(height - size.height)}px over). ` +
        "Check the last row and footer now. If clipped, fix fit before styling. Use " + tools + " with a small exact CSS change. " +
        "Save space across repeated rows and gaps. Keep all content visible. On no match, read the current rule again. Verify the saved result before replying.",
    );
  if (width > size.width)
    warnings.push(
      `Possible horizontal overflow. Content reaches ${Math.ceil(width)}px against a board width of ${size.width}px. Reduce width or move it left.`,
    );
  if (clipped)
    warnings.push("A fixed-height box may clip text. Increase its height or reduce line spacing.");
  return warnings;
}

// `tools` names what the chat that gets the warnings can repair it with.
export function boardWarnings(html: string, size: Size, tools = "paseo_artifacts_read with find, then paseo_artifacts_patch"): string[] {
  // Diagnostics must never turn a committed write into a failed tool call.
  try {
    return measure(html, size, tools);
  } catch {
    return [];
  }
}
