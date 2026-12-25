// server/pictures.ts runs this as text in a worker of its own. Neither Mermaid nor resvg can be
// interrupted, but a worker can be ended.
// oxlint-disable-next-line typescript/no-require-imports -- It has no modules to import from.
const { parentPort, workerData } = require("node:worker_threads");
// oxlint-disable-next-line typescript/no-require-imports -- As above.
const { crc32 } = require("node:zlib");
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

const main = characters(fonts[0]);
const covered = new Set(fonts.flatMap((font) => [...characters(font)]));

const entry = (view, tag) => {
  for (let at = 12; ; at += 16) if (view.getUint32(at) === tag) return at;
};
// The characters of the symbol or emoji font with their glyphs, from its table of format 12.
function mapped(view) {
  const cmap = view.getUint32(entry(view, 0x636d6170) + 8);
  let k = 0;
  while (view.getUint16(cmap + view.getUint32(cmap + 8 + 8 * k)) !== 12) k++;
  const table = cmap + view.getUint32(cmap + 8 + 8 * k);
  const found = [];
  for (let at = table + 16; at < table + view.getUint32(table + 4); at += 12)
    for (let from = view.getUint32(at), code = from; code <= view.getUint32(at + 4); code++) found.push([code, view.getUint32(at + 8) + code - from]);
  return found;
}

// The renderer draws a whole label in the first other font that has all its characters. So the symbol and
// emoji fonts keep only what the main one lacks, and the space it needs to hide characters without a width.
// more: other groups of characters with their glyphs, after all of these.
function without(font, more = []) {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const groups = [...mapped(view).filter(([code]) => code === 0x20 || !main.has(code)).flatMap(([code, glyph]) => [code, code, glyph]), ...more];
  // A table with one format 12 list, after everything else.
  const end = Math.ceil(font.length / 4) * 4;
  const size = 16 + 4 * groups.length;
  const table = [1, 0x3000a, 12, 0xc0000, size, 0, groups.length / 3, ...groups];
  const result = new Uint8Array(end + 4 * table.length);
  result.set(font);
  const out = new DataView(result.buffer);
  table.forEach((n, i) => out.setUint32(end + 4 * i, n));
  const record = entry(view, 0x636d6170);
  out.setUint32(record + 8, end);
  out.setUint32(record + 12, 4 * table.length);
  return result;
}

// The renderer draws a sequence such as a flag or keycap next to other text as its separate characters.
// So here every glyph of the emoji font, which is the last one, gets a private character of its own.
const glyphs = 0x100000;
const joined = new Map();
{
  const font = fonts.pop();
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const u16 = (at) => view.getUint16(at);
  const u32 = (at) => view.getUint32(at);
  const letters = new Map(mapped(view).map(([code, glyph]) => [glyph, code]));
  // The ligatures: lookups of type 4, by the glyph they start with.
  const gsub = u32(entry(view, 0x47535542) + 8);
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
  fonts.push(without(fonts.pop()), without(font, [glyphs, glyphs + u16(u32(entry(view, 0x6d617870) + 8) + 4) - 1, 0]));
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
const outlined = /^stroke-(?:width|dash)/;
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
const idle = /^(?:--|-|cursor$|pointer-|user-select|transition|animation|will-change|margin|m(?:ax|in)-|position$|top$|left$|right$|bottom$|z-index|line-height|text-align$|border-radius|box-|outline-(?!style)|color-scheme|print-color|forced-color|touch-action|font-(?:feature|optical|smooth|synthesis|display|language)|text-size-adjust|content$|font-variant-numeric$|flex|gap$|align-(?:items|content|self)|justify-|float|word-break|overflow-(?:wrap|x|y|anchor)|tab-size|hyphens|quotes|contain|object-|aspect-ratio|scroll|resize|appearance|vertical-align|enable-background$|solid-(?:color|opacity)$|shape-(?:padding|margin)$)/;
// Of these, a shape takes only a width, height and outline, and the whole picture only a border and padding.
const outer = /^(?:background|border|padding|outline|width$|height$)/;
// The defaults of what it lacks, as drawing programs write them.
const defaults = { "mask-type": /^luminance$/i, "text-orientation": /^mixed$/i, "text-decoration-style": /^solid$/i };
// Here 0, auto and none replace what the attribute says.
const geometry = words("width height x y rx ry cx cy r d");
const known = words(
  "url rgb rgba hsl hsla matrix translate translatex translatey scale scalex scaley rotate skewx skewy " +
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
  "vector-effect": /^non-/i, "font-variant": /^(?!normal|(?:[a-z]+-nums\s*)+$)/i, "font-weight": /^lighter/i,
  "text-decoration": /^(?!(?:none|underline|overline|line-through|\s)+$)/i,
  "paint-order": /^inherit/i, direction: /^rtl/i, fr: /[1-9]/, display: /^contents/i, "mix-blend-mode": /^plus-l/i, "color-interpolation": /^linear/i,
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
// A browser reads auto, and what isn't a size, as 0 or draws nothing.
const positive = /^\s*\+?\.?\d/;
const inText = "tspan|textPath|text a";
const misread = {
  opacity: [`svg|marker|${inText}`, /^(?:1(?:\.0*)?|100%)$/], filter: [`svg|marker|moved use|${inText}`], mask: [`svg|marker|mask|moved use|${inText}`],
  "clip-path": [`marker|moved use|${inText}`], "mix-blend-mode": [`marker|symbol|symbol use|${inText}`],
  "baseline-shift": ["text"], "writing-mode": [inText, /^(?:horizontal|lr|rl)/i],
  display: ["clipPath|mask|pattern|linearGradient|radialGradient|filter|symbol|fe\\w+|placed tspan", /^(?!none)/i],
  transform: ["svg|symbol"], "CSS transform": ["linearGradient|radialGradient|pattern"], x: ["symbol|feOffset"], y: ["symbol|feOffset"],
  width: ["feOffset", /^100%$/], height: ["feOffset", /^100%$/], primitiveUnits: ["filter", /^userSpaceOnUse$/], operator: ["feComposite", /^(?!lighter)/],
  systemLanguage: [`symbol|${inText}`, /^en$/i], requiredExtensions: [`symbol|${inText}`, /(?!)/], textLength: ["textPath"],
  rx: ["ellipse", positive], ry: ["ellipse", positive],
};
for (const row of Object.values(misread)) row[0] = new RegExp(`^(?:${row[0]})$`);
const harmless = (name, given) => (misread[name]?.[1] ?? none).test(given.replace(/!\s*important\s*$/i, "").trim());
// The sizes a browser gives these words. The renderer counts them from the text around, and "inherit" twice.
const sizes = { inherit: "100%", "xx-small": 9, "x-small": 10, small: 13, medium: 16, large: 18, "x-large": 24, "xx-large": 32, "xxx-large": 48 };

// The primitives of CSS filter functions, and how far they reach. The renderer draws the functions
// themselves only in a box around the shape without its outline, and a straight line not at all.
const pixels = { px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 4 / 3, pc: 16 };
function effects(list) {
  let [markup, reach, plain] = ["", 0, false];
  // Each function names its result, for a shadow after it.
  let [last, next, count] = ["", "SourceGraphic", 0];
  const matrix = (...values) => (markup += `<feColorMatrix type="matrix" values="${values.join(" ")} 0 0 0 1 0" result="${next}"/>`);
  for (const [, name, inside] of list.matchAll(/([a-z-]+)\(([^()]*)\)/g)) {
    [last, next] = [next, "r" + count++];
    const words = inside.trim().split(/\s+/).filter(Boolean);
    if (name === "blur" || name === "drop-shadow") {
      const sizes = [];
      let colour;
      for (const word of words) {
        const [, n, unit] = /^([-+]?[\d.]+(?:e[-+]?\d+)?)([a-z]*)$/.exec(word) ?? [];
        if (n === undefined) colour = word;
        else if (unit ? pixels[unit] : +n === 0) sizes.push(n * (pixels[unit] ?? 1));
        else return;
      }
      const spread = (name === "blur" ? sizes[0] : sizes[2]) ?? 0;
      if (spread < 0 || (name === "blur" ? sizes.length > 1 || colour : sizes.length < 2 || sizes.length > 3 || words.length > sizes.length + 1)) return;
      const [x, y] = name === "blur" ? [0, 0] : sizes;
      if (name !== "blur" && (!colour || colour === "currentcolor")) [colour, plain] = ["black", true];
      if (name === "blur") markup += `<feGaussianBlur stdDeviation="${spread}" result="${next}"/>`;
      // As its parts, because the renderer's <feDropShadow> has the wrong colour in sRGB.
      else markup += `<feGaussianBlur stdDeviation="${spread}"/><feOffset dx="${x}" dy="${y}" result="moved"/><feFlood flood-color="${colour}"/>` +
        `<feComposite in2="moved" operator="in" result="shadow"/><feMerge result="${next}"><feMergeNode in="shadow"/><feMergeNode in="${last}"/></feMerge>`;
      reach += Math.max(Math.abs(x), Math.abs(y)) + 3 * spread;
      continue;
    }
    const [, n, unit] = /^([-+]?[\d.]+(?:e[-+]?\d+)?)(%|[a-z]*)$/.exec(words[0] ?? (name === "hue-rotate" ? "0" : "1")) ?? [];
    if (n === undefined || words.length > 1) return;
    if (name === "hue-rotate") {
      const turn = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 }[unit] ?? (+n === 0 ? 1 : undefined);
      if (!turn) return;
      markup += `<feColorMatrix type="hueRotate" values="${n * turn}" result="${next}"/>`;
      continue;
    }
    const given = unit === "%" ? n / 100 : +n;
    if (given < 0 || (unit && unit !== "%")) return;
    const a = /^(?:grayscale|invert|opacity|sepia)$/.test(name) ? Math.min(1, given) : given;
    const even = (scale, add) => matrix(scale, 0, 0, 0, add, 0, scale, 0, 0, add, 0, 0, scale, 0, add);
    // The first weights are what is left of each colour, and the others what it takes from all three.
    const mix = (left, ...from) => matrix(...from.flatMap((row, i) => [...row.map((part, k) => part * (1 - left) + (i === k ? left : 0)), 0, 0]));
    const grey = [0.213, 0.715, 0.072];
    if (name === "brightness") even(a, 0);
    else if (name === "contrast") even(a, 0.5 - 0.5 * a);
    else if (name === "invert") even(1 - 2 * a, a);
    else if (name === "opacity") markup += `<feComponentTransfer result="${next}"><feFuncA type="linear" slope="${a}"/></feComponentTransfer>`;
    else if (name === "sepia") mix(1 - a, [0.393, 0.769, 0.189], [0.349, 0.686, 0.168], [0.272, 0.534, 0.131]);
    else mix(name === "saturate" ? a : 1 - a, grey, grey, grey);
  }
  return { markup, reach, plain };
}

const hex = (n) => Math.round(Math.min(1, Math.max(0, n)) * 255).toString(16).padStart(2, "0");
// rgb() and hsl() with numbers, % or deg, as #rrggbbaa.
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
// Comments, style sheets with their type and CSS, CDATA, closing tags, and opening tags with their name and attributes.
const tags = /<!--[^]*?-->|<style\b([^>]*)(?<!\/)>([^]*?)<\/style\s*>|<!\[CDATA\[[^]*?\]\]>|<\/[\w:.-]+\s*>|<([\w:.-]+)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
const read = (name, attributes) => ({
  ...Object.fromEntries([...attributes.matchAll(/([\w:.-]+)\s*=\s*("[^"]*"|'[^']*')/g)].map(([, key, given]) => [key, decode(given.slice(1, -1))])),
  name,
});
const encode = (text) => text.replace(/[&<>"]/g, (c) => "&#" + c.charCodeAt(0) + ";");
// The attributes of an element with more at the end of its style.
function styled(attributes, css) {
  const longer = attributes.replace(/(\sstyle\s*=\s*)("[^"]*|'[^']*)/, (whole) => whole + ";" + css);
  return longer === attributes ? ` style="${css}"${attributes}` : longer;
}

// The renderer drops a space that opens a <tspan> or link after text. It keeps one that doesn't break.
// keeps: the white-space value with which the element at this place keeps all its spaces, if it has one.
// own: the value CSS gives that element itself.
function spaced(svg, keeps, own) {
  const parts = svg.match(/<!--[^]*?-->|<!\[CDATA\[[^]*?\]\]>|<(?:"[^"]*"|'[^']*'|[^>"'])*>|[^<]+/g) ?? [];
  // Inside a <text>: its open elements, and the character before with how deep it is and whether it is kept.
  const open = [];
  let [before, deep, solid] = ["", 0, false];
  // A space counts only once text follows it, and so does leaving out the spaces after it.
  let held = [];
  // The value of a part that has spaces a browser keeps and the renderer doesn't, and of the character before.
  let [wide, kept, count] = [undefined, undefined, 0];
  parts.forEach((part, i) => {
    const [, end, name] = /^<(\/?)([\w:.-]+)/.exec(part) ?? [];
    if (name) {
      // <style> isn't counted among the elements.
      const at = end || (name === "style" && !part.endsWith("/>")) ? -1 : count++;
      if (end) {
        open.pop();
        if (!open.length && /[ \t\r\n]/.test(before)) wide ??= kept;
        if (!open.length) before = "";
      }
      else if ((open.length || name === "text") && !part.endsWith("/>")) {
        if (!open.length) [before, solid, held] = ["", false, []];
        const around = open.at(-1);
        const space = /\sxml:space\s*=\s*["'](\w*)/.exec(part)?.[1];
        const read = space ? space === "preserve" : !!around?.kept;
        // CSS for the element itself counts for more than its xml:space, which is all the renderer reads.
        const css = own(at) ?? "";
        const keep = /^(?:normal|nowrap|wrap|collapse|pre-line|preserve-breaks|\s)+$/.test(css) ? false : css === "inherit" ? !!around?.kept : read;
        if (keep !== read) parts[i] = part.replace(/\sxml:space\s*=\s*(?:"[^"]*"|'[^']*')/, "").replace(/^<[\w:.-]+/, `$& xml:space="${keep ? "preserve" : "default"}"`);
        open.push({
          at,
          kept: keep,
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
    const spaces = /^[ \t\r\n]/.test(shown) && /^[ \t\r\n]?$/.test(before);
    // After one that is kept, any other counts too.
    if (spaces && before) wide ??= kept;
    kept = keeps(open.at(-1).at);
    if (/[\t\r\n]/.test(shown) || (!open.at(-1).kept && (/ {2}/.test(shown) || spaces))) wide ??= kept;
    const rest = shown.replace(/^[ \t\r\n]+/, "");
    if (!open.at(-1).kept && rest !== shown) {
      if (held.length) held.push([i, encode(rest)]);
      else if (solid || (before && !/[ \t\r\n]/.test(before) && open.length > deep)) held.push([i, "&#160;" + encode(rest)]);
    }
    if (rest) {
      for (const [at, text] of held) parts[at] = text;
      held = [];
    }
    [before, deep] = [shown.at(-1), open.length];
    // Another space shows after this one.
    solid = open.at(-1).kept && /[ \t\r\n]/.test(before);
  });
  return { svg: parts.join(""), wide };
}

// Where the first frame of a GIF is, and what says whether it has a transparent colour.
function frame(bytes) {
  let at = 13 + (bytes[10] & 128 ? 6 << (bytes[10] & 7) : 0);
  let flags;
  for (; bytes[at] === 0x21; at++) {
    if (bytes[at + 1] === 0xf9) flags = at + 3;
    for (at += 2; bytes[at]; ) at += bytes[at] + 1;
  }
  return { at, flags };
}

// All the data of a PNG as one row of grey, so that something shows if it can be read, however transparent it is.
function solid(bytes) {
  const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  const bits = bytes[24] * ({ 2: 3, 4: 2, 6: 4 }[bytes[25]] ?? 1);
  const passes = bytes[28] ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] : [[0, 0, 1, 1]];
  const size = passes.reduce((sum, [x, y, across, down]) => {
    const wide = Math.ceil((width - x) / across);
    return sum + (wide > 0 ? Math.max(0, Math.ceil((height - y) / down)) * (1 + Math.ceil((wide * bits) / 8)) : 0);
  }, 0);
  const head = Buffer.from(bytes.subarray(0, 33));
  head.writeUInt32BE(size - 1, 16);
  head.writeUInt32BE(1, 20);
  head.set([8, 0, 0, 0, 0], 24);
  head.writeUInt32BE(crc32(head.subarray(12, 29)), 29);
  const parts = [head];
  for (let at = 33; at + 12 <= bytes.length; ) {
    const end = at + 12 + bytes.readUInt32BE(at);
    if (bytes.toString("latin1", at + 4, at + 8) !== "tRNS") parts.push(bytes.subarray(at, end));
    at = end;
  }
  return Buffer.concat(parts);
}

// Whether an embedded photo says that it must be turned. A browser does that.
function askew(bytes, type) {
  const mark = type === "jpeg" ? "Exif\0\0" : "eXIf";
  const start = type === "gif" ? -1 : bytes.indexOf(mark, 0, "latin1");
  if (start < 0) return false;
  const tiff = start + mark.length;
  const read = (at, size) => {
    const part = [...bytes.subarray(tiff + at, tiff + at + size)];
    return (bytes[tiff] === 0x49 ? part.reverse() : part).reduce((sum, byte) => sum * 256 + byte, 0);
  };
  const list = read(4, 4);
  for (let i = 0; i < read(list, 2); i++) if (read(list + 2 + 12 * i, 2) === 0x112) return /^[2-8]$/.test(read(list + 10 + 12 * i, 2));
  return false;
}

// An embedded image with the type its bytes have, because the renderer believes the one it is given, or why it can't be drawn.
function embedded(Resvg, given) {
  const comma = given.indexOf(",");
  const head = given.slice(0, comma < 0 ? 40 : comma).trim();
  const other = { refused: head.slice(5, 40).split(";")[0] + " images" };
  if (comma < 0 || !/^data:image\/(?!svg)/i.test(head)) return other;
  const data = given.slice(comma + 1).replace(/%([\da-f]{2})/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
  const bytes = Buffer.from(data, /;\s*base64$/i.test(head) ? "base64" : "latin1");
  const start = bytes.toString("hex", 0, 4);
  const type = start === "89504e47" ? "png" : start === "47494638" ? "gif" : start.startsWith("ffd8ff") ? "jpeg" : "";
  if (!type) return /^data:image\/(?:png|jpe?g|gif)\b/i.test(head) ? { refused: "a damaged image" } : other;
  if (askew(bytes, type)) return { refused: "an image turned by its EXIF data" };
  const write = (bytes) => `data:image/${type};base64,` + bytes.toString("base64");
  const shows = (href) => {
    const drawing = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><image width="16" height="16" preserveAspectRatio="none" href="${href}"/></svg>`);
    const image = drawing.render();
    const found = image.pixels.some((part) => part);
    image.free();
    drawing.free();
    return found;
  };
  const href = write(bytes);
  const { at, flags } = type === "gif" ? frame(bytes) : {};
  // The renderer stretches that frame over the whole image.
  if (bytes[at] === 0x2c && bytes.toString("hex", at + 1, at + 9) !== "00000000" + bytes.toString("hex", 6, 10)) return { refused: "a GIF with a smaller first frame" };
  if (shows(href)) return { href };
  if (type === "jpeg") return { refused: "a CMYK or damaged JPEG image" };
  // Nothing shows of one that is transparent all over either.
  if (flags) bytes[flags] &= ~1;
  return shows(write(type === "png" && bytes.length > 33 ? solid(bytes) : bytes)) ? { href } : { refused: "a damaged image" };
}

// The renderer sizes a curve by its control points, and a browser by what it draws. So this cuts the curves that
// have those outside the path's own box into pieces that don't. d: undefined if there are none.
// mid: whether it marks other places in the middle than a browser: inside an arc, or not where one of several
// parts closes. lone: whether a part is only a place to start, where a browser puts a marker too. single: whether that is all.
function tighter(given) {
  const number = /[\s,]*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)/iy;
  const [flag, letter] = [/[\s,]*([01])/y, /[\s,]*([a-z])/iy];
  const counts = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };
  let at = 0;
  const next = (kind) => {
    kind.lastIndex = at;
    const found = kind.exec(given);
    if (found) at = kind.lastIndex;
    return found?.[1];
  };
  // Each command with its points, and the four of a curve.
  const parts = [];
  let [here, start, command, before, control, mid] = [[0, 0], [0, 0], "", "", undefined, false];
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const cubic = (...points) => {
    parts.push({ name: "C", points, curve: [here, ...points] });
    here = points[2];
  };
  const quadratic = (by, to) => {
    parts.push({ name: "Q", points: [by, to], curve: [here, mix(here, by, 2 / 3), mix(to, by, 2 / 3), to] });
    here = to;
  };
  const line = (to) => parts.push({ name: "L", points: [(here = to)] });
  function arc([rx, ry, turn, large, sweep], to) {
    [rx, ry] = [Math.abs(rx), Math.abs(ry)];
    if (to[0] === here[0] && to[1] === here[1]) return;
    if (!rx || !ry) return line(to);
    const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
    const [dx, dy] = [(here[0] - to[0]) / 2, (here[1] - to[1]) / 2];
    // On a circle of 1 around 0: half of the way between the ends, and the middle.
    let [x, y] = [(cos * dx + sin * dy) / rx, (cos * dy - sin * dx) / ry];
    const far = Math.hypot(x, y);
    if (far > 1) [rx, ry, x, y] = [rx * far, ry * far, x / far, y / far];
    const off = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, 1 / (x * x + y * y) - 1));
    const [cx, cy] = [off * y, -off * x];
    const from = Math.atan2(y - cy, x - cx);
    let by = Math.atan2(-y - cy, -x - cx) - from;
    if (sweep === 1 && by < 0) by += 2 * Math.PI;
    if (sweep === 0 && by > 0) by -= 2 * Math.PI;
    // As many as the renderer makes.
    const count = Math.ceil((Math.max((11.163 * Math.max(rx, ry)) ** (1 / 6), 3.999999) * Math.abs(by)) / (2 * Math.PI));
    if (count > 1) mid = true;
    const middle = mix(here, to, 0.5);
    const place = (x, y) => [middle[0] + cos * rx * (x + cx) - sin * ry * (y + cy), middle[1] + sin * rx * (x + cx) + cos * ry * (y + cy)];
    const step = by / count;
    const arm = (4 / 3) * Math.tan(step / 4);
    for (let i = 0; i < count; i++) {
      const [a, b] = [from + i * step, from + (i + 1) * step];
      cubic(place(Math.cos(a) - arm * Math.sin(a), Math.sin(a) + arm * Math.cos(a)), place(Math.cos(b) + arm * Math.sin(b), Math.sin(b) - arm * Math.cos(b)),
        i === count - 1 ? to : place(Math.cos(b), Math.sin(b)));
    }
  }
  read: for (;;) {
    const found = next(letter);
    if (found) command = found;
    const key = command.toLowerCase();
    if (!(key in counts) || (!found && key === "z") || (!parts.length && key !== "m")) break;
    const numbers = [];
    while (numbers.length < counts[key]) {
      const n = next(key === "a" && (numbers.length === 3 || numbers.length === 4) ? flag : number);
      if (n === undefined || Math.abs(n) > 1e30) break read;
      numbers.push(+n);
    }
    const [ox, oy] = command === key ? here : [0, 0];
    const points = [];
    if (key !== "a") for (let i = 0; i + 1 < numbers.length; i += 2) points.push([numbers[i] + ox, numbers[i + 1] + oy]);
    const mirrored = (kinds) => (kinds.includes(before) ? mix(control, here, 2) : here);
    if (key === "m") {
      parts.push({ name: "M", points: [(start = here = points[0])] });
      command = command === "m" ? "l" : "L";
    } else if (key === "z") {
      parts.push({ name: "Z", points: [] });
      here = start;
    } else if (key === "l") line(points[0]);
    else if (key === "h") line([numbers[0] + ox, here[1]]);
    else if (key === "v") line([here[0], numbers[0] + oy]);
    else if (key === "a") arc(numbers, [numbers[5] + ox, numbers[6] + oy]);
    else {
      if (key === "s") points.unshift(mirrored("cs"));
      if (key === "t") points.unshift(mirrored("qt"));
      control = points.at(-2);
      if (points.length === 3) cubic(...points);
      else quadratic(...points);
    }
    before = key;
  }
  const names = parts.map(({ name }) => name).join("");
  // Closed, with another part or more of this one after it.
  if (names.includes("Z") && (names.lastIndexOf("M") > 0 || names.indexOf("Z") < names.length - 1)) mid = true;
  const single = names === "M";
  const lone = !single && (names.includes("MM") || names.endsWith("M"));
  // Where a curve turns along one axis, between its ends.
  const turns = ([a, b, c, d]) => [0, 1].flatMap((i) => {
    const [p, q, r] = [d[i] - 3 * c[i] + 3 * b[i] - a[i], 2 * (c[i] - 2 * b[i] + a[i]), b[i] - a[i]];
    const root = -(q + (q < 0 ? -1 : 1) * Math.sqrt(q * q - 4 * p * r)) / 2;
    return [root / p, r / root].filter((t) => t > 1e-4 && t < 1 - 1e-4);
  }).sort((a, b) => a - b);
  const cut = ([a, b, c, d], t) => {
    const [ab, bc, cd] = [mix(a, b, t), mix(b, c, t), mix(c, d, t)];
    const [abc, bcd] = [mix(ab, bc, t), mix(bc, cd, t)];
    const middle = mix(abc, bcd, t);
    return [[a, ab, abc, middle], [middle, bcd, cd, d]];
  };
  const [low, high] = [[Infinity, Infinity], [-Infinity, -Infinity]];
  const add = (point) => {
    for (const i of [0, 1]) [low[i], high[i]] = [Math.min(low[i], point[i]), Math.max(high[i], point[i])];
  };
  let last;
  for (const { name, points } of parts) {
    if (name !== "M" && name !== "Z") [last, points.at(-1)].forEach(add);
    if (points.length) last = points.at(-1);
  }
  if (!Number.isFinite(high[0] - low[0] + high[1] - low[1])) return { mid, lone, single };
  const past = (point) => [0, 1].some((i) => Math.max(low[i] - point[i], point[i] - high[i]) > 1e-4 * (high[i] - low[i]));
  const outside = parts.filter(({ points, curve }) => curve && points.some(past));
  for (const { curve } of outside) for (const t of turns(curve)) add(cut(curve, t)[0][3]);
  // As exact as the renderer's own numbers.
  const fine = 10 ** (8 - Math.ceil(Math.log10(Math.max(...low.map(Math.abs), ...high.map(Math.abs)))));
  const write = (points) => points.map(([x, y]) => Math.round(x * fine) / fine + " " + Math.round(y * fine) / fine).join(" ");
  const pieces = (curve, deep) => {
    if (deep > 12 || !(past(curve[1]) || past(curve[2]))) return "C" + write(curve.slice(1));
    const [first, second] = cut(curve, turns(curve)[0] ?? 0.5);
    return pieces(first, deep + 1) + pieces(second, deep + 1);
  };
  const cuts = new Set(outside.filter(({ points }) => points.some(past)));
  if (!cuts.size) return { mid, lone, single };
  const d = parts.map((part) => (cuts.has(part) ? pieces(part.curve, 0) : part.name + write(part.points))).join("");
  return { d, mid, lone, single };
}

// Words of an animation that name no keyframes.
const timing = /^(?:none|ease(?:-in|-out|-in-out)?|linear|step-start|step-end|steps|cubic-bezier|infinite|normal|reverse|alternate(?:-reverse)?|forwards|backwards|both|running|paused|[-+]?[\d.]+(?:e[-+]?\d+)?(?:m?s)?)$/i;
const motions = {
  "fill-mode": /^(?:forwards|both|backwards)$/i, "iteration-count": /^(?:infinite|[-+]?[\d.]+(?:e[-+]?\d+)?)$/i,
  direction: /^(?:reverse|alternate|alternate-reverse)$/i, "play-state": /^paused$/i,
};
const property = ({ text = "" }) => text.slice(0, Math.max(0, text.indexOf(":"))).trim().toLowerCase();
// The animation properties in these declarations that say how a picture ends, with the shorthand as its parts.
function motion(items) {
  return items.flatMap(({ text }) => {
    const [, kind, given, important = ""] = /^\s*(?:-webkit-)?animation(?:-([\w-]+))?\s*:([^]*?)(!\s*important\s*)?$/i.exec(text) ?? [];
    if (given === undefined) return [];
    const list = given.replace(/\([^()]*\)/g, "").split(",").map((one) => one.trim().split(/[\s"']+/).filter(Boolean));
    const add = (name, pick) => ["animation-" + name, list.map(pick).join() + important];
    if (kind) return kind.toLowerCase() === "name" || Object.hasOwn(motions, kind.toLowerCase()) ? [add(kind.toLowerCase(), (one) => one.join(" "))] : [];
    return [add("name", (one) => one.filter((word) => !timing.test(word)).join(" ") || "none"),
      ...Object.entries(motions).map(([name, pattern]) => add(name, (one) => one.find((word) => pattern.test(word)) ?? ""))];
  });
}
// When in an animation these keyframes are, from 0 to 1. A browser skips them all if one is none of these.
function moments(start) {
  const all = start.split(",").map((one) => {
    const [, word, share] = /^\s*(?:(from|to)|([-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?)%)\s*$/i.exec(one) ?? [];
    return word ? +/to/i.test(word) : share / 100;
  });
  return all.every((one) => one >= 0 && one <= 1) ? all : [];
}
// Splits a selector, but not inside brackets or quotes.
function apart(selector, between) {
  const parts = [""];
  let deep = 0;
  for (const token of selector.match(/\\(?:[\da-f]{1,6}\s?|[^])|"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|[\s>+~]+|[^]/gi) ?? []) {
    deep += /^[([]/.test(token) - /^[)\]]/.test(token);
    if (deep || !between.test(token)) parts[parts.length - 1] += token;
    else parts.push(token, "");
  }
  return parts.filter(Boolean);
}
const pieces = (selector) => apart(selector, /^[\s>+~]/);
// What may hide or show a shape, and a value that keeps it from being seen.
const maybe = /opacity$|^visibility$/;
const hides = (name, given) =>
  name === "visibility" ? /^(?:hidden|collapse)/i.test(given) : name === "stroke-dashoffset" ? !!parseFloat(given) : maybe.test(name) && parseFloat(given) === 0;

// The attribute selectors it reads: [a], [a=b], [a~=b] and [a|=b].
const reading = /\[([\w-]+)(?:([~|]?=)("[^"\\]*"|'[^'\\]*'|-?[a-z_][\w-]*))?\]/gi;

// Mermaid's own CSS sets much that never applied to a picture, so there only its values are checked.
// size: undefined if it has a viewBox. root: the attributes the whole picture has in the source.
function supported(Resvg, svg, handwritten, size, root) {
  const missing = new Set();
  const byId = new Map();
  const elements = [];
  const symbolic = new Set();
  // What each element is in, holds, comes after and refers to with url(), and the <svg> or <symbol> around it.
  const [parents, children, previous, links, frames] = [new Map(), new Map(), new Map(), new Map(), new Map()];
  const latest = new Map();
  const open = [];
  let within = false;
  // What has text right in it.
  const worded = new Set();
  let end = 0;
  let sheets = "";
  const linked = (text) => [...text.matchAll(/url\(\s*(?:["']|&\w+;|&#\w+;)?#([^\s"'()\\&]+)/gi)].map(([, id]) => id);
  for (const { 0: tag, 2: css, 3: name, 4: attributes, index } of svg.matchAll(tags)) {
    if (/\S/.test(svg.slice(end, index)) || /^<!\[CDATA\[\s*[^\s\]]/.test(tag)) worded.add(open.at(-1));
    end = index + tag.length;
    if (css !== undefined) {
      sheets += css;
      latest.set(open.at(-1), { name: "style" });
    }
    if (/^<\/text\s*>/.test(tag)) within = false;
    if (tag.startsWith("</") && css === undefined) open.pop();
    if (!name) continue;
    const element = read(name, attributes);
    if (element.id !== undefined && !byId.has(element.id)) byId.set(element.id, element);
    if (name === "text") within = !tag.endsWith("/>");
    elements.push([element, within, attributes]);
    const parent = open.at(-1);
    children.set(element, []);
    children.get(parent)?.push(element);
    parents.set(element, parent);
    previous.set(element, latest.get(parent));
    latest.set(parent, element);
    links.set(element, linked(attributes));
    frames.set(element, /^(?:svg|symbol)$/.test(parent?.name) ? parent : frames.get(parent));
    if (parent && (parent.name === "symbol" || symbolic.has(parent))) symbolic.add(element);
    if (!tag.endsWith("/>")) open.push(element);
  }
  const top = elements[0][0];
  const target = (element) => byId.get((element.href ?? element["xlink:href"] ?? "").trim().slice(1));
  const uses = new Map();
  for (const [element] of elements)
    if (element.name === "use") {
      const used = target(element);
      if (!uses.has(used)) uses.set(used, []);
      uses.get(used).push(element);
    }
  // The elements that have these in them, also through <use>.
  function holding(found) {
    const all = new Set();
    while (found.length) {
      const element = found.pop();
      if (!element || all.has(element)) continue;
      all.add(element);
      found.push(parents.get(element), ...(uses.get(element) ?? []));
    }
    return all;
  }
  const lettered = holding(/paint-order/i.test(svg) ? elements.filter(([, within]) => within).map(([element]) => element) : []);
  // And those that have a symbol in them.
  const icons = holding([...uses].flatMap(([used, by]) => (used?.name === "symbol" ? by : [])));
  // And those that have an <svg> in them.
  const framing = holding(elements.slice(1).flatMap(([element]) => (element.name === "svg" ? [element] : [])));
  const sides = ["width", "height"];
  const asked = (element) => sides.map((side) => (/^(?:auto|100%)$/.test(element[side]) ? undefined : element[side]));
  // Whether a frame is as large as the <svg> or picture around its symbols, which the renderer knows itself.
  const wholes = new Map();
  function isFullFrame(frame) {
    if (!symbolic.has(frame) && frame?.name !== "symbol") return true;
    if (!wholes.has(frame)) {
      wholes.set(frame, false);
      const around = frame.name === "symbol" ? uses.get(frame) ?? [] : [frame];
      wholes.set(frame, !frame.viewBox && [frame, ...around].every((one) => asked(one).every((side) => !side)) && around.every((one) => isFullFrame(frames.get(one))));
    }
    return wholes.get(frame);
  }
  const plain = (element) => {
    let frame = frames.get(element);
    while (frame?.name === "symbol") frame = frames.get(frame);
    return frame;
  };
  // What <use> and url() draw elsewhere than it is written: in which <svg>, and whether its percentages count
  // from another size there. The renderer takes those of that <svg>, and this code those of a <symbol> it is in.
  const moved = new Map();
  const next = [];
  const from = (element, svg, across) => {
    const used = element.name === "use" ? target(element) : undefined;
    const lost = across || !isFullFrame(frames.get(element));
    // A symbol has a size of its own.
    if (used) next.push([used, svg, used.name !== "symbol" && (across || (frames.get(element) !== frames.get(used) && !(isFullFrame(frames.get(element)) && isFullFrame(frames.get(used)))))]);
    for (const id of links.get(element)) {
      const used = byId.get(id);
      // A browser takes a filter's of what it is on, and of all others where they are written.
      if (used) next.push([used, svg, used.name === "filter" ? lost : symbolic.has(used) || svg !== plain(used)]);
    }
  };
  if (elements.some(([{ name }], i) => i && /^(?:svg|symbol)$/.test(name))) {
    for (const [element] of elements) from(element, plain(element), false);
    // What a style sheet puts them on isn't known here.
    const svg = elements.some(([{ name }], i) => i && name === "svg") ? null : top;
    for (const id of linked(sheets)) {
      const used = byId.get(id);
      if (used) next.push([used, svg, used.name === "filter" || !svg || symbolic.has(used)]);
    }
  }
  while (next.length) {
    let [element, svg, across] = next.pop();
    const before = moved.get(element);
    // In more than one <svg>, so not all of them are the right one.
    if (before && before.svg !== svg) svg = null;
    across ||= before?.across ?? false;
    if (before && before.svg === svg && before.across === across) continue;
    moved.set(element, { svg, across });
    from(element, svg, across);
    // What is in an <svg> with a size or viewBox of its own counts from that.
    const framed = element.name === "svg" && (element.viewBox || sides.every((side) => element[side] && !element[side].includes("%")));
    for (const child of children.get(element)) if (child.name !== "symbol") next.push([child, framed ? element : svg, across && !framed]);
  }
  // What says that these count from the picture, and which sizes are in percent if left out.
  const regions = {
    filter: ["filterUnits", ...sides], mask: ["maskUnits", ...sides], pattern: ["patternUnits"],
    linearGradient: ["gradientUnits", "x2"], radialGradient: ["gradientUnits", "cx", "cy", "r"],
  };
  for (const [element, { svg, across }] of moved) {
    if (!across) continue;
    const { name } = element;
    const symbol = name === "use" ? target(element) : undefined;
    const [units, ...left] = regions[name] ?? [];
    const placed = !units || (element[units] === "userSpaceOnUse" && (name === "filter" || svg !== plain(element)));
    // Without a size it is as large as what is around, which matters if that scales it or cuts it off.
    const given = sides.filter((side) => element[side] ?? (symbol && symbol[side]) ?? (uses.get(element) ?? [{}]).every((use) => use[side]));
    if ((name === "svg" ? given.length === 1 || (element.viewBox && !given.length) : symbol?.name === "symbol" && given.length < 2) ||
      (placed && left.some((key) => element[key] === undefined) && (element.href ?? element["xlink:href"]) === undefined) ||
      Object.entries(element).some(([key, given]) => given.includes("%") &&
        (key === "style" ? /stroke-(?:width|dash\w+)\s*:[^;]*%/i.test(given) : outlined.test(key) || (placed && (geometry.has(key) || /^(?:[df][xy]|[xy][12])$/.test(key))))))
      missing.add("% in what a <symbol> or <svg> takes from elsewhere");
  }
  // What an element is in the table above.
  const kinds = (element, within) => [
    ...sort(element, within), ...(symbolic.has(element) || moved.get(element)?.across ? ["in symbol"] : []), ...(lettered.has(element) ? ["with text"] : []), ...(icons.has(element) ? ["with symbol"] : []),
  ];
  function sort(element, within) {
    const { name, x, y, dx, dy } = element;
    if (element === top) return ["root"];
    if (name === "a" && within) return ["text a"];
    if (name === "tspan" && (x ?? y ?? dx ?? dy) !== undefined) return [name, "placed tspan"];
    if (name === "use" && target(element)?.name === "symbol") return [name, "symbol use", ...(parseFloat(x) || parseFloat(y) ? ["moved use"] : [])];
    return [name];
  }
  // Whether the size of a shape counts, for a paint, clip, mask or filter on it or on what it is in.
  const byBox = ({ name, clipPathUnits, maskContentUnits, patternContentUnits, ...used }) =>
    name === "clipPath" ? clipPathUnits === "objectBoundingBox" :
      regions[name] && (used[regions[name][0]] !== "userSpaceOnUse" || (maskContentUnits ?? patternContentUnits) === "objectBoundingBox");
  const boxed = (id) => byId.has(id) && byBox(byId.get(id));
  const sizing = new Map();
  let sizers;
  function measured(element) {
    if (!element) return false;
    if (!sizing.has(element)) {
      sizing.set(element, false);
      sizers ??= [...ruled.values()].flat().filter(([, given]) => linked(given).some(boxed));
      sizing.set(element, links.get(element).some(boxed) || sizers.some(([parts]) => rule(parts, element)) || measured(parents.get(element)) || (uses.get(element) ?? []).some(measured));
    }
    return sizing.get(element);
  }
  // The same by name, class, ID and attribute, so that a rule needn't look at every element.
  const index = new Map();
  for (const [element, within] of elements)
    for (const key of ["*", element.name, "#" + element.id, ...(element.class ?? "").split(/\s+/).map((one) => "." + one), ...Object.keys(element).map((one) => "[" + one)]) {
      if (!index.has(key)) index.set(key, new Set());
      for (const kind of kinds(element, within)) index.get(key).add(kind);
    }
  function chosen(selector) {
    const last = (pieces(selector.trim()).at(-1) ?? "").replace(/(\[[\w-]+)[^\]]*\]|\[[^\]]*\]|:[^]*/g, "$1");
    const sets = (last.match(/[.#[]?[^.#[]+/g) ?? ["*"]).map((key) => index.get(key) ?? new Set());
    return [...sets[0]].filter((kind) => sets.every((set) => set.has(kind)));
  }
  // The shapes that count their dashes in a length of their own.
  const counted = [];
  const turns = /(?:rotate|scale|skew|matrix)/i;
  const marked = /marker(?:-start|-mid|-end)?\s*[:=]/i.test(svg);
  const coloured = /(?:^|[^\w-])color\s*[:=]/i.test(svg);
  const lined = /underline|overline|line-through/i.test(svg);
  const [starts, reversed] = [new Set(), new Set()];
  // The sizes CSS gives the whole picture, and its background and transform.
  const [own, look] = [{}, {}];
  const strongest = (all, name, weight, size) => {
    if (!(all[name]?.weight > weight)) all[name] = { weight, size };
  };
  // CSS filter functions, by the ID of the filter that replaces them.
  const functions = new Map();
  let whole, cast, doubt, everyTurn;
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
      if (wanted && (target ? !wanted.test(target) : paint)) return paint ? "" : "none";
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
        if (/rendering|interpolation/.test(name)) return { srgb: "sRGB", linearrgb: "linearRGB" }[part.toLowerCase()] ?? part;
        const word = part.toLowerCase();
        if (!paint) return word === "skewx(" ? "skewX(" : word === "skewy(" ? "skewY(" : word;
        return word === "currentcolor" ? (name === "color" ? "inherit" : "currentColor") : word === "rebeccapurple" ? "#663399" : word;
      },
    );
    if (paint) result = result.trim() || "none";
    // It leaves out a shape without any paint, with its markers, its filter and its size in what is around. A gradient
    // or pattern is none if it is empty, or counts from the size of a shape without a width or height.
    if (name === "fill") result = result.replace(/^(url\(#[^()]*\))?\s*(?:none)?$/, "$1 transparent").trim();
    if (name === "transform")
      result = result.replace(/(translate|scale)([xy])\(([^()]*)\)/g, (_, call, axis, by) =>
        `${call}(${axis === "x" ? by : call === "scale" ? 1 : 0} ${axis === "y" ? by : call === "scale" ? 1 : 0})`);
    if (name === "filter" && !odd)
      result = result.replace(/url\([^)]*\)|(?:(?!url\()[a-z-]+\([^()]*\)\s*)+/g, (list) => {
        if (list.startsWith("url(")) return list;
        const made = effects(list);
        if (!made) return refuse("filter: " + text.slice(0, 40)), list;
        const [id] = [...functions].find(([, one]) => one.markup === made.markup && one.plain === made.plain) ?? ["~" + functions.size];
        functions.set(id, made);
        return `url(#${id}) `;
      }).trim();
    if (/^(?:mask|clip-path)$/.test(name) && /^url\(#[^()]*\)\s*\S/.test(result)) refuse(name + ": " + text.slice(0, 40));
    if (keywords[name] && !keywords[name].has(result)) return;
    // It leaves out a clip with the word itself.
    if (name === "transform" && result === "none") return "translate(0)";
    if (name === "font-size" && sizes[result]) result = result === "inherit" ? sizes.inherit : sizes[result] + "px";
    // Its word for sharp edges is a browser's for smooth ones.
    if (name === "image-rendering" && result !== "inherit") result = /^(?:pixelated|crisp-edges)$/i.test(result) ? "optimizeSpeed" : "optimizeQuality";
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
    if (skipped?.test(text)) refuse(name + ": " + text.slice(0, 40));
    return result + (important ? " !important" : "");
  }

  function font(given) {
    const [, text, important = ""] = /^([^]*?)\s*(!\s*important)?$/i.exec(given);
    const size = "(?:[\\d.]+(?:px|pt|pc|em|ex|in|cm|mm|%)|(?:x{1,3}-)?(?:small|large)|medium|smaller|larger)";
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
    // The renderer reads it for shapes only.
    if (name === "paint-order" && handwritten && kinds.includes("with text") && !/^\s*(?:normal|fill)/i.test(given)) refuse(name + ": " + given.replace(/\s*!.*/, "").slice(0, 40));
    if (name === "filter" && kinds.includes("root") && /drop-shadow|url/i.test(given)) cast = true;
    if (name === "filter" && kinds.some((kind) => /^(?:root|switch)$/.test(kind))) whole = true;
  }

  // What a rule may do to the picture as a whole that isn't passed on, so that nothing else names its selector.
  const wholly = size === undefined ? /^(?:background|border(?!-radius)|padding)/ : /^(?:background|border(?!-radius)|padding|m(?:ax|in)-(?:width|height)$|aspect-ratio$)/;
  // root: how much these declarations weigh, if they are for the picture as a whole. Undefined if that isn't known.
  // kinds: what they are for.
  // selector: undefined in a style attribute.
  function declarations(items, root, kinds, selector) {
    const kept = [];
    // Whether they are also for something in it.
    const shapes = kinds.some((kind) => !/^(?:root|svg|in symbol|with text|with symbol)$/.test(kind));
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
        for (const at of ["-start", "-mid", "-end"]) kept.push(name + at + ":" + value(name + at, given));
        continue;
      }
      check(kinds, name, given);
      if (name === "transform") check(kinds, "CSS transform", given);
      const [, plain, important] = /^([^]*?)\s*(!\s*important)?$/i.exec(given);
      const weight = important ? Infinity : root;
      if (/^(?:(?:min|max)-)?(?:width|height)$|^aspect-ratio$/.test(name)) {
        if (kinds.includes("svg")) refuse("CSS " + name);
        if (root) strongest(own, name, weight, plain);
      }
      if (root && name === "transform") {
        const still = /^none$/i.test(plain);
        if (root !== inline && !still) refuse("transform on <svg>");
        strongest(look, name, weight, still ? "" : value(name, plain));
        if (!shapes) continue;
        everyTurn = true;
      }
      if (name === "background" ? /^(?:none|transparent|0(?: 0)?)$/i.test(plain) : name === "background-color" && /^transparent$/i.test(plain)) {
        if (root) strongest(look, "background", weight, "");
        else if (root === undefined && handwritten) doubt ??= "the selector " + selector.slice(0, 40);
        continue;
      }
      if (!selector || !kinds.includes("in symbol") || kinds.includes("symbol use")) percent(kinds, name, given);
      // The renderer skips these. Whether they matter is for each element to say.
      if (name === "transform-box" || name === "text-decoration-color") {
        kept.push(name + ":" + given.toLowerCase());
        continue;
      }
      if (!presentation.has(name) && ((root && !shapes) || !geometry.has(name)) && /^(?:none|normal|auto|0|0 0)$/i.test(given)) continue;
      if (root === undefined && handwritten && wholly.test(name) && !/^(?:transparent|100%)$/i.test(given)) refuse("the selector " + selector.slice(0, 40));
      if (name === "font") kept.push(font(given));
      else if (presentation.has(name)) {
        const read = value(name, given);
        if (read !== undefined) kept.push(name + ":" + read);
      }
      else if (!handwritten || idle.test(name) || defaults[name]?.test(given)) continue;
      else if (root && /^background(?:-color)?$/.test(name)) {
        const fill = value(name, plain);
        if (/\s|\(|currentColor/.test(fill)) refuse("CSS " + name);
        else if (fill !== "transparent") strongest(look, "background", weight, fill);
      } else if (!outer.test(name) || (root && /^[bp]/.test(name)) || ((shapes || !root) && /^[who]/.test(name))) refuse("CSS " + name);
    }
    return kept.filter(Boolean).join(";");
  }

  // This code changes, adds and leaves out attributes. So a rule that reads one gets a mark instead, which what
  // had that in the source has.
  const marks = new Map();
  const unquoted = (given) => given.replace(/^(["'])(.*)\1$/, "$2");
  const asWritten = (selector) => selector.replace(reading, (whole, key, how, given = "") => {
    // The first is read as the element's name here, the second is no attribute, and an ID keeps its value.
    if (/^(?:name|xmlns)$/.test(key) || (key === "id" && how)) return whole;
    const id = [key, how, unquoted(given)].join(" ");
    if (!marks.has(id)) marks.set(id, { mark: "had-" + marks.size, key, how, wanted: id.slice(key.length + (how ?? "").length + 2) });
    return `[${marks.get(id).mark}]`;
  });
  function holds(element, key, how, wanted) {
    if (!Object.hasOwn(element, key)) return false;
    const given = element[key].replace(/[\t\r\n]/g, " ");
    if (how === "~=") return wanted !== "" && given.split(" ").includes(wanted);
    return !how || given === wanted || (how === "|=" && given.startsWith(wanted + "-"));
  }
  const had = (element) => [...marks.values()].filter(({ key, how, wanted }) => holds(element, key, how, wanted)).map(({ mark }) => ` ${mark}=""`).join("");

  const inline = 1e9;
  const nonzero = /[1-9]|url\(/i;
  const drawn = /^(?:path|line|polyline|polygon|rect|circle|ellipse)$/;
  // A symbol inside would take it of its own size.
  const percent = (kinds, name, given) => {
    if (outlined.test(name) && given.includes("%") && kinds.includes("with symbol")) refuse(`${name} in % around a <symbol>`);
  };
  const listed = (selectors) => apart(selectors, /^,/).filter((one) => one !== ",");
  // How specific a selector without parts around it is, plus one, or 0 if it isn't for this element. It may hold more
  // than a name, classes and an ID, and this is undefined if only a browser can tell.
  function weigh(selector, found) {
    const element = found === top ? outermost : found;
    // One with parts around it, inside :is() or :not(). Nothing is around the picture or next to it.
    const parts = /[\s>+~]/.test(selector) ? pieces(selector) : [];
    if (parts.length > 1) return found === top || weigh(parts.at(-1), found) === 0 ? 0 : undefined;
    let [weight, sure] = [1, true];
    for (const part of selector.match(/\[[^\]]*\]|:[\w-]+(?:\((?:[^()]|\([^()]*\))*\))?|[.#]?(?:[\w-]|[^\0-\x7f]|\\[\da-f]{1,6}\s?|\\[^])+|[^]/gi) ?? []) {
      const rest = part.slice(1).replace(/\\([^\da-f])/gi, "$1");
      let fits;
      // rule() reads these.
      if (/^[\s>+~]/.test(part)) fits = false;
      else if (part === "*") fits = true;
      else if (/^:(?:root|first-child)$/i.test(part)) fits = /t$/i.test(part) ? found === top : !previous.get(found);
      else if (/^[.#]/.test(part)) fits = (part[0] === "#" ? [element.id] : (element.class ?? "").split(/\s+/)).includes(rest) || (rest.includes("\\") ? undefined : false);
      else if (part[0] === "[") {
        const [[, key, how, given = ""] = []] = part.matchAll(reading);
        const [, name] = /^\[\s*([\w-]+)\s*[\]=~|^$*]/.exec(part) ?? [];
        if (name !== "name") fits = name && (name === "xmlns" || !Object.hasOwn(element, name)) ? false : key && holds(element, key, how, unquoted(given));
      } else if (part[0] === ":") {
        const [, not, inside] = /^:(?:is|where|(not))\(([^]*)\)$/i.exec(part) ?? [];
        const inner = inside && listed(inside).map((one) => weigh(one.trim(), found));
        if (inner && (not ? inner.some(Boolean) : inner.every((one) => one === 0))) fits = false;
      } else if (/^[\w-]/.test(part)) fits = part === element.name;
      if (fits === false) return 0;
      sure &&= fits;
      weight += part[0] === "#" ? 1e6 : /^[.[:]/.test(part) ? 1e3 : part === "*" ? 0 : 1;
    }
    return sure ? weight : undefined;
  }
  const outermost = read("svg", root);
  // The same for a selector in its parts, or nothing if it isn't for this element or that isn't known.
  function rule(parts, element, at = parts.length - 1) {
    // Where it failed before, so that no part is tried twice.
    const failed = ((parts.failed ??= [])[at + 1] ??= new Set());
    if (failed.has(element)) return;
    const weight = weigh(parts[at] ?? ">", element);
    if (!weight || !at) return weight;
    const how = parts[at - 1].trim();
    // Only a browser can tell.
    if (how === "~") return;
    for (let near = (how === "+" ? previous : parents).get(element); near; near = how ? undefined : parents.get(near)) {
      const more = rule(parts, near, at - 2);
      if (more) return weight + more - 1;
    }
    failed.add(element);
  }
  // What is written, by property: in the style sheets with the selector of each, and on each element.
  const [ruled, tagged] = [new Map(), new Map()];
  const listing = (css) => css.split(";").map((one) => [one.slice(0, one.indexOf(":")), one.slice(one.indexOf(":") + 1)]);
  // What an element has of a property itself, or without the style sheets.
  const said = (name, element, alone) => strength(name, element, alone)[0];
  const important = (name, element) => strength(name, element)[1] >= 2 * inline;
  function strength(name, element, alone) {
    let [found, most] = [tagged.get(element)[name], 0];
    const add = (given, weight) => {
      const [plain, important] = given.split(/\s*!/);
      if (important) weight += 2 * inline;
      if (weight >= most) [found, most] = [plain, weight];
    };
    if (!alone) for (const [parts, given] of ruled.get(name) ?? []) {
      const weight = rule(parts, element);
      if (weight) add(given, weight);
    }
    for (const [key, given] of listing(tagged.get(element).style ?? "")) if (key === name) add(given, inline);
    return [found, most];
  }
  // Whether it is also drawn where it is written, and not only by <use>.
  function shown(element) {
    for (let around = element; around && !/^(?:clipPath|mask|pattern|marker)$/.test(around.name); around = parents.get(around)) {
      if (/^(?:defs|symbol)$/.test(around.name)) return false;
      if (around !== element && uses.has(around)) return true;
    }
    return true;
  }
  // Every value it has of an inherited property, because each <use> is around what it draws. Empty if nothing sets it.
  const passed = new Map();
  function values(name, element) {
    if (!element) return [""];
    if (!passed.has(name)) passed.set(name, new Map());
    const known = passed.get(name);
    if (!known.has(element)) {
      known.set(element, []);
      const given = said(name, element);
      known.set(element, given && given !== "inherit" ? [given] : around(name, element));
    }
    return known.get(element);
  }
  function around(name, element) {
    const used = uses.get(element) ?? [];
    return [...new Set([...(used.length && !shown(element) ? [] : [parents.get(element)]), ...used].flatMap((one) => values(name, one)))];
  }

  // By name: the properties the keyframes of an animation change, and the declarations of its first and last ones.
  const keyframes = new Map();
  // The animation properties under selectors that only a browser can tell.
  const unclear = [];
  function rules(items, nested) {
    let css = "";
    for (const { start, items: inner, text } of items) {
      if (text !== undefined) continue;
      if (start[0] === "@") {
        const [, name, query] = /^@([\w-]*)\s*([^]*)$/.exec(start);
        const called = handwritten && /^(?:-\w+-)?keyframes$/i.test(name) && /^["']?([\w-]+)/.exec(query)?.[1];
        // One in @media isn't read, so that name says nothing any more.
        if (called && nested) keyframes.delete(called);
        else if (called) {
          // A browser reads past !important here.
          const parts = inner.map(({ start: at = "", items: set = [] }) => ({ at: moments(at), set: set.filter(({ text = "" }) => text && !/!\s*important$/i.test(text)) }));
          keyframes.set(called, {
            ends: [0, 1].map((end) => parts.filter(({ at }) => at.includes(end)).flatMap(({ set }) => set.map(({ text }) => text))),
            changes: parts.flatMap(({ set }) => set.map(property)),
          });
        }
        if (/^(?:font-face|property|page|(?:-\w+-)?keyframes)/i.test(name)) continue;
        if (/^media$/i.test(name) && /^(?:screen|all|\(\s*prefers-(?:color-scheme\s*:\s*light|reduced-motion\s*:\s*no-preference)\s*\))$/i.test(query)) css += rules(inner, true);
        else if (!/^media$/i.test(name) || !/^(?:print|\(\s*prefers-(?:color-scheme\s*:\s*dark|reduced-motion(?:\s*:\s*reduce)?|contrast\s*:\s*more)\s*\))$/i.test(query))
          refuse("@" + name);
        continue;
      }
      for (const selector of listed(start)) {
        const one = selector.trim();
        // Nothing is ever hovered, focused or selected in a picture, and shapes have no ::before.
        // Inside :not() or :is() such a state doesn't rule the selector out.
        const bare = one.replace(/\[[^\]]*\]/g, "").replace(/^([^(]*)\([^]*\)/, "$1");
        if (/::|:(?:before|after|hover|active|focus(?:-\w+)?|visited|target|checked)\b/.test(bare)) continue;
        const weight = weigh(one, top);
        const kinds = weight !== 0 && /:root\b/i.test(one) ? ["root"] : chosen(one).filter((kind) => kind !== "root" || weight !== 0);
        const kept = declarations(inner, weight, kinds, one);
        const moving = handwritten ? motion(inner) : [];
        if (!kept && !moving.length) continue;
        const parts = pieces(one);
        const odd = one.replace(reading, "").match(/~|\[|\\|:(?!first-child\b)[\w-]+|&/);
        if (odd && moving.length) unclear.push({ one, parts, moving });
        for (const [name, given] of [...moving, ...listing(kept)]) {
          if (!ruled.has(name)) ruled.set(name, []);
          ruled.get(name).push([parts, given]);
        }
        if (!kept) continue;
        if (handwritten) {
          if (odd) refuse("the selector " + one.slice(0, 40));
          if (listing(kept).some(([name, given]) => presentation.has(name) && given.includes("!important"))) refuse("!important");
        }
        css += asWritten(one) + "{" + kept + "}";
      }
    }
    return css;
  }

  const levelled = /alignment-baseline/i.test(svg);
  let at = 0;
  // The <text> with a textLength this is in.
  let stretched = false;
  // The width and height of each <symbol> this is in, and of each <svg> in those.
  const boxes = [];
  // Whether something in a symbol has an outline in percent for what is in it.
  let loose = false;
  const viewportSize = (element, around) => element.viewBox?.trim().split(/[\s,]+/).slice(2).map(Number) ?? sides.map((side, i) => {
    const [, n, unit] = /^\s*([\d.]+)(%|[a-z]*)\s*$/i.exec(element[side] ?? "100%") ?? [];
    return unit === "%" ? (n / 100) * around[i] : n * (unit ? pixels[unit.toLowerCase()] : 1);
  });
  // Without a viewBox, a size on <use> replaces the symbol's own.
  const extent = (symbol) => (symbol.viewBox || (uses.get(symbol) ?? []).every((use) => asked(use).every((side, i) => !side || side === symbol[sides[i]])) ? viewportSize(symbol, []) : []);
  const shares = (key, given, [w, h]) => given?.replace(/[-+]?[\d.]+%/g, (part) => {
    if (!(w && h)) refuse("% in a <symbol> without a viewBox");
    return String((parseFloat(part) / 100) * (/^(?:d?x|x\d|cx|rx|width)$/.test(key) ? w : /^(?:d?y|y\d|cy|ry|height)$/.test(key) ? h : Math.hypot(w, h) / Math.SQRT2));
  });
  // Every style sheet comes first, because one can follow the shapes it animates.
  let result = svg.replace(tags, (tag, type, css) => {
    if (css === undefined) return tag;
    // The renderer reads only the type. A browser also leaves out CSS for another medium.
    if (/\stype\s*=\s*["'](?!text\/css["']|["'])/i.test(type)) return "<style></style>";
    const medium = /\smedia\s*=\s*["']([^"']*)/i.exec(type)?.[1].trim();
    if (medium && !/^(?:all|screen)$/i.test(medium)) return refuse("media=" + medium.slice(0, 40)), "";
    const plain = css.split(/<!\[CDATA\[([^]*?)\]\]>/).map((part, i) => (i % 2 ? part : decode(part))).join("");
    return "<style>" + encode(rules(parse(plain))) + "</style>";
  });

  // The properties an animation may still change on an element, where how it ends can't be told.
  const unsure = new Map();
  const doubtful = (element, names) => element && unsure.set(element, new Set([...(unsure.get(element) ?? []), ...names]));
  for (const [element] of elements)
    if (/^(?:animate|set)$/.test(element.name) && (element.fill === "freeze" || maybe.test(element.attributeName)))
      doubtful((element.href ?? element["xlink:href"]) ? target(element) : parents.get(element), [element.attributeName]);
  // The declarations of the keyframes it stops on, which count for more than a style attribute.
  function ending(element) {
    const list = (kind) => (said("animation-" + kind, element) ?? "").split(",");
    const named = (names) => names.filter((words) => words && words !== "none").map((words) => keyframes.get(words.split(" ").find((word) => keyframes.has(word))));
    // Without its keyframes it may still show the shape.
    const shows = (frame) => frame?.changes.filter((name) => maybe.test(name)) ?? ["opacity", "visibility"];
    const [names, fills] = [list("name"), list("fill-mode")];
    for (const { one, parts, moving } of unclear) {
      if (rule(parts, element) || weigh(parts.at(-1) ?? "", element) === 0) continue;
      const own = (kind) => moving.find(([name]) => name === "animation-" + kind)?.[1] ?? "";
      const all = named([...names, ...own("name").replace(/!.*/, "").split(",")]);
      if (all.length && /forwards|both/i.test(fills + own("fill-mode"))) refuse("the selector " + one.slice(0, 40));
      else doubtful(element, all.flatMap(shows));
    }
    const found = named(names);
    if (!found.length) return [];
    // An important animation, or an important value an animation changes, wins in ways that aren't worked out here.
    if (["name", ...Object.keys(motions)].map((kind) => "animation-" + kind).concat("opacity", "visibility", "stroke-dashoffset", "transform", ...found.map((frame) => frame?.changes ?? []))
      .some((name) => important(name, element))) refuse("!important on an animated shape");
    const [counts, directions, states] = ["iteration-count", "direction", "play-state"].map(list);
    return names.flatMap((words, i) => {
      const [frame] = named([words]);
      if (!words || words === "none") return [];
      const pick = (all) => all[i % all.length].trim();
      const [fill, given, direction] = [fills, counts, directions].map(pick);
      const count = given ? Number(given) : 1;
      // Whether it ends, and stays as the keyframes it stops on have it.
      if (frame && /^(?:forwards|both|var|env|inherit)$/i.test(fill) && !/^infinite$/i.test(given) && !/^paused$/i.test(pick(states))) {
        if (frame.changes.every((name) => idle.test(name))) return [];
        if (/^(?:var|env|inherit)$/i.test(fill)) refuse("animation-fill-mode: " + fill);
        else if (!/^\d+$/.test(count)) refuse("animation-iteration-count: " + given.slice(0, 20));
        else if (/^(?:var|env|inherit)$/i.test(direction)) refuse("animation-direction: " + direction);
        // Every other round of an alternate one runs the other way. Without any round it stays where it starts.
        const turned = /reverse$/i.test(direction) !== (/^alternate/i.test(direction) && count > 0 && count % 2 === 0);
        return frame.ends[+(turned !== count > 0)];
      }
      doubtful(element, shows(frame));
      return [];
    });
  }
  if (handwritten && /animation/i.test(svg)) {
    for (const [element] of elements) {
      const items = parse(element.style ?? "").filter(({ text }) => text);
      tagged.set(element, { style: [...motion(items), ...items.map((item) => [property(item), item.text.slice(item.text.indexOf(":") + 1)])].map((pair) => pair.join(":")).join(";") });
    }
    for (const entry of elements) {
      const css = ending(entry[0]).join(";");
      if (!css) continue;
      // An animated one has the colour of the element itself, also for what inherits it.
      if (coloured && /(?:fill|stroke)\s*:[^;]*currentcolor/i.test(css) && (entry[0].name === "use" || children.get(entry[0]).length)) refuse("an animation to currentColor around other shapes");
      entry.push(css);
      entry[0].style = [entry[0].style, css].filter(Boolean).join(";");
      links.get(entry[0]).push(...linked(css));
    }
  }

  result = result.replace(tags,
    (tag, type, css, name, attributes) => {
      if (css !== undefined) return tag;
      if (!name) {
        if (/^<\/(?:symbol|svg)\s*>/.test(tag)) boxes.pop();
        if (!boxes.at(-1)) loose = false;
        return tag;
      }
      const root = !at;
      const [element, within, , last] = elements[at++];
      if (last) attributes = styled(attributes, encode(last));
      const is = kinds(element, within);
      // Animations are left out, and their fill isn't a colour.
      if (/^(?:animate\w*|set)$/.test(name)) return tag;
      // A browser leaves out what needs an extension it lacks, as Illustrator writes for itself.
      if (/^(?:\w+:)?foreignObject$/.test(name) && !/^(?!.*(?:xhtml|MathML)).*\S/s.test(element.requiredExtensions ?? "")) refuse("foreignObject");
      const symbol = name === "use" && target(element);
      const box = boxes.at(-1);
      // What it holds and its outline take the size it gives them, and its place that of what is around.
      const frame = name === "symbol" ? extent(element) : name === "svg" && box ? viewportSize(element, box) : box;
      if (/^(?:symbol|svg)$/.test(name) && !tag.endsWith("/>")) boxes.push(frame);
      if (name === "svg" && box && loose) refuse("stroke-width in % around an <svg>");
      const outline = (given) => {
        if (given?.includes("%") && !drawn.test(name)) loose = true;
        if (given?.includes("%") && [symbol, ...children.get(element)].some((one) => framing.has(one))) refuse("stroke-width in % around an <svg>");
        return shares("", given, frame);
      };
      // How much longer a shape is than it says. The renderer doesn't read that.
      let longer = 1;
      if (handwritten && element.pathLength !== undefined && drawn.test(name)) {
        const dashed = nonzero.test(element["stroke-dasharray"] ?? "") || /stroke-dasharray\s*:[^;]*[1-9]/i.test(element.style ?? "");
        const [r, x1, y1, x2, y2] = ["r", "x1", "y1", "x2", "y2"].map((key) => Number((element[key] ?? "0").replace(/px\s*$/i, "")));
        if (dashed) longer = (name === "circle" ? 2 * Math.PI * r : name === "line" ? Math.hypot(x2 - x1, y2 - y1) : NaN) / Number(element.pathLength);
        counted.push([element, dashed, longer]);
      }
      const dashes = (given) => {
        if (longer === 1 || !given) return given;
        if (!/^(?:[-+\d.,\se]|px|none)*$/.test(given)) longer = refuse("pathLength with stroke-dasharray");
        return given.replace(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g, (n) => String(n * longer));
      };
      if (name === "text") stretched = element.textLength !== undefined;
      else if (/^(?:tspan|textPath|a)$/.test(name) && within && stretched)
        refuse("textLength with <" + name + ">");
      const own = (key) => element[key] ?? new RegExp("(?:^|[;\\s])" + key + "\\s*:\\s*([^;]+)", "i").exec(element.style ?? "")?.[1].trim();
      let more = "";
      // Without a size on <use>, a symbol's own counts. Without any, it is all of the symbol around.
      const sized = symbol?.name === "symbol" ? symbol : name === "svg" && !root ? {} : undefined;
      // Only one side of an <svg> doesn't cut it off.
      const lone = name === "svg" && (element.width === undefined) !== (element.height === undefined);
      const filled = lone || (box && ((box[0] && box[1]) || ((sized === symbol ? symbol : element)?.viewBox && !isFullFrame(frames.get(element)))));
      if (sized)
        for (const side of sides) {
          const given = sized[side] || (filled ? "100%" : "");
          if (element[side] === undefined && given) more += ` ${side}="${encode(box ? shares(side, given, box) : given)}"`;
        }
      // Only lines and paths have markers, though a shape can inherit one.
      const unmarked = marked && /^(?:rect|circle|ellipse)$/.test(name) ? "marker-start:none;marker-mid:none;marker-end:none" : "";
      // It lets text inside take this over, unlike a browser.
      if (levelled && /^(?:text|tspan|textPath|a)$/.test(name) && element["alignment-baseline"] === undefined) more += ' alignment-baseline="baseline"';
      // Figma writes this as CSS, but it is read only as an attribute.
      const alpha = name === "mask" && element["mask-type"] === undefined && /^alpha$/i.test(own("mask-type"));
      if (alpha) more += ' mask-type="alpha"';
      if (unmarked && element.style === undefined) more += ` style="${unmarked}"`;
      const unsized = sides.find((side) => !positive.test(element[side] ?? ""));
      if (name === "image" && unsized && (element.width ?? element.height) !== undefined && /^\s*data:/i.test(element.href ?? element["xlink:href"])) refuse("<image> without a " + unsized);
      return "<" + name + more + attributes.replace(/([\w:.-]+)(\s*=\s*)("[^"]*"|'[^']*')/g, (whole, key, equals, quoted) => {
        const given = decode(quoted.slice(1, -1));
        let next = given;
        check(is, key, given);
        percent(is, key, given);
        // Nothing is shown at this size, but the renderer reads it as no size.
        if ((/^(?:width|height)$/.test(key) && (/^(?:svg|fe\w+)$/.test(root ? "" : name) || symbol?.name === "symbol") && parseFloat(given) === 0) || (symbol?.name === "symbol" && /^(?:width|height)$/.test(key) && !positive.test(given)) ||
          (key === "viewBox" && given.trim().split(/[\s,]+/).slice(2).some((side) => parseFloat(side) === 0))) refuse(`${key}="${given.slice(0, 40)}"`);
        // A link in text has no place of its own, and text on a path only that.
        if (within && ((name === "a" && /^(?:d?[xy]|rotate|textLength|lengthAdjust)$/.test(key)) || (name === "textPath" && /^(?:d?[xy]|rotate)$/.test(key)))) return "";
        // The first of a repeated ID counts, but the renderer takes the last.
        if (key === "id" && byId.get(given) !== element && /^(?:(?:linear|radial)Gradient|pattern|clipPath|mask|filter|marker|symbol)$/.test(name)) return "";
        if (key === "style") next = [declarations(parse(alpha ? given.replace(/mask-type\s*:\s*alpha/i, "") : given), root && inline, is), unmarked].filter(Boolean).join(";");
        else if (key === "transform" && root) {
          strongest(look, key, 0, given.trim() === "none" ? "" : given);
          return "";
        // Browsers prefer href, dropped requiredFeatures, read three of these only as CSS, and xml:space only on text.
        } else if ((key === "xlink:href" && element.href !== undefined) || /^(?:requiredFeatures|transform-box|text-decoration-color)$/.test(key) ||
          (key === "white-space" && !/pre|break/i.test(given)) || (key === "xml:space" && !/^(?:text|tspan|textPath)$/.test(name))) return "";
        else if (/^(?:xlink:)?href$/.test(key)) {
          // An SVG in here would need all of these checks as well.
          if (/image$/i.test(name) && /^\s*data:/i.test(given)) {
            const { href, refused } = embedded(Resvg, given);
            if (refused) refuse(refused);
            else next = href;
          }
        } else if (key === "transform" && given.trim() === "none") return "";
        else if (name === "textPath" && (key === "path" || (key === "side" && given.trim() === "right"))) refuse(key + " on <textPath>");
        else if (key === "transform-origin") refuse(key);
        else if (key === "orient" && given === "auto-start-reverse") {
          // The same as auto, but at the start of a line.
          reversed.add(element.id ?? "");
          next = "auto";
        } else if (key === "preserveAspectRatio" && (/^\s*defer/.test(given) || (name === "marker" && /^\s*xM.*slice/.test(given)))) refuse(key + ": " + given.slice(0, 40));
        else if (!given.trim() && presentation.has(key)) return "";
        else if (name === "rect" && /^r[xy]$/.test(key) && !positive.test(given)) next = "0";
        else if (key !== "transform" && (presentation.has(key) || lengths.has(key))) next = value(key, given);
        // Of the symbol, where the renderer takes the whole picture.
        if (frame && outlined.test(key)) next = outline(next);
        else if (box && (geometry.has(key) || /^(?:d[xy]|[xy][12])$/.test(key)) && /^(?:rect|circle|ellipse|line|image|use|text|tspan|svg)$/.test(name)) next = shares(key, next, box);
        if (frame && key === "style") next = next.split(";").map((one) => (outlined.test(one.split(":")[0]) ? outline(one) : one)).join(";");
        if (key.startsWith("stroke-dash")) next = dashes(next);
        if (key === "style") next = next.replace(/(stroke-dash\w+:)([^;]*)/g, (_, name, given) => name + dashes(given));
        if (next === undefined) return "";
        return next === given ? whole : key + equals + '"' + encode(next) + '"';
      }) + ">";
    },
  );
  at = 0;
  for (const [, , , name, attributes] of result.matchAll(tags)) if (name) tagged.set(elements[at++][0], read(name, attributes));
  // Whether something else than the element itself gives it one that isn't 0.
  const reached = (name, element) => values(name, element).some((given) => nonzero.test(given) && given !== said(name, element, true));
  // The renderer takes currentColor of where a paint is set, and a baseline only of the element right around.
  const inks = coloured && /currentcolor/i.test(svg) ? ["fill", "stroke"] : [];
  const lines = /dominant-baseline/i.test(svg);
  const bare = coloured && [...functions.values()].some(({ plain }) => plain);
  const parted = (what) => refuse(what + " in what several <use> elements draw");
  function repeated(element, within) {
    const more = [];
    for (const name of (said("color", element) ?? "inherit") === "inherit" ? [] : inks) {
      if ((said(name, element) ?? "inherit") !== "inherit") continue;
      const given = around(name, element);
      if (given.some((one) => one.includes("currentColor"))) {
        if (given.length > 1) parted("currentColor");
        else more.push(name + ":" + given[0]);
      }
    }
    if (lines && within) {
      // In a text, auto is that of the part around.
      let part = element;
      while (part.name !== "text" && /^(?:|inherit|auto|use-script|no-change|reset-size)$/.test(said("dominant-baseline", part) ?? "")) part = parents.get(part);
      const given = values("dominant-baseline", part);
      if (given.length > 1) parted("dominant-baseline");
      else if (given[0]) more.push("dominant-baseline:" + given[0]);
    }
    // It draws a line only at the text right in the part that sets it, and only one, unless the whole text does.
    if (lined && within && /^(?:tspan|textPath|a)$/.test(element.name)) {
      const set = (part) => (said("text-decoration", part) ?? "").match(/underline|overline|line-through/g) ?? [];
      const ink = (part) => ["fill", "fill-opacity", "stroke", "stroke-opacity", "stroke-width", "color"].map((name) => values(name, part).join()).join(";");
      const all = new Set(set(element));
      for (let part = parents.get(element); part.name !== "text"; part = parents.get(part))
        for (const one of set(part)) {
          if (!all.has(one) && worded.has(element) && ink(part) !== ink(element)) refuse("a line around text of another colour");
          all.add(one);
        }
      if (all.size > 1 && worded.has(element)) refuse("two lines on a part of a text");
      if (all.size) more.push("text-decoration:" + [...all].join(" "));
    }
    // It takes a light for one of linearRGB already, and the colour of a shadow for one of that, but only in sRGB.
    if (/^fe(?:DropShadow|(?:Diffuse|Specular)Lighting)$/.test(element.name)) {
      const shadow = element.name === "feDropShadow";
      const key = shadow ? "flood-color" : "lighting-color";
      const given = said(key, element) ?? (shadow ? "black" : "white");
      const spaces = values("color-interpolation-filters", element).map((space) => space === "sRGB");
      if (spaces.includes(shadow) && !/^(?:white|black|red|lime|blue|yellow|aqua|cyan|magenta|fuchsia)$/.test(given)) {
        if (given[0] !== "#" || spaces.includes(!shadow)) refuse(key + ": " + given.slice(0, 40));
        else more.push(key + ":#" + (given.length < 7 ? given.slice(1).replace(/./g, "$&$&") : given.slice(1)).replace(/../g, (part, at) => {
          if (at > 5) return shadow ? part : "";
          const c = parseInt(part, 16) / 255;
          return hex(c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        }));
      }
    }
    return more.join(";");
  }
  at = 0;
  // Whether a part of the <text> this is in has a textLength, and what would change how that works out.
  let [partly, shifted] = [false, false];
  const fitted = elements.some(([{ name, textLength }]) => name === "tspan" && textLength !== undefined);
  const shared = ["stroke-width", "stroke-dasharray", "stroke-dashoffset"].filter((key) => ruled.get(key)?.some(([, given]) => given.includes("%")));
  result = result.replace(tags, (tag, type, css, name) => {
    if (!name) return tag;
    const [element, within, attributes] = elements[at++];
    for (const key of unsure.get(element) ?? [])
      for (const given of /^(?:visibility|(?:fill|stroke)-opacity|stroke-dashoffset)$/.test(key) ? values(key, element) : [said(key, element)])
        if (hides(key, given)) refuse(`an animation from ${key}: ${given.slice(0, 20)}`);
    const signs = marks.size ? had(element === top ? outermost : read(name, attributes)) : "";
    const ends = marked && /^(?:path|line|polyline|polygon)$/.test(name) ? ["start", "mid", "end"].filter((at) => values("marker-" + at, element).some((given) => given.includes("url("))) : [];
    const middle = ends.includes("mid");
    // Inside a pattern the renderer takes that pattern for no paint, whatever it says to fall back on.
    if (ends.length && values("stroke", element).some((given) => /^(?:none)?$/.test(given))) for (const id of linked(values("fill", element).join()))
      for (let part = parents.get(element); part; part = parents.get(part)) if (part.name === "pattern" && part.id === id) refuse("a marker on a shape filled with the pattern it is in");
    const curved = name === "path" && /[csqta]/i.test(element.d) && measured(element);
    if (curved || ends.length) {
      const { d, mid, lone, single } = tighter((name === "path" ? element.d : "M" + element.points) ?? "");
      // There a browser has one at the end, and at the start of what is closed.
      if (single && (ends.includes("end") || (name === "polygon" && ends.includes("start")))) refuse(`a marker on a <${name}> with one point`);
      else if (lone && ends.length) refuse("a marker on a path with an empty part");
      else if (middle && mid) refuse("marker-mid on an arc over a quarter turn or a path with a closed part");
      else if (middle && curved && d) refuse("marker-mid on a curve whose size counts for a paint, clip, mask or filter");
      if (d && curved && !middle) tag = tag.replace(/([\w:.-]+)(\s*=\s*)("[^"]*"|'[^']*')/g, (whole, key, equals) => (key === "d" ? key + equals + '"' + d + '"' : whole));
    }
    if (name === "text" && element.textLength !== undefined && /^\s*spacingAndGlyphs/.test(element.lengthAdjust))
      for (const key of ["letter-spacing", "word-spacing"]) if (values(key, element).some((given) => nonzero.test(given))) refuse("textLength with " + key);
    if (name === "text" && element.textLength !== undefined && values("text-anchor", element).some((given) => given && given !== "start")) refuse("textLength with text-anchor");
    if (fitted && within) {
      if (name === "text") partly = shifted = false;
      else if (name === "tspan" && element.textLength !== undefined) partly = true;
      // The renderer takes lengthAdjust from around too.
      if (["text-anchor", "lengthAdjust"].some((key) => values(key, element).some((given) => /^\s*(?:middle|end|spacingAndGlyphs)/.test(given)))) shifted = true;
      if (partly && shifted) refuse("textLength with <tspan>");
    }
    if (symbolic.has(element) || moved.get(element)?.across)
      for (const key of shared) if (said(key, element)?.includes("%") && !said(key, element, true)?.includes("%")) refuse(`CSS ${key} in % in a <symbol>`);
    // And one that comes from the symbol or what is around it. The renderer knows the size of an <svg> in one itself,
    // unless that is the size of a symbol without a viewBox.
    const inner = frames.get(element);
    let icon = inner;
    while (icon?.name === "svg" && symbolic.has(icon) && !icon.viewBox && asked(icon).every((side) => !side)) icon = frames.get(icon);
    if (shared.length && (drawn.test(name) || (within && worded.has(element))) && (moved.get(element)?.across || (icon?.name === "symbol" && uses.has(icon) && !isFullFrame(icon) && (icon === inner || !icon.viewBox))) && ![...missing].some((one) => one.includes("%")))
      for (const key of shared) if (values(key, element).some((given) => given.includes("%"))) refuse(`CSS ${key} in % in a <symbol>`);
    if (/^(?:fill|content|stroke|border)-box/.test(said("transform-box", element)) && turns.test(said("transform", element))) refuse("CSS transform-box");
    if (handwritten && lined && /line/.test(said("text-decoration", element)) && said("text-decoration-color", element)) refuse("CSS text-decoration-color");
    if (bare && values("color", element).some(Boolean) && [...functions].some(([id, { plain }]) => plain && said("filter", element)?.includes(`(#${id})`))) refuse("drop-shadow() without a colour");
    if (within && name !== "text" && said("writing-mode", element) && values("writing-mode", parents.get(element)).some((given) => /^(?:vertical|tb)/.test(given))) refuse(`writing-mode on <${name}>`);
    const more = repeated(element, within);
    const rest = tag.slice(name.length + 1);
    return `<${name}${signs}${more ? styled(rest, encode(more)) : rest}`;
  });
  const offsets = new Set(elements.flatMap(([element]) => (/^[^%]*[1-9][^%]*$/.test(element.startOffset) ? [target(element)] : [])));
  for (const [element, dashed, longer] of counted) {
    if (reached("stroke-dasharray", element) || (dashed && (!(longer > 0 && longer < Infinity) || reached("stroke-dashoffset", element)))) refuse("pathLength with stroke-dasharray");
    if (offsets.has(element)) refuse("pathLength with startOffset");
  }
  if ([...reversed].some((id) => starts.has(id))) refuse("auto-start-reverse at the start of a line");
  const keeps = (at) => handwritten && values("white-space", elements[at][0]).find((given) => /^(?:pre|break)/.test(given))?.slice(0, 40);
  const { svg: written, wide } = spaced(result, keeps, (at) => said("white-space", elements[at][0]));
  if (wide) refuse("white-space: " + wide);
  const [background, turning] = [look.background?.size || undefined, look.transform?.size];
  if (background && doubt) refuse(doubt);
  // The background isn't part of what these apply to.
  const layer = ["opacity", "filter", "mask", "clip-path", "mix-blend-mode", "display", "visibility"].find((name) => {
    const given = said(name, top);
    return given && !(name === "visibility" ? /^visible/ : misread[name][1] ?? none).test(given);
  });
  // On a white page a white one looks the same either way.
  if (background && layer && (cast || !/^(?:white|#f+)$/i.test(background))) refuse((cast ? "filter" : layer) + " with a background");
  let turn;
  if (turning?.trim()) {
    // Around the middle, as a browser does. Lengths would be in the page's units, not the picture's.
    const n = "[-+\\d.e]+";
    const plain = new RegExp(`^(?:[\\s,]*(?:(?:rotate|skew[XY])\\(\\s*${n}\\s*\\)|scale\\(\\s*${n}(?:[\\s,]+${n})?\\s*\\)|matrix\\(\\s*(?:${n}[\\s,]+){4}0[\\s,]+0\\s*\\)))+[\\s,]*$`);
    if (!plain.test(turning) || everyTurn || background || layer === "filter" || !/^\s*(?:xMidYMid(?:\s+(?:meet|slice))?\s*)?$/.test(top.preserveAspectRatio ?? "")) refuse("transform on <svg>");
    const [x, y, width, height] = size === undefined ? top.viewBox.trim().split(/[\s,]+/).map(Number) : [0, 0, +top.width, +top.height];
    const [cx, cy] = [x + width / 2, y + height / 2];
    turn = ` transform="translate(${cx} ${cy}) ${encode(turning)} translate(${-cx} ${-cy})"`;
  }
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
  return { svg: written, background, sized, css, turn, functions, whole, top, missing: [...missing].slice(0, 5).join(", ") };
}

// What the picture shows of the units its shapes are in: from where, and how much.
function view({ width, height, viewBox, preserveAspectRatio = "" }, sized) {
  const [x, y, across, down] = sized ? [0, 0, +width, +height] : viewBox.trim().split(/[\s,]+/).map(Number);
  const [wide, high] = [width / across, height / down];
  const scale = /slice/.test(preserveAspectRatio) ? Math.max(wide, high) : Math.min(wide, high);
  const align = /x(Min|Mid|Max)Y(Min|Mid|Max)/.exec(preserveAspectRatio)?.slice(1) ?? ["Mid", "Mid"];
  const seen = [width / scale, height / scale];
  const start = [x, y].map((from, i) => from - (seen[i] - [across, down][i]) * { Min: 0, Mid: 0.5, Max: 1 }[align[i]]);
  return { start, seen, unit: 1 / scale, uneven: /none/.test(preserveAspectRatio) && Math.abs(wide / high - 1) > 0.001 };
}

// Where the layers are, what is painted in tiles, and what has a filter: which, and with what matrix and box.
function layers(Resvg, drawing, functions) {
  const text = drawing.toString();
  const attribute = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  const links = (tag, name) => [...(attribute(tag, name) ?? "").matchAll(/url\(#([^)]*)\)/g)].map(([, id]) => id);
  const numbers = (tag, ...names) => names.map((name) => +(attribute(tag, name) ?? 0));
  const measure = (shapes) => {
    if (!shapes) return;
    const alone = new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1">${shapes}</svg>`);
    const box = alone.getBBox();
    alone.free();
    return box && [box.x, box.y, box.x + box.width, box.y + box.height];
  };
  const path = ([x, y, right, bottom]) => `<path d="M${x} ${y}H${right}V${bottom}H${x}z"/>`;
  const filters = new Map(text.split(/(?=<filter )/).slice(1).map((one) => {
    const [tag] = /^<filter (?:"[^"]*"|[^">])*>/.exec(one);
    const markup = one.slice(tag.length).split("</filter>")[0];
    // What the renderer lays out along the page, whichever way the shape is turned.
    const upright = /\sd[xy]="-?[\d.]*[1-9]|<fe(?:Turbulence|Tile|Image|DisplacementMap|ConvolveMatrix|DiffuseLighting|SpecularLighting)\b|<feFlood[^>]*flood-opacity="(?!0")/.test(markup);
    // How far from a pixel it reads. These read anywhere in its region.
    const reach = /<fe(?:Tile|Image|ConvolveMatrix)\b/.test(markup) ? Infinity :
      [...markup.matchAll(/\s(stdDeviation|dx|dy|radius|scale)="([^"]*)"/g)].reduce((sum, [, name, given]) =>
        sum + Math.max(...given.split(" ").map(Math.abs)) * ({ stdDeviation: 3, scale: 0.5 }[name] ?? 1), 0);
    return [attribute(tag, "id"), { tag, upright, blurs: markup.includes("stdDeviation"), reach }];
  }));
  // The renderer sizes layers and filters by the box around the points of each shape, turned along with it.
  const extent = (tag, outline) => {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    let i = 0;
    for (const [n] of attribute(tag, "d").matchAll(/-?[\d.]+(?:e[-+]?\d+)?/g)) {
      box[i] = Math.min(box[i], n);
      box[i + 2] = Math.max(box[i + 2], n);
      i = 1 - i;
    }
    return path(box.map((side, k) => side + (k < 2 ? -outline : outline)));
  };
  // Filters count the shapes in them without what other filters add: bare without outlines, and ink with them.
  const measured = [...filters.keys()].some((id) => !id.startsWith("~"));
  const inside = new Map();
  const found = { filtered: [], placed: [], tiles: [], unsupported: undefined };
  const open = [{ shapes: "", hull: "", bare: "", ink: "", matrix: [1, 0, 0, 1, 0, 0], reads: [0, 0] }];
  for (const [tag, end, name] of text.matchAll(/<(\/?)(g|mask|pattern|path|image|clipPath)\b(?:"[^"]*"|[^">])*>/g)) {
    const around = open.at(-1);
    if (!end) {
      around.first ??= attribute(tag, "id") ?? "";
      if (name === "path") {
        const plain = tag.replace(/url\([^)]*\)/g, "#000");
        around.shapes += plain;
        around.hull += extent(plain, attribute(plain, "stroke") === "none" ? 0 : +(attribute(plain, "stroke-width") ?? 1) / 2);
        if (measured) [around.bare, around.ink] = [around.bare + extent(plain, 0), around.ink + plain];
        // A tile is drawn on its own, neither turned nor mirrored.
        for (const id of [...links(tag, "fill"), ...links(tag, "stroke")]) {
          const { shapes, holds, scale } = inside.get(id) ?? {};
          const box = holds && measure(shapes);
          if (box) found.tiles.push([0, 1].map((i) => -box[i] * scale * Math.hypot(around.matrix[2 * i], around.matrix[2 * i + 1])));
        }
      } else if (name === "image") {
        const [x, y, width, height] = numbers(tag, "x", "y", "width", "height");
        for (const kind of ["shapes", "hull", "bare", "ink"]) around[kind] += path([x, y, x + width, y + height]);
      } else if (!tag.endsWith("/>")) {
        const [a, b, c, d, e, f] = around.matrix;
        const own = (attribute(tag, "transform") ?? "").match(/-?[\d.]+(?:e[-+]?\d+)?/g)?.map(Number) ?? [1, 0, 0, 1, 0, 0];
        const [p, q, r, s, t, u] = own;
        const matrix = [a * p + c * q, b * p + d * q, a * r + c * s, b * r + d * s, a * t + c * u + e, b * t + d * u + f];
        // How far past the picture its filter and those around it read, together.
        const reads = around.reads.map((sum, i) =>
          links(tag, "filter").reduce((sum, id) => sum + (filters.get(id)?.reach ?? 0) * Math.hypot(matrix[i], matrix[i + 2]), sum));
        open.push({ tag, own, shapes: "", hull: "", bare: "", ink: "", matrix, reads });
      }
      continue;
    }
    if (name === "path" || name === "image") continue;
    const { tag: start, own, matrix, reads, first, ...held } = open.pop();
    if (name === "clipPath") continue;
    if (name !== "g") {
      const turn = (attribute(start, "patternTransform") ?? "").match(/-?[\d.]+(?:e[-+]?\d+)?/g)?.map(Number) ?? [1, 0, 0, 1];
      inside.set(attribute(start, "id"), { ...held, scale: Math.max(Math.hypot(turn[0], turn[1]), Math.hypot(turn[2], turn[3])) });
      continue;
    }
    let { shapes, hull, bare, ink, holds } = held;
    const layer = /\s(?:opacity|clip-path|mask|filter)=|mix-blend-mode|isolation:isolate/.test(start);
    if (layer) {
      for (const id of links(start, "mask")) {
        shapes += inside.get(id)?.shapes ?? "";
        holds ||= inside.get(id)?.holds;
      }
      let box = measure(shapes);
      const used = links(start, "filter");
      if (box) {
        for (const id of used) {
          const { reach } = functions.get(id) ?? {};
          if (reach !== undefined) {
            box = [box[0] - reach, box[1] - reach, box[2] + reach, box[3] + reach];
            continue;
          }
          const { tag = "", upright, blurs } = filters.get(id) ?? {};
          const [x, y, width, height] = numbers(tag, "x", "y", "width", "height");
          let region = [x, y, x + width, y + height];
          if (!attribute(tag, "filterUnits")) {
            const plain = measure(bare) ?? box;
            region = region.map((share, i) => plain[i % 2] + share * (plain[(i % 2) + 2] - plain[i % 2]));
          }
          // It cuts the shape to that before it blurs it, and a browser after. Neither draws a straight line then.
          const ours = id.startsWith("~");
          const past = (box, share) => region[0] < region[2] && region[1] < region[3] &&
            [0, 1].some((i) => Math.max(region[i] - box[i], box[i + 2] - region[i + 2]) > (box[i + 2] - box[i]) * share);
          if (blurs && !ours && past(measure(ink) ?? box, 0.25)) found.unsupported ??= `url(#${id}) on a shape larger than the filter`;
          const [a, b, c, d] = matrix;
          // Those from above already fit.
          const askew = Math.abs(b) + Math.abs(c) > 1e-4 * (Math.abs(a) + Math.abs(d));
          if (!ours && (upright ? a < 0 || d < 0 || askew : askew && past(box, 0.02))) found.unsupported ??= `url(#${id}) on a turned or mirrored shape`;
          box = region;
        }
        // How far the filters around this one reach, in pixels of the picture.
        const around = used.length ? open.reduce((sum, { tag = "", matrix: [a, b, c, d] }) =>
          links(tag, "filter").reduce((sum, id) => sum + (functions.get(id)?.reach ?? Infinity) * Math.sqrt(Math.abs(a * d - b * c)), sum), 0) : 0;
        if (used.length) found.filtered.push({ id: attribute(start, "id") ?? first, used, matrix, box, around });
        shapes = path(box);
        const most = used.length ? undefined : measure(hull);
        if (most) box = box.map((side, i) => (i < 2 ? Math.min(side, most[i]) : Math.max(side, most[i])));
        hull = most ? path(box) : "";
        const [a, b, c, d, e, f] = matrix;
        const ends = [0, 2].flatMap((i) => [1, 3].map((k) => [a * box[i] + c * box[k] + e, b * box[i] + d * box[k] + f]));
        const sides = [0, 1].map((i) => ends.map((end) => end[i]));
        found.placed.push({ holds, reads, from: sides.map((side) => Math.min(...side)), to: sides.map((side) => Math.max(...side)) });
      }
    }
    const parent = open.at(-1);
    const place = (given) => given && `<g transform="matrix(${own.join(" ")})">${given}</g>`;
    if (layer && bare) [bare, ink] = [bare, ink].map((given) => path(measure(given) ?? [0, 0, 0, 0]));
    parent.shapes += place(shapes);
    parent.hull += place(hull);
    parent.bare += place(bare);
    parent.ink += place(ink);
    parent.holds ||= layer || holds;
  }
  return found;
}

// Gives every element with a CSS filter function a filter as large as it needs.
function reaching(Resvg, svg, font, functions, whole, { start, seen, unit }) {
  const define = (id, one, [x, y, right, bottom], [a, b, c, d]) => {
    // The renderer moves a shadow along the page, whichever way the shape is turned.
    const markup = functions.get(one).markup.replace(/dx="([^"]*)" dy="([^"]*)"/g, (_, dx, dy) =>
      `dx="${(a * dx + c * dy) / Math.hypot(a, b)}" dy="${(b * dx + d * dy) / Math.hypot(c, d)}"`);
    return `<filter id="${id}" filterUnits="userSpaceOnUse" x="${x}" y="${y}" width="${right - x}" height="${bottom - y}" color-interpolation-filters="sRGB">${markup}</filter>`;
  };
  const finish = (svg, more) => svg.replace(/<\/svg\s*>\s*(?:<!--[^]*?-->\s*)*$/, (end) => "<defs>" + more + "</defs>" + end);
  // The renderer reports an element by its ID, or by the first one in it, but not the picture or a <switch>.
  const ids = new Map();
  let named = svg;
  if (!whole)
    named = svg.replace(tags, (tag, type, css, name, attributes) => {
      if (!name) return tag;
      const given = read(name, attributes).id;
      const id = given ?? "~e" + ids.size;
      ids.set(id, (ids.get(id) ?? 0) + 1);
      return `<${name}${given === undefined ? ` id="${id}"` : ""}${attributes}>`;
    });
  const all = [-1e5, -1e5, 1e5, 1e5];
  const drawing = new Resvg(finish(named, [...functions.keys()].map((id) => define(id, id, all, [1, 0, 0, 1])).join("")), { font });
  const { filtered } = layers(Resvg, drawing, functions);
  drawing.free();
  const own = new Map();
  // What <use> draws has no ID, so all of it shares one filter.
  const shared = new Map([...functions.keys()].map((id) => [id, { box: [0, 0, 1, 1], matrix: [1, 0, 0, 1], fresh: true }]));
  let turned = false;
  const join = (one, { box, matrix }) => {
    const { box: [x, y, right, bottom], matrix: before } = shared.get(one);
    const angle = ([a, b, c, d]) => [a / Math.hypot(a, b), b / Math.hypot(a, b), c / Math.hypot(c, d), d / Math.hypot(c, d)];
    if (/dx=/.test(functions.get(one).markup) && angle(before).some((part, i) => Math.abs(part - angle(matrix)[i]) > 0.01)) turned = true;
    return { matrix, box: [Math.min(x, box[0]), Math.min(y, box[1]), Math.max(right, box[2]), Math.max(bottom, box[3])] };
  };
  for (const { id, used, matrix, box, around } of filtered) {
    if (!used.some((one) => functions.has(one))) continue;
    const [a, b, c, d, e, f] = matrix;
    const area = a * d - b * c;
    if (used.every((one) => functions.has(one)) && area) {
      // Only what can reach the picture counts, so that a large shape doesn't take a large layer.
      const reach = used.reduce((sum, one) => sum + functions.get(one).reach, around / Math.sqrt(Math.abs(area)));
      const corners = [0, 1].flatMap((i) => [0, 1].map((k) => [start[0] + i * seen[0] - e, start[1] + k * seen[1] - f]))
        .map(([x, y]) => [(d * x - c * y) / area, (a * y - b * x) / area]);
      for (const i of [0, 1]) {
        const [from, to] = [Math.min(...corners.map((at) => at[i])) - reach, Math.max(...corners.map((at) => at[i])) + reach];
        // At its very edge a moved shadow gets a pixel more, so keep two of them clear.
        const edge = (2 * unit) / Math.sqrt(Math.abs(area));
        if (box[i] >= to || box[i + 2] <= from) [box[i], box[i + 2]] = [from, from + edge];
        else [box[i], box[i + 2]] = [Math.max(box[i], from) - edge, Math.min(box[i + 2], to) + edge];
      }
    }
    if (ids.get(id) === 1) own.set(id, { used, box, matrix });
    else for (const one of used.filter((one) => functions.has(one))) shared.set(one, shared.get(one).fresh ? { box, matrix } : join(one, { box, matrix }));
  }
  // A copy that <use> makes has the filter of its original, so that one must be large enough for it too.
  for (const entry of own.values())
    for (const one of entry.used) if (shared.has(one) && !shared.get(one).fresh) entry.box = join(one, entry).box;
  let more = [...shared].map(([id, { box, matrix }]) => define(id, id, box, matrix)).join("");
  let count = 0;
  const result = named.replace(tags, (tag, type, css, name, attributes) => {
    const { used, box, matrix } = (name && own.get(read(name, attributes).id)) || {};
    if (!used) return tag;
    const filter = "filter:" + used.map((one) => {
      if (!functions.has(one)) return `url(#${one})`;
      const mine = `~${count++}-`;
      more += define(mine, one, box, matrix);
      return `url(#${mine})`;
    }).join(" ");
    return `<${name}${styled(attributes, filter)}>`;
  });
  return { svg: finish(result, more), turned };
}

// How much larger the canvas must be, in pixels: twice its width or height from the top left of the layer
// around it, the renderer leaves out the rest of a layer, and it stops at one that lies past that as a whole.
function room({ placed, tiles }, { start, seen, uneven }, width, height) {
  const pixel = width / seen[0];
  const [before, after] = [[0, 0], [0, 0]];
  const full = [width, height].map((side, i) => {
    let [past, last] = [0, side];
    for (const { holds, reads, from, to } of placed) {
      const [first, end] = [from[i], to[i]].map((at) => (at - start[i]) * pixel);
      if (holds) before[i] = Math.max(before[i], -first);
      // What a filter reads outside the picture must be there too.
      const reach = reads[i] * pixel;
      past = Math.max(past, -end, Math.min(-first, reach));
      last = Math.max(last, first, Math.min(end, side + reach));
      after[i] = Math.max(after[i], end);
    }
    for (const tile of tiles) before[i] = Math.max(before[i], tile[i] * pixel);
    const need = Math.max((before[i] + last) / 2, past / 2) + 8;
    return need > side ? Math.ceil(need) : side;
  });
  if (full[0] === width && full[1] === height) return;
  const largest = uneven ? Infinity : Math.max(full[0] * full[1], [0, 1].reduce((area, i) => area * (before[i] + Math.min(2 * full[i], after[i])), 1));
  return { start, full, pixel, largest };
}

// Whether anything shows past the right or bottom edge. The outer half of a thin frame may.
function cropped(Resvg, drawing) {
  const over = (box, by) => box && (box.x + box.width > drawing.width + by || box.y + box.height > drawing.height + by);
  const box = drawing.getBBox();
  if (!over(box, 2)) return false;
  // Twice as much holds the layers that start before the left or top edge.
  const [width, height] = [[drawing.width, box.x, box.x + box.width], [drawing.height, box.y, box.y + box.height]].map(([side, from, to]) => Math.ceil(Math.max(side, to, (to - from) / 2 + 4)));
  // That box counts what is clipped or transparent too, so look at the pixels, unless there are too many.
  if (width * height > 4e6) return true;
  const whole = new Resvg(drawing.toString().replace(/^<svg [^>]*?viewBox="[^"]*"/, `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"`));
  const shown = over(whole.innerBBox(), 2);
  whole.free();
  return shown;
}

// The renderer takes a label's symbols from another font only if both make as many glyphs of it. A letter
// with its accent apart, or a note that an emoji is one, would change that. Either can be written as
// a code, except in CDATA. The codes of XML's own characters stay.
const composed = (svg) => svg
  .replace(/<!\[CDATA\[[^]*?(?:\]\]>|$)|&#(?:x([\da-f]{2,6})|(\d{3,7}));/gi, (part, x, d) => {
    const code = x ? parseInt(x, 16) : +d;
    return code > 127 && code <= 0x10ffff ? String.fromCodePoint(code) : part;
  })
  .replaceAll("\ufe0f", "").normalize();

const largest = 3_000_000;
// The pixels of the largest layer. A picture may need a few, at 4 bytes each.
const largestLayer = 40_000_000;
function picture({ Resvg }, { svg: given, width, handwritten, size, unread, css: used, root }) {
  const font = {
    fontBuffers: fonts, defaultFontFamily: "Arimo", defaultFontSize: 16, sansSerifFamily: "Arimo", serifFamily: "Arimo",
    monospaceFamily: "Arimo", cursiveFamily: "Arimo", fantasyFamily: "Arimo",
  };
  // Only valid XML gets past this, which is what the checks read.
  new Resvg(given, { font }).free();
  const source = composed(given);
  const missing = unknown(source);
  if (missing.length) return { missing: missing.slice(0, 5).join(" ") };
  const { svg: flat, background, sized, css, turn, functions, whole, top, missing: unsupported } = supported(Resvg, source, handwritten, size, composed(root));
  // The server lays it out again with these.
  if (!used && Object.keys(css).length) return { css };
  if (unsupported || unread) return { unsupported: unsupported || unread };
  const shown = view(top, size !== undefined);
  // Before the filters, because a shadow turns with it.
  let svg = turn ? flat.replace("<svg", () => "<svg" + turn) : flat;
  if (functions.size) {
    const { svg: larger, turned } = reaching(Resvg, svg, font, functions, whole, shown);
    if (turned) return { unsupported: "drop-shadow() on a <use> that is turned" };
    svg = larger;
  }
  if (turn) {
    // A browser cuts it off at its edges before turning it.
    const drawing = new Resvg(svg.replace(turn, ""), { font });
    const box = drawing.getBBox();
    const outside = box && (box.x < -2 || box.y < -2 || box.x + box.width > drawing.width + 2 || box.y + box.height > drawing.height + 2);
    drawing.free();
    if (outside) return { unsupported: "transform on <svg>" };
  }
  const least = width / 2;
  let extent;
  for (;;) {
    let drawing = new Resvg(svg, { font, background, fitTo: { mode: "width", value: width } });
    if (size !== undefined && (size || sized) && cropped(Resvg, drawing)) return { unsupported: (size || sized) + " without a viewBox" };
    const height = Math.ceil((width * top.height) / top.width);
    extent ??= layers(Resvg, drawing, new Map());
    if (extent.unsupported) return { unsupported: extent.unsupported };
    const more = room(extent, shown, width, height);
    if (more?.largest > largestLayer) {
      drawing.free();
      if (width <= least || more.largest === Infinity) return { unsupported: "shapes too far outside the picture" };
      width = Math.max(1, Math.floor(least));
      continue;
    }
    if (more) {
      const box = drawing.getBBox();
      drawing.free();
      drawing = new Resvg(svg, { font, background, fitTo: { mode: "width", value: more.full[0] }, crop: { left: 0, top: 0, right: width, bottom: height } });
      [box.x, box.y] = more.start;
      [box.width, box.height] = more.full.map((side) => side / more.pixel);
      drawing.cropByBBox(box);
    }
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
