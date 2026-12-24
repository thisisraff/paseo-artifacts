// server/pictures.ts runs this as text in a worker of its own. Neither Mermaid nor resvg can be
// interrupted, but a worker can be ended.
// oxlint-disable-next-line typescript/no-require-imports -- It has no modules to import from.
const { parentPort, workerData } = require("node:worker_threads");
const { engine, wasm, fonts, mermaid } = workerData;
const text = (bytes) => new TextDecoder().decode(bytes);

let diagrams;
async function diagram(source) {
  if (!diagrams) {
    // The build publishes itself on globalThis. Give it one of its own.
    const scope = Object.create(globalThis);
    new Function("globalThis", text(mermaid))(scope);
    diagrams = scope.mermaid;
    // resvg has no CSS variables, so ask for the colours themselves.
    diagrams.initialize({ output: { cssVariables: false } });
  }
  return (await diagrams.render("diagram", source)).svg;
}

// The characters a font has, from its cmap table: formats 4 and 12 cover every font here.
function characters(font) {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const found = new Set();
  const add = (from, to) => {
    for (let code = from; code <= to; code++) found.add(code);
  };
  for (let i = 0; i < view.getUint16(4); i++) {
    if (view.getUint32(12 + 16 * i) !== 0x636d6170) continue;
    const cmap = view.getUint32(20 + 16 * i);
    for (let k = 0; k < view.getUint16(cmap + 2); k++) {
      const table = cmap + view.getUint32(cmap + 8 + 8 * k);
      if (view.getUint16(table) === 12)
        for (let g = 0; g < view.getUint32(table + 12); g++)
          add(view.getUint32(table + 16 + 12 * g), view.getUint32(table + 20 + 12 * g));
      else if (view.getUint16(table) === 4)
        for (let s = 0, size = view.getUint16(table + 6); s < size - 2; s += 2)
          add(view.getUint16(table + 16 + size + s), view.getUint16(table + 14 + s));
    }
  }
  return found;
}

const covered = new Set(fonts.flatMap((font) => [...characters(font)]));

// The renderer draws a sequence such as a flag or keycap next to other text as its separate characters.
// So here every glyph of the emoji font, which is the last one, gets a private character of its own.
const glyphs = 0x100000;
const joined = new Map();
{
  const font = fonts.pop();
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const u16 = (at) => view.getUint16(at);
  const u32 = (at) => view.getUint32(at);
  const entry = (tag) => {
    for (let at = 12; ; at += 16) if (u32(at) === tag) return at;
  };
  const cmap = entry(0x636d6170);
  let table = u32(cmap + 8);
  for (let at = table + 4; ; at += 8)
    if (u16(u32(cmap + 8) + u32(at + 4)) === 12) {
      table += u32(at + 4);
      break;
    }
  const letters = new Map();
  const groups = u32(table + 12);
  for (let at = table + 16; at < table + 16 + 12 * groups; at += 12)
    for (let code = u32(at); code <= u32(at + 4); code++) letters.set(u32(at + 8) + code - u32(at), code);
  // The ligatures: lookups of type 4, by the glyph they start with.
  const gsub = u32(entry(0x47535542) + 8);
  const list = gsub + u16(gsub + 8);
  for (let i = 0; i < u16(list); i++) {
    const lookup = list + u16(list + 2 + 2 * i);
    if (u16(lookup) !== 4) continue;
    for (let k = 0; k < u16(lookup + 4); k++) {
      const part = lookup + u16(lookup + 6 + 2 * k);
      const coverage = part + u16(part + 2);
      const starts = [];
      for (let n = 0; n < u16(coverage + 2); n++)
        if (u16(coverage) === 1) starts.push(u16(coverage + 4 + 2 * n));
        else for (let at = coverage + 4 + 6 * n, glyph = u16(at); glyph <= u16(at + 2); glyph++) starts.push(glyph);
      starts.forEach((start, n) => {
        const set = part + u16(part + 6 + 2 * n);
        for (let m = 0; m < u16(set); m++) {
          const at = set + u16(set + 2 + 2 * m);
          const found = [start];
          for (let c = 1; c < u16(at + 2); c++) found.push(u16(at + 2 + 2 * c));
          joined.set(String.fromCodePoint(...found.map((glyph) => letters.get(glyph) ?? 0)), String.fromCodePoint(glyphs + u16(at)));
        }
      });
    }
  }
  // The same table with one more group, at the end of the font.
  const old = u32(table + 4);
  const start = Math.ceil(font.length / 4) * 4;
  const named = new Uint8Array(start + 12 + old + 12);
  named.set(font);
  named.set(font.subarray(table, table + old), start + 12);
  const write = new DataView(named.buffer);
  [[cmap + 8, start], [cmap + 12, 24 + old], [start, 1], [start + 4, 0x3000a], [start + 8, 12], [start + 16, old + 12], [start + 24, groups + 1],
    [start + 12 + old, glyphs], [start + 16 + old, glyphs + u16(u32(entry(0x6d617870) + 8) + 4) - 1]].forEach(([at, value]) => write.setUint32(at, value));
  fonts.push(named);
}
// Flags, keycaps, and people with a skin tone or joined with others.
const sequence = /\p{RI}{1,2}|[\d#*]\uFE0F?\u20E3|\p{ExtPict}\uFE0F?\p{EMod}?(?:[\u{E0020}-\u{E007F}]+|(?:\u200D\p{ExtPict}\uFE0F?\p{EMod}?)+)?/gu;
const single = (text) => text.replace(sequence, (found) => joined.get(found.replace(/\uFE0F/g, "")) ?? found);

function unknown(svg) {
  const shown = svg
    .replace(/<!--[^]*?-->|<(title|desc|style|metadata|script)\b[^>]*(?:\/>|>[^]*?<\/\1\s*>)|<!\[CDATA\[([^]*?)\]\]>|<[^>]*>/g,
      // CDATA is shown as written, so nothing in it is a reference.
      (_, tag, cdata = "") => " " + cdata.replace(/&/g, " ") + " ")
    .replace(/&#(?:x([\da-f]+)|(\d+));/gi, (_, hex, dec) => String.fromCodePoint(hex ? parseInt(hex, 16) : +dec));
  const left = single(shown);
  const apart = (left.match(sequence) ?? []).filter((found) => /^\p{RI}|.\p{EMod}|\u200D|\u20E3|\u{E007F}/u.test(found));
  // Spaces, joiners and combining marks draw nothing of their own.
  return [...new Set([...apart, ...(left.match(/[^\p{C}\p{Z}\p{M}]/gu) ?? []).filter((c) => !covered.has(c.codePointAt(0)))])];
}

// resvg skips what it can't read and says nothing, so a fill turns black or text goes missing.
// What has an exact equivalent it does read is rewritten. Anything else it would skip is named.
const words = (list) => new Set(list.split(" "));
const presentation = words(
  "alignment-baseline baseline-shift clip-path clip-rule color color-interpolation color-interpolation-filters " +
  "color-rendering direction display dominant-baseline fill fill-opacity fill-rule filter flood-color flood-opacity " +
  "font-family font-kerning font-size font-stretch font-style font-variant font-weight image-rendering isolation " +
  "letter-spacing lighting-color marker-end marker-mid marker-start mask mix-blend-mode opacity overflow " +
  "paint-order shape-rendering stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-linecap " +
  "stroke-linejoin stroke-miterlimit stroke-opacity stroke-width text-anchor text-decoration text-rendering " +
  "transform unicode-bidi vector-effect visibility white-space word-spacing writing-mode",
);
const lengths = words("x y x1 y1 x2 y2 width height r rx ry cx cy fx fy fr dx dy offset startOffset textLength markerWidth markerHeight refX refY pathLength");
// Without effect in an SVG picture, or only on its size, movement or outer edge.
const idle = /^(?:--|-|cursor$|pointer-|user-select|transition|animation|will-change|margin|m(?:ax|in)-|position$|top$|left$|right$|bottom$|z-index|line-height|text-align$|border-radius|box-|outline-(?!style)|color-scheme|print-color|forced-color|transform-box|touch-action|font-(?:feature|optical|smooth|synthesis|display|language)|text-size-adjust|content$|font-variant-numeric$|flex|gap$|align-(?:items|content|self)|justify-|float|word-break|overflow-(?:wrap|x|y|anchor)|tab-size|hyphens|quotes|contain|object-|aspect-ratio|scroll|resize|appearance|vertical-align|enable-background$|solid-(?:color|opacity)$|shape-(?:padding|margin)$)/;
// Of these, a shape takes only a width, height and outline, and the whole picture only a border and padding.
const outer = /^(?:background|border|padding|outline|width$|height$)/;
// The defaults of what it lacks, as drawing programs write them.
const defaults = { "mask-type": /^luminance$/i, "text-orientation": /^mixed$/i, "text-decoration-style": /^solid$/i };
// Here 0, auto and none replace what the attribute says.
const geometry = words("width height x y rx ry cx cy r d");
const known = words(
  "url rgb rgba hsl hsla matrix translate scale rotate skewx skewy " +
  "blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia",
);
const units = words("em ex px in cm mm pt pc deg grad rad turn");
// Any other word for a paint turns black.
const colours = words(
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown " +
  "burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan " +
  "darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred " +
  "darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink " +
  "deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold " +
  "goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush " +
  "lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey " +
  "lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow " +
  "lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen " +
  "mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin " +
  "navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise " +
  "palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue " +
  "saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow " +
  "springgreen steelblue tan teal thistle tomato transparent turquoise violet wheat white whitesmoke yellow " +
  "yellowgreen",
);

// Values it reads past.
const ignored = {
  "vector-effect": /^non-/i, "font-variant": /^(?!normal|[a-z]+-nums$)/i, "font-weight": /^lighter/i,
  "paint-order": /^(?!normal|fill)/i, "text-decoration": /^(?!(?:none|underline|overline|line-through|\s)+$)/i,
  direction: /^rtl/i, fr: /[1-9]/, pathLength: /./, display: /^contents/i, "mix-blend-mode": /^plus-l/i, "color-interpolation": /^linear/i,
  "letter-spacing": /%/, "word-spacing": /%/, "stroke-width": /^-/, "font-size": /^-/, "stroke-dasharray": /,\s*,|;|[\s,][a-z]/i,
  // CSS takes no bare numbers or missing commas here, so a browser drops all of it.
  transform: /(?:translate|rotate|skew)[xy]?\((?:[^()]*[\s,])?[-+]?(?=[\d.]*[1-9])[\d.]+\s*[,)]|\(\s*[^\s,()]+\s+[^\s,()]/i,
};
// A browser skips any other word for these, so what is around or below it counts.
const keywords = {
  "text-anchor": words("start middle end inherit"), "stroke-linecap": words("butt round square inherit"),
  "stroke-linejoin": words("miter miter-clip round bevel arcs inherit"), visibility: words("visible hidden collapse inherit"),
  "fill-rule": words("nonzero evenodd inherit"), "clip-rule": words("nonzero evenodd inherit"),
  overflow: words("visible hidden scroll auto clip inherit"),
};

// What it reads, but skips or misplaces on some elements: which those are, and the values that do no harm there.
// "a" is a link around shapes and "text a" one in text. "moved use" is a <use> of a symbol with an x or y.
const none = /^(?:none|normal|baseline|0|)$/i;
const inText = "tspan|textPath|text a";
const misread = {
  opacity: [`svg|marker|${inText}`, /^(?:1(?:\.0*)?|100%)$/], filter: [`svg|marker|moved use|${inText}`], mask: [`svg|marker|mask|moved use|${inText}`],
  "clip-path": [`marker|moved use|${inText}`], "mix-blend-mode": [`marker|symbol|symbol use|${inText}`],
  "baseline-shift": ["text"], "writing-mode": [inText, /^(?:horizontal|lr|rl)/i], "dominant-baseline": ["switch", /^auto$/i],
  display: ["clipPath|mask|pattern|linearGradient|radialGradient|filter|symbol|fe\\w+|placed tspan", /^(?!none)/i],
  transform: ["svg|symbol"], "CSS transform": ["linearGradient|radialGradient|pattern"], x: ["symbol|feOffset"], y: ["symbol|feOffset"],
  width: ["feOffset", /^100%$/], height: ["feOffset", /^100%$/], primitiveUnits: ["filter", /^userSpaceOnUse$/], operator: ["feComposite", /^(?!lighter)/],
  systemLanguage: [`symbol|${inText}`, /^en$/i], requiredExtensions: [`symbol|${inText}`, /(?!)/], textLength: ["textPath"],
  rx: ["ellipse", /^(?!auto)/i], ry: ["ellipse", /^(?!auto)/i],
};
for (const row of Object.values(misread)) row[0] = new RegExp(`^(?:${row[0]})$`);
const harmless = (name, given) => (misread[name]?.[1] ?? none).test(given.replace(/!\s*important\s*$/i, "").trim());
// The sizes a browser gives these words. The renderer counts them from the text around.
const sizes = { "xx-small": 9, "x-small": 10, small: 13, medium: 16, large: 18, "x-large": 24, "xx-large": 32, "xxx-large": 48 };

const hex = (n) => Math.round(Math.min(1, Math.max(0, n)) * 255).toString(16).padStart(2, "0");
// rgb() and hsl() in any notation, as #rrggbbaa.
function colour(name, inside) {
  const parts = inside.trim().split(/\s*[,/]\s*|\s+/).map((part) => /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(%|deg)?$/i.exec(part));
  if (parts.length < 3 || parts.length > 4 || parts.some((part) => !part)) return;
  const share = ([, n, unit], whole) => (unit ? n / 100 : n / whole);
  const alpha = parts[3] ? hex(share(parts[3], 1)) : "ff";
  if (/^rgb/i.test(name)) return "#" + parts.slice(0, 3).map((part) => hex(share(part, 255))).join("") + alpha;
  const [s, l] = parts.slice(1, 3).map((part) => Math.min(1, Math.max(0, share(part, 100))));
  const channel = (n) => {
    const k = (n + (((parts[0][1] % 360) + 360) % 360) / 30) % 12;
    return hex(l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return "#" + channel(0) + channel(8) + channel(4) + alpha;
}

// One CSS token at a time, so that no input is read twice.
const token = /\/\*[^]*?(?:\*\/|$)|"(?:[^"\\]+|\\[^])*"?|'(?:[^'\\]+|\\[^])*'?|[(){};]|[^"'(){};/]+|[^]/g;
function parse(css) {
  const tokens = css.match(token) ?? [];
  let at = 0;
  function block(top) {
    const items = [];
    let [text, round] = ["", 0];
    const add = () => {
      if (text.trim()) items.push({ text: text.trim() });
      text = "";
    };
    while (at < tokens.length) {
      const next = tokens[at++];
      if (next.startsWith("/*")) text += " ";
      else if (round <= 0 && next === "{") {
        const start = text.trim();
        text = "";
        items.push({ start, items: block() });
      } else if (round <= 0 && next === "}" && !top) break;
      else if (round <= 0 && next === ";") add();
      else {
        round += next === "(" ? 1 : next === ")" ? -1 : 0;
        text += next;
      }
    }
    add();
    return items;
  }
  return block(true);
}

const decode = (text) =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(lt|gt|amp|quot|apos));/gi, (_, x, d, name) =>
    name ? { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }[name] : String.fromCodePoint(x ? parseInt(x, 16) : +d));
// Comments, style sheets with their type and CSS, CDATA, the end of text and symbols, and opening tags with their name and attributes.
const tags = /<!--[^]*?-->|<style\b([^>]*)(?<!\/)>([^]*?)<\/style\s*>|<!\[CDATA\[[^]*?\]\]>|<\/(?:text|symbol)\s*>|<([\w:.-]+)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
const read = (name, attributes) => ({
  ...Object.fromEntries([...attributes.matchAll(/([\w:.-]+)\s*=\s*("[^"]*"|'[^']*')/g)].map(([, key, given]) => [key, decode(given.slice(1, -1))])),
  name,
});
const encode = (text) => text.replace(/[&<>"]/g, (c) => "&#" + c.charCodeAt(0) + ";");

// The renderer drops a space that opens a <tspan> or link after text. It keeps one that doesn't break.
function spaced(svg) {
  const parts = svg.match(/<!--[^]*?-->|<!\[CDATA\[[^]*?\]\]>|<(?:"[^"]*"|'[^']*'|[^>"'])*>|[^<]+/g) ?? [];
  // Inside a <text>: its open elements, and the character before with how deep it is.
  const open = [];
  let [before, deep] = ["", 0];
  // A space counts only once text follows it, and so does leaving out the spaces after it.
  let held = [];
  // Whether it has spaces that count only if they are all kept.
  let wide = false;
  parts.forEach((part, i) => {
    const [, end, name] = /^<(\/?)([\w:.-]+)/.exec(part) ?? [];
    if (name) {
      if (end) {
        open.pop();
        if (!open.length && /[ \t\r\n]/.test(before)) wide = true;
        if (!open.length) before = "";
      }
      else if ((open.length || name === "text") && !part.endsWith("/>")) {
        if (!open.length) [before, held] = ["", []];
        const around = open.at(-1);
        const space = /\sxml:space\s*=\s*["'](\w*)/.exec(part)?.[1];
        open.push({
          kept: space ? space === "preserve" : around?.kept,
          hidden: around?.hidden || /^(?:title|desc|style|script|metadata)$/.test(name),
        });
      }
      return;
    }
    if (!open.length || open.at(-1).hidden || part.startsWith("<!--")) return;
    const cdata = /^<!\[CDATA\[([^]*)\]\]>$/.exec(part)?.[1];
    const given = cdata ?? decode(part);
    const shown = single(given);
    if (!shown) return;
    if (shown !== given) parts[i] = encode(shown);
    if (/[\t\r\n]/.test(shown) || (!open.at(-1).kept && (/ {2}/.test(shown) || (shown.startsWith(" ") && /^ ?$/.test(before))))) wide = true;
    const rest = shown.replace(/^[ \t\r\n]+/, "");
    if (!open.at(-1).kept && rest !== shown) {
      if (held.length) held.push([i, encode(rest)]);
      else if (before && !/[ \t\r\n]/.test(before) && open.length > deep) held.push([i, "&#160;" + encode(rest)]);
    }
    if (rest) {
      for (const [at, text] of held) parts[at] = text;
      held = [];
    }
    [before, deep] = [shown.at(-1), open.length];
  });
  return { svg: parts.join(""), wide };
}

// Mermaid's own CSS sets much that never applied to a picture, so there only its values are checked.
// size: undefined if it has a viewBox.
function supported(svg, handwritten, size) {
  const missing = new Set();
  const byId = new Map();
  const elements = [];
  let within = false;
  for (const [tag, , , name, attributes] of svg.matchAll(tags)) {
    if (tag.startsWith("</t")) within = false;
    if (!name) continue;
    const element = read(name, attributes);
    if (element.id !== undefined && !byId.has(element.id)) byId.set(element.id, element);
    if (name === "text") within = !tag.endsWith("/>");
    elements.push([element, within]);
  }
  const top = elements[0][0];
  const target = (element) => byId.get((element.href ?? element["xlink:href"] ?? "").trim().slice(1));
  // What an element is in the table above.
  function kinds(element, within) {
    const { name, x, y, dx, dy } = element;
    if (element === top) return ["root"];
    if (name === "a" && within) return ["text a"];
    if (name === "tspan" && (x ?? y ?? dx ?? dy) !== undefined) return [name, "placed tspan"];
    if (name === "use" && target(element)?.name === "symbol") return [name, "symbol use", ...(parseFloat(x) || parseFloat(y) ? ["moved use"] : [])];
    return [name];
  }
  // The same by name, class and ID, so that a rule needn't look at every element.
  const index = new Map();
  for (const [element, within] of elements)
    for (const key of ["*", element.name, "#" + element.id, ...(element.class ?? "").split(/\s+/).map((one) => "." + one)]) {
      if (!index.has(key)) index.set(key, new Set());
      for (const kind of kinds(element, within)) index.get(key).add(kind);
    }
  function chosen(selector) {
    const last = selector.replace(/\[[^\]]*\]|:[^\s>+]*/g, "").trim().split(/[\s>+]+/).at(-1);
    const sets = (last.match(/[.#]?[^.#]+/g) ?? ["*"]).map((key) => index.get(key) ?? new Set());
    return [...sets[0]].filter((kind) => sets.every((set) => set.has(kind)));
  }
  const marked = /marker(?:-start|-mid|-end)?\s*[:=]/.test(svg);
  const lined = /underline|overline|line-through/.test(svg);
  const [starts, reversed] = [new Set(), new Set()];
  // The sizes CSS gives the whole picture, and its transform.
  const own = {};
  let background, turn, layer, pre;
  const refuse = (what) => void missing.add(what);

  // Undefined for what a browser would skip.
  function value(name, given) {
    const [, text, important] = /^([^]*?)\s*(!\s*important)?$/i.exec(given.trim());
    if (name === "font-family") return given;
    if (/^(?:initial|unset|revert|revert-layer)$/i.test(text)) return refuse(text.toLowerCase()), given;
    const paint = /^(?:fill|stroke|color|(?:stop|flood|lighting)-color|background|background-color)$/.test(name);
    let odd = false;
    const skip = (what) => {
      odd = true;
      refuse(what);
    };
    const reference = (part) => {
      const id = /^url\(\s*(["']?)#([^\s"'()\\%]+)\1\s*\)$/i.exec(part)?.[2];
      if (!id) {
        if (/^url\(\s*["']?\s*#/i.test(part)) skip(part.slice(0, 40));
        return part;
      }
      const target = byId.get(id)?.name;
      // Without its filter a shape would be left out.
      if (name === "filter" && !target) refuse("filter: " + part.slice(0, 40));
      const wanted = paint ? /^(?:(?:linear|radial)Gradient|pattern)$/ : { "clip-path": /^clipPath$/, mask: /^mask$/, filter: /^filter$/ }[name];
      // A browser ignores a reference to something else, but the renderer leaves out the shape.
      if (target && wanted && !wanted.test(target)) return paint ? "" : "none";
      if (name === "marker-start") starts.add(id);
      return "url(#" + id + ")";
    };
    // Strings stay as they are.
    let result = text.replace(
      /"[^"]*"|'[^']*'|\burl\((?:\s*(?:"[^"]*"|'[^']*')\s*|[^)]*)\)|\b((?:rgb|hsl)a?)\(([^()]*)\)|([a-z][\w-]*)\(|#[\da-f]+|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?((?!e[-+]?\d)[a-z]+)|[a-z][\w-]*/gi,
      (part, model, inside, call, unit) => {
        if (/^url\(/i.test(part)) return reference(part);
        if (model) return colour(model, inside) ?? (skip(model.toLowerCase() + "(" + inside.trim().slice(0, 40) + ")"), part);
        if (call && !known.has(call.toLowerCase())) skip(call.toLowerCase() + "()");
        if (unit) {
          if (!units.has(unit.toLowerCase())) skip("the unit " + unit);
          // The only lengths and angles a transform takes in SVG.
          if (name === "transform") return /^(?:px|deg)$/i.test(unit) ? part.slice(0, -unit.length) : (refuse(unit + " in transform"), part);
          return part.toLowerCase();
        }
        // The renderer reads words in one case only, and these have capitals in them.
        if (/rendering|interpolation/.test(name)) return part;
        const word = part.toLowerCase();
        if (!paint) return word === "skewx(" ? "skewX(" : word === "skewy(" ? "skewY(" : word;
        return word === "currentcolor" ? (name === "color" ? "inherit" : "currentColor") : word === "rebeccapurple" ? "#663399" : word;
      },
    );
    if (paint) result = result.trim() || "none";
    if (/^(?:mask|clip-path)$/.test(name) && /^url\(#[^()]*\)\s*\S/.test(result)) refuse(name + ": " + text.slice(0, 40));
    if (keywords[name] && !keywords[name].has(result)) return;
    // It leaves out a clip with the word itself.
    if (name === "transform" && result === "none") return "translate(0)";
    if (name === "font-size" && sizes[result]) result = sizes[result] + "px";
    // Its word for sharp edges is a browser's for smooth ones.
    if (name === "image-rendering" && result !== "inherit") result = /^(?:pixelated|crisp-edges)$/i.test(result) ? "optimizeSpeed" : "optimizeQuality";
    if (name === "white-space" && /^(?:pre|break)/.test(result)) pre = name + ": " + text.slice(0, 40);
    if (name === "overflow" && result === "clip") result = "hidden";
    if (paint && !odd && !name.startsWith("background")) {
      const shape = name === "fill" || name === "stroke";
      const [, url, word] = /^(url\(#[^()]*\))?\s*([^\s()]*)$/.exec(result) ?? [];
      const plain = colours.has(word) || /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(word) ||
        (word === "none" && shape) || (word === "currentColor" && !/^(?:flood|lighting)/.test(name));
      if (url ? !shape || (word && !plain) : !plain && word !== "inherit")
        refuse(name + ": " + text.slice(0, 40));
    }
    // The same of the two weights it has, for one it can't read.
    if (name === "font-weight" && /^\d+$/.test(text) && text % 100) return String(text > 500 ? 700 : 400) + (important ? " !important" : "");
    if (name === "transform" && text.includes("%")) refuse("% in transform");
    const skipped = handwritten ? ignored[name] : undefined;
    // It reads paint-order for shapes, but not for text.
    if (skipped?.test(text) && (name !== "paint-order" || svg.includes("<text"))) refuse(name + ": " + text.slice(0, 40));
    return result + (important ? " !important" : "");
  }

  function font(given) {
    const [, text, important = ""] = /^([^]*?)\s*(!\s*important)?$/i.exec(given);
    const size = "(?:[\\d.]+(?:px|pt|pc|em|ex|in|cm|mm|%)|(?:xx?-)?(?:small|large)|medium|smaller|larger)";
    const parts = new RegExp("^((?:(?:normal|italic|oblique|small-caps|bold|bolder|lighter|[1-9]00)\\s+)*)(" + size + ")(?:\\s*/\\s*[\\w.%]+)?\\s+(\\S[^]*)$", "i").exec(text);
    if (!parts) return refuse("font: " + text.slice(0, 40)), "";
    const pick = (words) => parts[1].match(words)?.[0] ?? "normal";
    return [
      ["font-style", pick(/italic|oblique/i)], ["font-variant", pick(/small-caps/i)],
      ["font-weight", pick(/bolder|bold|lighter|\d+/i)], ["font-size", parts[2]], ["font-family", parts[3]],
    ].map(([name, v]) => name + ":" + value(name, v) + (important && " !important")).join(";");
  }

  function check(kinds, name, given) {
    const kind = kinds.find((kind) => misread[name]?.[0].test(kind));
    if (kind && !harmless(name, given)) refuse(`${name} on <${kind.split(" ").at(-1)}>`);
    // The background isn't part of what these apply to.
    if (kinds.includes("root") && /^(?:opacity|filter|mask|clip-path|mix-blend-mode|display|visibility)$/.test(name) && !(name === "visibility" ? /^visible/i.test(given) : harmless(name, given)))
      layer = name;
  }

  // root: how much these declarations weigh, if they are for the picture as a whole.
  // kinds: what they are for.
  function declarations(items, root, kinds) {
    const kept = [];
    for (const { text } of items) {
      if (text === undefined) {
        refuse("nested CSS rules");
        continue;
      }
      const colon = text.indexOf(":");
      const name = text.slice(0, colon).trim().toLowerCase().replace(/^-webkit-(?=opacity$|filter$|mask|clip-path$|writing-mode$|transform(?:-origin)?$)/, "");
      const given = text.slice(colon + 1).trim();
      if (colon < 1 || !given || name.startsWith("--")) continue;
      if (name === "marker") {
        for (const at of ["-start:", "-mid:", "-end:"]) kept.push(name + at + value(name + at.slice(0, -1), given));
        continue;
      }
      check(kinds, name, given);
      if (name === "transform") check(kinds, "CSS transform", given);
      if (/^(?:(?:min|max)-)?(?:width|height)$|^aspect-ratio$/.test(name)) {
        if (kinds.includes("svg")) refuse("CSS " + name);
        const [, size, important] = /^([^]*?)\s*(!\s*important)?$/i.exec(given);
        const weight = important ? Infinity : root;
        if (root && !(own[name]?.weight > weight)) own[name] = { weight, size };
      }
      if (root && name === "transform") {
        if (root === inline) turn = value(name, given);
        else if (!/^none$/i.test(given)) refuse("transform on <svg>");
        continue;
      }
      if (!presentation.has(name) && (root || !geometry.has(name)) && /^(?:none|normal|auto|0|0 0)$/i.test(given)) continue;
      if (name === "font") kept.push(font(given));
      else if (presentation.has(name)) {
        const read = value(name, given);
        if (read !== undefined) kept.push(name + ":" + read);
      }
      else if (!handwritten || idle.test(name) || defaults[name]?.test(given) ||
        (name === "text-decoration-color" && !lined)) continue;
      else if (root && /^background(?:-color)?$/.test(name)) {
        const fill = value(name, given).replace(/\s*!important$/, "");
        if (/\s|\(|currentColor/.test(fill) || (background && background !== fill)) refuse("CSS " + name);
        else if (!/^(?:none|transparent)$/i.test(fill)) background = fill;
      } else if (!outer.test(name) || (root ? /^[bp]/ : /^[who]/).test(name)) refuse("CSS " + name);
    }
    return kept.filter(Boolean).join(";");
  }

  const inline = 1e9;
  // How specific a selector of one element is, plus one, or 0 if it isn't for this element.
  function weigh(selector, element) {
    const [, name, rest] = /^([\w-]*)((?:[.#][\w-]+)*)$/.exec(selector) ?? [];
    if (rest === undefined || (name && name !== element.name)) return 0;
    const parts = rest.match(/[.#][\w-]+/g) ?? [];
    const fits = parts.every((part) => (part[0] === "#" ? [element.id] : (element.class ?? "").split(/\s+/)).includes(part.slice(1)));
    return fits ? parts.reduce((sum, part) => sum + (part[0] === "#" ? 1e6 : 1e3), name ? 2 : 1) : 0;
  }

  function rules(items) {
    let css = "";
    for (const { start, items: inner, text } of items) {
      if (text !== undefined) continue;
      if (start[0] === "@") {
        const [, name, query] = /^@([\w-]*)\s*([^]*)$/.exec(start);
        if (/^(?:font-face|property|page|(?:-\w+-)?keyframes)/i.test(name)) continue;
        if (/^media$/i.test(name) && /^(?:screen|all|\(\s*prefers-(?:color-scheme\s*:\s*light|reduced-motion\s*:\s*no-preference)\s*\))$/i.test(query)) css += rules(inner);
        else if (!/^media$/i.test(name) || !/^(?:print|\(\s*prefers-(?:color-scheme\s*:\s*dark|reduced-motion(?:\s*:\s*reduce)?|contrast\s*:\s*more)\s*\))$/i.test(query))
          refuse("@" + name);
        continue;
      }
      // Commas inside :is() and [] don't end a selector.
      for (const selector of start.match(/(?:\([^)]*\)|\[[^\]]*\]|[^,])+/g) ?? []) {
        const one = selector.trim();
        // Nothing is ever hovered, focused or selected in a picture, and shapes have no ::before.
        // Inside :not() or :is() such a state doesn't rule the selector out.
        const bare = one.replace(/\[[^\]]*\]/g, "").replace(/^([^(]*)\([^]*\)/, "$1");
        if (/::|:(?:before|after|hover|active|focus(?:-\w+)?|visited|target|checked)\b/.test(bare)) continue;
        const kept = declarations(inner, one === ":root" ? 1e3 : weigh(one, top), chosen(one));
        if (!kept) continue;
        if (handwritten) {
          const odd = one.replace(/\[[\w-]+(?:[~|]?=(?:"[^"]*"|'[^']*'|[\w-]+))?\]/g, "").match(/~|\[|\\|:(?!first-child\b)[\w-]+|&/);
          if (odd) refuse("the selector " + one.slice(0, 40));
          if (/!important/.test(kept)) refuse("!important");
        }
        css += one + "{" + kept + "}";
      }
    }
    return css;
  }

  const levelled = svg.includes("alignment-baseline");
  const anchored = /text-anchor\s*[:=]\s*["']?\s*(?:middle|end)/i.test(svg);
  const spaces = svg.includes("color-interpolation-filters");
  let at = 0;
  // The <text> with a textLength this is in, and the colours its filter counts in.
  let stretched = false;
  let space;
  // The width and height of the symbol this is in.
  let box;
  let result = svg.replace(tags,
    (tag, type, css, name, attributes) => {
      if (css !== undefined) {
        // The renderer reads only the type. A browser also leaves out CSS for another medium.
        if (/\stype\s*=\s*["'](?!text\/css["']|["'])/i.test(type)) return "";
        const medium = /\smedia\s*=\s*["']([^"']*)/i.exec(type)?.[1].trim();
        if (medium && !/^(?:all|screen)$/i.test(medium)) return refuse("media=" + medium.slice(0, 40)), "";
        const plain = css.split(/<!\[CDATA\[([^]*?)\]\]>/).map((part, i) => (i % 2 ? part : decode(part))).join("");
        return "<style>" + encode(rules(parse(plain))) + "</style>";
      }
      if (!name) {
        if (tag.startsWith("</s")) box = undefined;
        return tag;
      }
      const root = !at;
      const [element, within] = elements[at++];
      const is = kinds(element, within);
      // A browser leaves out what needs an extension it lacks, as Illustrator writes for itself.
      if (/^(?:\w+:)?foreignObject$/.test(name) && !/^(?!.*(?:xhtml|MathML)).*\S/s.test(element.requiredExtensions ?? "")) refuse("foreignObject");
      const symbol = name === "use" && target(element);
      if (name === "symbol") box = (element.viewBox ?? "").trim().split(/[\s,]+/).slice(2).map(Number);
      if (name === "text") stretched = element.textLength !== undefined;
      else if (/^(?:tspan|textPath|a)$/.test(name) && within && (stretched || (name === "tspan" && element.textLength !== undefined && (anchored || svg.includes("lengthAdjust")))))
        refuse("textLength with <" + name + ">");
      // It takes this colour for one of linearRGB already.
      let linear = false;
      const own = (key) => element[key] ?? new RegExp("(?:^|[;\\s])" + key + "\\s*:\\s*([^;]+)", "i").exec(element.style ?? "")?.[1].trim();
      if (name === "text" && stretched && !/^start$/i.test(own("text-anchor") ?? (anchored ? "" : "start"))) refuse("textLength with text-anchor");
      if (name === "filter") space = own("color-interpolation-filters");
      if (/^fe(?:Diffuse|Specular)Lighting$/.test(name) && !/^sRGB$/i.test(own("color-interpolation-filters") ?? space ?? "")) {
        // A style sheet or an element around the filter may have set another.
        linear = !spaces || (own("color-interpolation-filters") ?? space) !== undefined;
        const light = own("lighting-color") ?? "white";
        if (!/^(?:white|black|red|lime|blue|yellow|aqua|cyan|magenta|fuchsia)$/i.test(light) && !(linear && /^(?:#|rgb|hsl)/i.test(element["lighting-color"]))) refuse("lighting-color: " + light.slice(0, 40));
      }
      let more = "";
      // Without a size on <use>, a symbol's own counts.
      if (symbol?.name === "symbol")
        for (const side of ["width", "height"])
          if (element[side] === undefined && symbol[side]) more += ` ${side}="${encode(symbol[side])}"`;
      // Only lines and paths have markers, though a shape can inherit one.
      const unmarked = marked && /^(?:rect|circle|ellipse)$/.test(name) ? "marker-start:none;marker-mid:none;marker-end:none" : "";
      // It lets text inside take this over, unlike a browser.
      if (levelled && /^(?:text|tspan|textPath|a)$/.test(name) && element["alignment-baseline"] === undefined) more += ' alignment-baseline="baseline"';
      // Figma writes this as CSS, but it is read only as an attribute.
      const alpha = name === "mask" && element["mask-type"] === undefined && /^alpha$/i.test(own("mask-type"));
      if (alpha) more += ' mask-type="alpha"';
      if (unmarked && element.style === undefined) more += ` style="${unmarked}"`;
      if (name === "image" && (element.width === undefined) !== (element.height === undefined) && /^\s*data:/i.test(element.href ?? element["xlink:href"]))
        refuse("<image> without a " + (element.width === undefined ? "width" : "height"));
      return "<" + name + more + attributes.replace(/([\w:.-]+)(\s*=\s*)("[^"]*"|'[^']*')/g, (whole, key, equals, quoted) => {
        const given = decode(quoted.slice(1, -1));
        let next = given;
        check(is, key, given);
        // Nothing is shown at this size, but the renderer reads it as no size.
        if ((/^(?:width|height)$/.test(key) && (/^(?:svg|fe\w+)$/.test(root ? "" : name) || symbol?.name === "symbol") && parseFloat(given) === 0) || (symbol?.name === "symbol" && given === "auto") ||
          (key === "viewBox" && given.trim().split(/[\s,]+/).slice(2).some((side) => parseFloat(side) === 0))) refuse(`${key}="${given.slice(0, 40)}"`);
        // A link in text has no place of its own, and text on a path only that.
        if (within && ((name === "a" && /^(?:d?[xy]|rotate|textLength|lengthAdjust)$/.test(key)) || (name === "textPath" && /^(?:d?[xy]|rotate)$/.test(key)))) return "";
        // The first of a repeated ID counts, but the renderer takes the last.
        if (key === "id" && byId.get(given) !== element && /^(?:(?:linear|radial)Gradient|pattern|clipPath|mask|filter|marker|symbol)$/.test(name)) return "";
        if (key === "style") next = [declarations(parse(alpha ? given.replace(/mask-type\s*:\s*alpha/i, "") : given), root && inline, is), unmarked].filter(Boolean).join(";");
        else if (key === "transform" && root) {
          turn ??= given;
          return "";
        // Browsers prefer href, dropped requiredFeatures, and read xml:space only on text.
        } else if ((key === "xlink:href" && element.href !== undefined) || key === "requiredFeatures" ||
          (key === "xml:space" && !/^(?:text|tspan|textPath|a)$/.test(name))) return "";
        else if (/^(?:xlink:)?href$/.test(key)) {
          // An SVG in here would need all of these checks as well.
          if (/image$/i.test(name) && /^\s*data:(?!image\/(?:png|jpe?g|gif)\s*[;,])/i.test(given)) refuse(given.trim().slice(5, 40).split(/[;,]/)[0] + " images");
        } else if (key === "transform" && given.trim() === "none") return "";
        else if (name === "textPath" && (key === "path" || (key === "side" && given.trim() === "right"))) refuse(key + " on <textPath>");
        else if (key === "transform-origin") refuse(key);
        else if (key === "orient" && given === "auto-start-reverse") {
          // The same as auto, but at the start of a line.
          reversed.add(element.id ?? "");
          next = "auto";
        } else if (key === "preserveAspectRatio" && (/^\s*defer/.test(given) || (name === "marker" && /^\s*xM.*slice/.test(given)))) refuse(key + ": " + given.slice(0, 40));
        else if (!given.trim() && presentation.has(key)) return "";
        else if (key !== "transform" && (presentation.has(key) || lengths.has(key))) next = value(key, given);
        if (linear && key === "lighting-color" && next.startsWith("#"))
          next = "#" + (next.length < 7 ? next.slice(1, 4).replace(/./g, "$&$&") : next.slice(1, 7)).replace(/../g, (part) => {
            const c = parseInt(part, 16) / 255;
            return hex(c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
          });
        // Of the symbol, where the renderer takes the whole picture.
        if (box && name !== "symbol" && /^[-+\d.]+%$/.test(next) && (key === "stroke-width" || (geometry.has(key) || /^(?:d[xy]|[xy][12])$/.test(key)) && /^(?:rect|circle|ellipse|line|image|use|text|tspan|svg)$/.test(name))) {
          const [w, h] = box;
          if (!(w && h)) refuse("% in a <symbol> without a viewBox");
          next = String((parseFloat(next) / 100) * (/^(?:d?x|x\d|cx|rx|width)$/.test(key) ? w : /^(?:d?y|y\d|cy|ry|height)$/.test(key) ? h : Math.hypot(w, h) / Math.SQRT2));
        }
        if (next === undefined) return "";
        return next === given ? whole : key + equals + '"' + encode(next) + '"';
      }) + ">";
    },
  );
  if ([...reversed].some((id) => starts.has(id))) refuse("auto-start-reverse at the start of a line");
  const { svg: written, wide } = spaced(result);
  if (wide && pre && handwritten) refuse(pre);
  // On a white page a white one looks the same either way.
  if (background && layer && !/^(?:white|#f+)$/i.test(background)) refuse(layer + " with a background");
  if (turn?.trim() && turn !== "none") {
    // Around the middle, as a browser does. Lengths would be in the page's units, not the picture's.
    const n = "[-+\\d.e]+";
    const plain = new RegExp(`^(?:[\\s,]*(?:(?:rotate|skew[XY])\\(\\s*${n}\\s*\\)|scale\\(\\s*${n}(?:[\\s,]+${n})?\\s*\\)|matrix\\(\\s*(?:${n}[\\s,]+){4}0[\\s,]+0\\s*\\)))+[\\s,]*$`);
    if (!plain.test(turn) || background || layer === "filter" || !/^\s*(?:xMidYMid(?:\s+(?:meet|slice))?\s*)?$/.test(top.preserveAspectRatio ?? "")) refuse("transform on <svg>");
    const [x, y, width, height] = size === undefined ? top.viewBox.trim().split(/[\s,]+/).map(Number) : [0, 0, +top.width, +top.height];
    const [cx, cy] = [x + width / 2, y + height / 2];
    turn = ` transform="translate(${cx} ${cy}) ${encode(turn)} translate(${-cx} ${-cy})"`;
  } else turn = undefined;
  const css = {};
  let sized;
  for (const name of ["width", "height"]) {
    const given = own[name]?.size;
    if (given === undefined) continue;
    if (/^auto$|%$/i.test(given) && parseFloat(given) !== 0) sized ??= "CSS " + name;
    // Only a style attribute may leave out the unit.
    else if (own[name].weight >= inline || !/^[\d.]*[1-9][\d.]*$/.test(given)) css[name] = given;
  }
  if (size !== undefined)
    for (const [name, { size: given }] of Object.entries(own)) {
      const [, limit, side] = /^(min|max)-(\w+)$/.exec(name) ?? [];
      if (/^(?:width|height)$/.test(name) || /^(?:0|none|auto)$|%$/i.test(given)) continue;
      const most = /^([\d.]+)px$/i.exec(given)?.[1];
      if (!most || (limit === "min" ? most > +top[side] : most < +top[side])) refuse("CSS " + name + " without a viewBox");
    }
  return { svg: written, background, sized, css, turn, missing: [...missing].slice(0, 5).join(", ") };
}

// Whether anything shows past the right or bottom edge. The outer half of a thin frame may.
function cropped(Resvg, drawing) {
  const over = (box, by) => box && (box.x + box.width > drawing.width + by || box.y + box.height > drawing.height + by);
  const box = drawing.getBBox();
  if (!over(box, 2)) return false;
  const [width, height] = [Math.max(drawing.width, box.x + box.width), Math.max(drawing.height, box.y + box.height)].map(Math.ceil);
  // That box counts what is clipped or transparent too, so look at the pixels, unless there are too many.
  if (width * height > 4e6) return true;
  const whole = new Resvg(drawing.toString().replace(/^<svg [^>]*?viewBox="[^"]*"/, `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"`));
  const shown = over(whole.innerBBox(), 2);
  whole.free();
  return shown;
}

const largest = 3_000_000;
function picture({ Resvg }, { svg: source, width, handwritten, size, unread, css: used }) {
  const font = {
    fontBuffers: fonts, defaultFontFamily: "Arimo", defaultFontSize: 16, sansSerifFamily: "Arimo", serifFamily: "Arimo",
    monospaceFamily: "Arimo", cursiveFamily: "Arimo", fantasyFamily: "Arimo",
  };
  // Only valid XML gets past this, which is what the checks read.
  new Resvg(source, { font }).free();
  const missing = unknown(source);
  if (missing.length) return { missing: missing.slice(0, 5).join(" ") };
  const { svg: flat, background, sized, css, turn, missing: unsupported } = supported(source, handwritten, size);
  // The server lays it out again with these.
  if (!used && Object.keys(css).length) return { css };
  if (unsupported || unread) return { unsupported: unsupported || unread };
  let svg = flat;
  if (turn) {
    // A browser cuts it off at its edges before turning it.
    const drawing = new Resvg(flat, { font });
    const box = drawing.getBBox();
    const outside = box && (box.x < -2 || box.y < -2 || box.x + box.width > drawing.width + 2 || box.y + box.height > drawing.height + 2);
    drawing.free();
    if (outside) return { unsupported: "transform on <svg>" };
    svg = flat.replace("<svg", () => "<svg" + turn);
  }
  for (;;) {
    const drawing = new Resvg(svg, { font, background, fitTo: { mode: "width", value: width } });
    if (size !== undefined && (size || sized) && cropped(Resvg, drawing)) return { unsupported: (size || sized) + " without a viewBox" };
    const image = drawing.render();
    const png = image.asPng();
    image.free();
    drawing.free();
    if (png.length <= largest || width < 2) return { png };
    // Noise hardly compresses, so its size follows its area.
    width = Math.floor(width * Math.min(0.9, Math.sqrt(largest / png.length) * 0.95));
  }
}

import("data:text/javascript;base64," + Buffer.from(engine).toString("base64")).then(async (resvg) => {
  await resvg.initWasm(wasm);
  parentPort.on("message", async (job) => {
    try {
      parentPort.postMessage("source" in job ? { svg: await diagram(job.source) } : picture(resvg, job));
    } catch (error) {
      // Anything but a plain error, such as a wasm trap, may leave the engine broken.
      parentPort.postMessage({ error: String(error?.message ?? ""), broken: error?.name === "RuntimeError" || error?.name === "RangeError" });
    }
  });
  parentPort.postMessage({});
});
