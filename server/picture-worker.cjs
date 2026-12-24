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
function unknown(svg) {
  const shown = svg
    .replace(/<!--[^]*?-->|<(title|desc|style|metadata|script)\b[^>]*(?:\/>|>[^]*?<\/\1\s*>)|<!\[CDATA\[([^]*?)\]\]>|<[^>]*>/g,
      // CDATA is shown as written, so nothing in it is a reference.
      (_, tag, cdata = "") => " " + cdata.replace(/&/g, " ") + " ")
    .replace(/&#(?:x([\da-f]+)|(\d+));/gi, (_, hex, dec) => String.fromCodePoint(hex ? parseInt(hex, 16) : +dec));
  // Spaces, joiners and combining marks draw nothing of their own.
  return [...new Set(shown.match(/[^\p{C}\p{Z}\p{M}]/gu))].filter((c) => !covered.has(c.codePointAt(0)));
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
const idle = /^(?:--|-|cursor$|pointer-|user-select|transition|animation|will-change|margin|m(?:ax|in)-|position$|top$|left$|right$|bottom$|z-index|line-height|text-align$|border-radius|box-|outline|color-scheme|print-color|forced-color|transform-box|touch-action|font-(?:feature|optical|smooth|synthesis|display|language)|text-size-adjust|content$|font-variant-numeric$|flex|gap$|align-(?:items|content|self)|justify-|float|word-break|overflow-(?:wrap|x|y|anchor)|tab-size|hyphens|quotes|contain|object-|aspect-ratio|scroll|resize|appearance|vertical-align)/;
// Of these, a shape takes only a width and height, and the whole picture only a border and padding.
const outer = /^(?:background|border|padding|width$|height$)/;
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
  "vector-effect": /^non/i, "white-space": /^(?:pre|break)/i, "font-variant": /^(?!normal|[a-z]+-nums$)/i, "font-weight": /^lighter/i,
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
// Comments, style sheets with their type and CSS, CDATA, and opening tags with their name and attributes.
const tags = /<!--[^]*?-->|<style\b([^>]*)(?<!\/)>([^]*?)<\/style\s*>|<!\[CDATA\[[^]*?\]\]>|<([\w:.-]+)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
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
  parts.forEach((part, i) => {
    const [, end, name] = /^<(\/?)([\w:.-]+)/.exec(part) ?? [];
    if (name) {
      if (end) open.pop();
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
    const shown = cdata ?? decode(part);
    if (!shown) return;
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
  return parts.join("");
}

// Mermaid's own CSS sets much that never applied to a picture, so there only its values are checked.
// size: undefined if it has a viewBox.
function supported(svg, handwritten, size) {
  const missing = new Set();
  const byId = new Map();
  // The picture's own <svg>, then those inside it and symbols.
  const frames = [];
  for (const [, , , name, attributes] of svg.matchAll(tags)) {
    if (!name) continue;
    const element = read(name, attributes);
    if (element.id !== undefined && !byId.has(element.id)) byId.set(element.id, element);
    if (name === "svg" || name === "symbol") frames.push(element);
  }
  const top = frames.shift();
  const marked = /marker(?:-start|-mid|-end)?\s*[:=]/.test(svg);
  const [starts, reversed] = [new Set(), new Set()];
  // The sizes CSS gives the whole picture, and its transform.
  const own = {};
  let background, turn;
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
      /"[^"]*"|'[^']*'|\burl\((?:\s*(?:"[^"]*"|'[^']*')\s*|[^)]*)\)|\b((?:rgb|hsl)a?)\(([^()]*)\)|([a-z][\w-]*)\(|#[\da-f]+|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?([a-z]+)|[a-z][\w-]*/gi,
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

  // On an <svg> inside the picture these are applied twice, and on a symbol a transform isn't applied.
  function framed(name, given, frame) {
    if ((name === "transform" || (frame === "svg" && /^(?:opacity|filter|mask)$/.test(name))) && !/^(?:none|1(?:\.0*)?|100%|)$/.test(given.trim()))
      refuse(name + " on <" + frame + ">");
  }

  // root: how much these declarations weigh, if they are for the picture as a whole.
  // frame: the name of an inner <svg> or symbol they are for.
  function declarations(items, root, frame) {
    const kept = [];
    for (const { text } of items) {
      if (text === undefined) {
        refuse("nested CSS rules");
        continue;
      }
      const colon = text.indexOf(":");
      const name = text.slice(0, colon).trim().toLowerCase();
      const given = text.slice(colon + 1).trim();
      if (colon < 1 || !given || name.startsWith("--")) continue;
      if (name === "marker") {
        for (const at of ["-start:", "-mid:", "-end:"]) kept.push(name + at + value(name + at.slice(0, -1), given));
        continue;
      }
      if (frame) framed(name, given, frame);
      if (/^(?:(?:min|max)-)?(?:width|height)$|^aspect-ratio$/.test(name)) {
        if (frame === "svg") refuse("CSS " + name);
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
      else if (!handwritten || idle.test(name)) continue;
      else if (root && /^background(?:-color)?$/.test(name)) {
        const fill = value(name, given).replace(/\s*!important$/, "");
        if (/\s|\(|currentColor/.test(fill) || (background && background !== fill)) refuse("CSS " + name);
        else if (!/^(?:none|transparent)$/i.test(fill)) background = fill;
      } else if (!outer.test(name) || (root ? /^[bp]/ : /^[wh]/).test(name)) refuse("CSS " + name);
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
        const last = one.split(/[\s>+]+/).at(-1);
        const kept = declarations(inner, one === ":root" ? 1e3 : weigh(one, top), frames.find((frame) => weigh(last, frame))?.name);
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

  let first = true;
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
      if (!name) return tag;
      const element = read(name, attributes);
      const root = first;
      first = false;
      // A browser leaves out what needs an extension it lacks, as Illustrator writes for itself.
      if (/^(?:\w+:)?foreignObject$/.test(name) && !/^(?!.*(?:xhtml|MathML)).*\S/s.test(element.requiredExtensions ?? "")) refuse("foreignObject");
      const frame = !root && (name === "svg" || name === "symbol") ? name : undefined;
      const symbol = name === "use" && byId.get((element.href ?? element["xlink:href"] ?? "").trim().slice(1));
      let more = "";
      // Without a size on <use>, a symbol's own counts.
      if (symbol?.name === "symbol")
        for (const side of ["width", "height"])
          if (element[side] === undefined && symbol[side]) more += ` ${side}="${encode(symbol[side])}"`;
      // Only lines and paths have markers, though a shape can inherit one.
      const unmarked = marked && /^(?:rect|circle|ellipse)$/.test(name) ? "marker-start:none;marker-mid:none;marker-end:none" : "";
      if (unmarked && element.style === undefined) more += ` style="${unmarked}"`;
      if (name === "image" && (element.width === undefined) !== (element.height === undefined) && /^\s*data:/i.test(element.href ?? element["xlink:href"]))
        refuse("<image> without a " + (element.width === undefined ? "width" : "height"));
      return "<" + name + more + attributes.replace(/([\w:.-]+)(\s*=\s*)("[^"]*"|'[^']*')/g, (whole, key, equals, quoted) => {
        const given = decode(quoted.slice(1, -1));
        let next = given;
        if (frame) {
          framed(key, given, frame);
          if (frame === "symbol" && /^[xy]$/.test(key) && parseFloat(given)) refuse(key + " on <symbol>");
        }
        // Nothing is shown at this size, but the renderer reads it as no size.
        if (/^(?:width|height)$/.test(key) && (frame === "svg" || symbol?.name === "symbol") && parseFloat(given) === 0) refuse(`${key}="0"`);
        if (key === "style") next = [declarations(parse(given), root && inline, frame), unmarked].filter(Boolean).join(";");
        else if (key === "transform" && root) {
          turn ??= given;
          return "";
        // Browsers prefer href, dropped requiredFeatures, and read xml:space only on text.
        } else if ((key === "xlink:href" && element.href !== undefined) || key === "requiredFeatures" ||
          (key === "xml:space" && !/^(?:text|tspan|textPath|a)$/.test(name))) return "";
        else if (/^(?:xlink:)?href$/.test(key)) {
          // An SVG in here would need all of these checks as well.
          if (/image$/i.test(name) && /^\s*data:(?!image\/(?:png|jpe?g|gif)\s*[;,])/i.test(given)) refuse(given.trim().slice(5, 40).split(/[;,]/)[0] + " images");
        } else if (name === "textPath" && (key === "path" || (key === "side" && given.trim() === "right"))) refuse(key + " on <textPath>");
        else if (key === "transform-origin") refuse(key);
        else if (key === "orient" && given === "auto-start-reverse") {
          // The same as auto, but at the start of a line.
          reversed.add(element.id ?? "");
          next = "auto";
        } else if (key === "preserveAspectRatio" && (/^\s*defer/.test(given) || (name === "marker" && /^\s*xM.*slice/.test(given)))) refuse(key + ": " + given.slice(0, 40));
        else if (!given.trim() && presentation.has(key)) return "";
        else if (key !== "transform" && (presentation.has(key) || lengths.has(key))) next = value(key, given);
        if (next === undefined) return "";
        return next === given ? whole : key + equals + '"' + encode(next) + '"';
      }) + ">";
    },
  );
  if ([...reversed].some((id) => starts.has(id))) refuse("auto-start-reverse at the start of a line");
  result = spaced(result);
  if (turn?.trim() && turn !== "none") {
    // Around the middle, as a browser does. Lengths would be in the page's units, not the picture's.
    const n = "[-+\\d.e]+";
    const plain = new RegExp(`^(?:[\\s,]*(?:(?:rotate|skew[XY])\\(\\s*${n}\\s*\\)|scale\\(\\s*${n}(?:[\\s,]+${n})?\\s*\\)|matrix\\(\\s*(?:${n}[\\s,]+){4}0[\\s,]+0\\s*\\)))+[\\s,]*$`);
    if (!plain.test(turn) || background || !/^\s*(?:xMidYMid(?:\s+(?:meet|slice))?\s*)?$/.test(top.preserveAspectRatio ?? "")) refuse("transform on <svg>");
    const [x, y, width, height] = size === undefined ? top.viewBox.trim().split(/[\s,]+/).map(Number) : [0, 0, +top.width, +top.height];
    const [cx, cy] = [x + width / 2, y + height / 2];
    turn = ` transform="translate(${cx} ${cy}) ${encode(turn)} translate(${-cx} ${-cy})"`;
  } else turn = undefined;
  const css = {};
  let sized;
  for (const name of ["width", "height"]) {
    const given = own[name]?.size;
    if (given === undefined) continue;
    if (/^auto$|%$/i.test(given)) sized ??= "CSS " + name;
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
  return { svg: result, background, sized, css, turn, missing: [...missing].slice(0, 5).join(", ") };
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
