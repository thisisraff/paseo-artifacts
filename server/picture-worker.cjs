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

const main = characters(fonts[0]);
const covered = new Set(fonts.flatMap((font) => [...characters(font)]));

// resvg draws a whole label in the first other font that has all its characters. So the symbol and
// emoji fonts keep only what the main one lacks, what joins emoji, and the space it needs to hide
// characters without a width.
function without(font) {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
  const groups = [];
  let record;
  for (let i = 0; i < view.getUint16(4); i++) if (view.getUint32(12 + 16 * i) === 0x636d6170) record = 12 + 16 * i;
  const cmap = view.getUint32(record + 8);
  for (let k = 0; k < view.getUint16(cmap + 2) && !groups.length; k++) {
    const table = cmap + view.getUint32(cmap + 8 + 8 * k);
    if (view.getUint16(table) !== 12) continue;
    for (let at = table + 16; at < table + view.getUint32(table + 4); at += 12)
      for (let from = view.getUint32(at), code = from; code <= view.getUint32(at + 4); code++)
        if (!main.has(code) || [0x20, 0x200d, 0x2194, 0x2195, 0x2640, 0x2642].includes(code))
          groups.push(code, code, view.getUint32(at + 8) + code - from);
  }
  // A table with one format 12 list, after everything else.
  const end = Math.ceil(font.length / 4) * 4;
  const size = 16 + 4 * groups.length;
  const table = [1, 0x3000a, 12, 0xc0000, size, 0, groups.length / 3, ...groups];
  const result = new Uint8Array(end + 4 * table.length);
  result.set(font);
  const out = new DataView(result.buffer);
  table.forEach((n, i) => out.setUint32(end + 4 * i, n));
  out.setUint32(record + 8, end);
  out.setUint32(record + 12, 4 * table.length);
  return result;
}
const buffers = fonts.map((font, i) => (i < 4 ? font : without(font)));
const joined = characters(buffers[5]);

const plain = (svg) => svg
  .replace(/<!--[^]*?-->|<(title|desc|style|metadata|script)\b[^>]*(?:\/>|>[^]*?<\/\1\s*>)|<[^>]*>/g, " ")
  .replace(/&#(?:x([\da-f]+)|(\d+));/gi, (_, hex, dec) => String.fromCodePoint(hex ? parseInt(hex, 16) : +dec));
function unknown(svg) {
  const missing = new Set();
  // Spaces, joiners and combining marks draw nothing of their own.
  for (const c of plain(svg).match(/[^\p{C}\p{Z}\p{M}]/gu) ?? []) if (!covered.has(c.codePointAt(0))) missing.add(c);
  // Emoji joined into one glyph need a label to themselves, in one font, or resvg draws empty boxes.
  for (const label of svg.split(/<(?=\/?text[\s>])/)) {
    const text = plain("<" + label).trim();
    if ([...text].every((c) => joined.has(c.codePointAt(0)))) continue;
    for (const emoji of text.match(/[#*\d]\u20e3|\p{RI}{2}|\p{ExtPict}\p{EMod}?(?:\u200d\p{ExtPict}\p{EMod}?)*/gu) ?? [])
      if ([...emoji].length > 1) missing.add(emoji);
  }
  return [...missing];
}

// resvg skips what it can't read and says nothing, so a fill turns black or text goes missing.
// What has an exact equivalent it does read is rewritten. Anything else it would skip is named.
const words = (list) => new Set(list.split(" "));
const presentation = words(
  "alignment-baseline baseline-shift clip-path clip-rule color color-interpolation color-interpolation-filters " +
  "color-rendering direction display dominant-baseline fill fill-opacity fill-rule filter flood-color flood-opacity " +
  "font-family font-kerning font-size font-stretch font-style font-variant font-weight image-rendering isolation " +
  "letter-spacing lighting-color marker marker-end marker-mid marker-start mask mix-blend-mode opacity overflow " +
  "paint-order shape-rendering stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-linecap " +
  "stroke-linejoin stroke-miterlimit stroke-opacity stroke-width text-anchor text-decoration text-rendering " +
  "transform unicode-bidi vector-effect visibility white-space word-spacing writing-mode",
);
const lengths = words("x y x1 y1 x2 y2 width height r rx ry cx cy fx fy fr dx dy offset startOffset textLength markerWidth markerHeight refX refY pathLength");
// Without effect in an SVG picture, or only on its size, movement or outer edge.
const idle = /^(?:--|-|cursor$|pointer-|user-select|transition|animation|will-change|margin|m(?:ax|in)-|position$|top$|left$|right$|bottom$|z-index|line-height|text-align$|border-radius|box-|outline|color-scheme|print-color|forced-color|touch-action|font-(?:feature|optical|smooth|synthesis|display|language)|text-size-adjust|content$|flex|gap$|align-(?:items|content|self)|justify-|float|word-break|overflow-(?:wrap|x|y|anchor)|tab-size|hyphens|quotes|contain|object-|aspect-ratio|scroll|resize|appearance|vertical-align)/;
// Of these, a shape takes only a width and height, and the whole picture only a border and padding.
const outer = /^(?:background|border|padding|width$|height$)/;
const known = words(
  "url rgb rgba hsl hsla matrix translate scale rotate skewx skewy " +
  "blur brightness contrast drop-shadow grayscale hue-rotate invert opacity saturate sepia",
);
const units = words("em ex px in cm mm pt pc deg grad rad turn");
const system = words(
  "canvas canvastext linktext visitedtext activetext buttonface buttontext buttonborder field fieldtext highlight " +
  "highlighttext selecteditem selecteditemtext mark marktext graytext accentcolor accentcolortext",
);

// Values it reads past.
const ignored = {
  "vector-effect": /^non/i, "white-space": /^(?:pre|break)/i, "font-variant": /^(?!normal)/i, "font-weight": /^lighter/i,
  "paint-order": /^(?!normal|fill)/i, "text-decoration": /^(?!(?:none|underline|overline|line-through|\s)+$)/i,
  direction: /^rtl/i, fr: /[1-9]/, pathLength: /./,
};

// A browser's sizes. resvg takes these as shares of the size around the text.
const sizes = { "xx-small": 9, "x-small": 10, small: 13, medium: 16, large: 18, "x-large": 24, "xx-large": 32, "xxx-large": 48 };

const turns = /rotate|scale|skew|matrix/i;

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
const sheet = (css) => parse(css.split(/<!\[CDATA\[([^]*?)\]\]>/).map((part, i) => (i % 2 ? part : decode(part))).join(""));
const property = ({ text = "" }) => text.slice(0, Math.max(0, text.indexOf(":"))).trim().toLowerCase();
const read = (tag) => Object.fromEntries([...tag.matchAll(/([\w:.-]+)\s*=\s*("[^"]*"|'[^']*')/g)].map(([, key, given]) => [key, decode(given.slice(1, -1))]));
const encode = (text) => text.replace(/[&<>"]/g, (c) => "&#" + c.charCodeAt(0) + ";");

// Whether a rule is for an element, for the selectors the renderer applies. Any others are refused.
// A selector is read into its parts, with what stands between them: [" ", "g", ">", ".a"].
const steps = (selector) => (selector.match(/\s*[>+]\s*|\s+|(?:\[(?:"[^"]*"|'[^']*'|[^\]"'])*\]|[^\s>+[])+/g) ?? []).map((part) => part.trim() || " ");
const tests = /\[([\w:-]+)(?:([~|]?)=["']?([^\]"']*)["']?)?\]|([.#:]?)([^.#:[\s]+)/g;
function matches(element, path, at = path.length - 1) {
  if (!element) return false;
  for (const [, key, how, wanted, sign, name] of path[at].matchAll(tests)) {
    const { attributes } = element;
    const given = attributes[sign === "." ? "class" : sign === "#" ? "id" : key];
    if (key ? !(wanted === undefined ? given !== undefined
        : how === "~" ? given?.split(/\s+/).includes(wanted)
        : given === wanted || (how === "|" && given?.startsWith(wanted + "-")))
      : sign === "." ? !given?.split(/\s+/).includes(name)
      : sign === "#" ? given !== name
      : sign === ":" ? element.previous
      : name !== "*" && name !== element.name) return false;
  }
  if (at < 2) return true;
  const step = path[at - 1];
  if (step !== " ") return matches(step === ">" ? element.parent : element.previous, path, at - 2);
  for (let up = element.parent; up; up = up.parent) if (matches(up, path, at - 2)) return true;
  return false;
}

// What an element's animation properties come to, in the order they apply: one entry for each animation.
function animations(items) {
  const kinds = {
    "fill-mode": /^(?:forwards|both|backwards)$/i, "iteration-count": /^(?:infinite|[\d.]+)$/i,
    direction: /^(?:reverse|alternate|alternate-reverse)$/i, "play-state": /^paused$/i,
  };
  let set = {};
  for (const { text } of items) {
    const [, name, given] = /^\s*(?:-webkit-)?animation(?:-([\w-]+))?\s*:([^]*)$/i.exec(text) ?? [];
    if (given === undefined) continue;
    const list = given.replace(/\([^()]*\)/g, "").split(",").map((one) => one.trim().split(/[\s"']+/).filter(Boolean));
    if (name) set[name.toLowerCase()] = list.map(([word]) => word);
    else {
      set = { words: list };
      for (const [kind, pattern] of Object.entries(kinds)) set[kind] = list.map((one) => one.find((word) => pattern.test(word)));
    }
  }
  const pick = (kind, i) => set[kind]?.[i % set[kind].length] ?? "";
  return (set.name?.map((word) => [word]) ?? set.words ?? []).map((names, i) => ({
    names,
    // Whether it ends, and stays as its last frame has it.
    stays: /^(?:forwards|both)$/i.test(pick("fill-mode", i)) && /^(?:[1-9]\d*)?$/.test(pick("iteration-count", i)) &&
      /^(?:normal)?$/i.test(pick("direction", i)) && !/^paused$/i.test(pick("play-state", i)),
  }));
}

const maybe = /opacity$|^visibility$/;
// Words of an animation that name no keyframes.
const still = /^(?:none|ease(?:-in|-out|-in-out)?|linear|step-start|step-end|steps|cubic-bezier|infinite|normal|reverse|alternate(?:-reverse)?|forwards|backwards|both|running|paused|-?[\d.]+m?s|[\d.]+)$/i;
const moves = /opacity$|^visibility$|^stroke-dashoffset$|^(?:-webkit-)?animation/;
// A value that keeps a shape from being seen.
const hides = (name, text = "") =>
  name === "visibility" ? /^(?:hidden|collapse)/i.test(text) : name === "stroke-dashoffset" ? !!parseFloat(text) : parseFloat(text) === 0;

// Mermaid's own CSS sets much that never applied to a picture, so there only its values are checked.
function supported(svg, handwritten) {
  const missing = new Set();
  let background;
  const refuse = (what) => void missing.add(what);
  let [turned, box] = [false, ""];

  // A picture is drawn as its CSS animations leave it. By name: the properties each one changes, and
  // the declarations of its last frame.
  const frames = new Map();
  // The rules that may move, hide or show a shape, in the order they apply.
  const watched = [];
  // One more declaration for a shape beats every rule, as an animation does.
  function settle(element, items) {
    const all = [...watched.filter(({ path }) => matches(element, path)).flatMap((rule) => rule.items), ...items];
    // An important animation, or an important value an animation changes, wins in a browser in ways
    // that aren't worked out here.
    const animation = (item) => /^(?:-webkit-)?animation/.test(property(item));
    if (all.some(animation) && all.some((item) => /!\s*important\s*$/i.test(item.text) && (animation(item) || moves.test(property(item)) || property(item) === "transform")))
      refuse("!important on an animated shape");
    const shown = (element.shown = {});
    const show = (name, text) => {
      if (/^inherit$/i.test(text)) text = element.parent?.shown?.[name] ?? text;
      if (maybe.test(name) || name === "stroke-dashoffset") shown[name] = text;
    };
    const apply = (item) => show(property(item), item.text.slice(item.text.indexOf(":") + 1).trim());
    // The rest hide only their own element.
    for (const [name, text] of Object.entries(element.parent?.shown ?? {})) if (/^(?:visibility|(?:fill|stroke)-opacity|stroke-)/.test(name)) show(name, text);
    for (const [name, text] of Object.entries(element.attributes)) show(name, text);
    all.forEach(apply);
    const last = [];
    const unsure = new Set();
    for (const { names, stays } of animations(all)) {
      const frame = frames.get(names.find((name) => frames.has(name)));
      // A name that isn't a keyword but has no keyframes here, as in @media or from var(), may still show the shape.
      if (!frame) {
        if (names.some((word) => !still.test(word))) for (const name of ["opacity", "visibility"]) unsure.add(name);
        continue;
      }
      // An important value of anything the keyframes change wins over them in a browser.
      if (all.some((item) => frame.changes.includes(property(item)) && /!\s*important\s*$/i.test(item.text)))
        refuse("!important on an animated shape");
      if (stays) last.push(...frame.last);
      else for (const name of frame.changes) if (maybe.test(name)) unsure.add(name);
    }
    last.forEach(apply);
    for (const name of unsure) doubt(element, name);
    return last;
  }
  function doubt({ shown }, name) {
    if (hides(name, shown[name])) refuse("an animation from " + name + ": " + shown[name].slice(0, 20));
  }

  function value(name, given) {
    let [, text, important] = /^([^]*?)\s*(!\s*important)?$/i.exec(given);
    if (name === "font-family") return given;
    if (name === "font-size" && Object.hasOwn(sizes, text.toLowerCase())) return sizes[text.toLowerCase()] + "px" + (important ? " !important" : "");
    if (/^(?:initial|unset|revert|revert-layer)$/i.test(text)) return refuse(text.toLowerCase()), given;
    if (name === "transform") {
      turned ||= turns.test(text);
      text = text.replace(/\b(translate|scale)([XY])\(([^(),]*)\)/gi, (_, call, axis, by) => {
        const still = /^t/i.test(call) ? 0 : 1;
        return call + "(" + (/x/i.test(axis) ? [by, still] : [still, by]) + ")";
      });
    }
    const paint = /^(?:fill|stroke|color|(?:stop|flood|lighting)-color|background|background-color)$/.test(name);
    // Strings and url() stay as they are.
    const result = text.replace(
      /"[^"]*"|'[^']*'|\burl\([^)]*\)|\b((?:rgb|hsl)a?)\(([^()]*)\)|([a-z][\w-]*)\(|#[\da-f]+|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?([a-z]+)|[a-z][\w-]*/gi,
      (part, model, inside, call, unit) => {
        if (model) return colour(model, inside) ?? (refuse(model.toLowerCase() + "(" + inside.trim().slice(0, 40) + ")"), part);
        if (call && !known.has(call.toLowerCase())) refuse(call.toLowerCase() + "()");
        if (unit) {
          if (!units.has(unit.toLowerCase())) refuse("the unit " + unit);
          // The only lengths and angles a transform takes in SVG.
          if (name === "transform") return /^(?:px|deg)$/i.test(unit) ? part.slice(0, -unit.length) : (refuse(unit + " in transform"), part);
          return part.toLowerCase();
        }
        if (!paint) return part;
        const word = part.toLowerCase();
        if (system.has(word)) refuse("the colour " + part);
        return word === "currentcolor" ? "currentColor" : word === "rebeccapurple" ? "#663399" : part;
      },
    );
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
    const size = "(?:[\\d.]+(?:px|pt|pc|em|ex|in|cm|mm|%)|(?:x{1,3}-)?(?:small|large)|medium|smaller|larger)";
    const parts = new RegExp("^((?:(?:normal|italic|oblique|small-caps|bold|bolder|lighter|[1-9]00)\\s+)*)(" + size + ")(?:\\s*/\\s*[\\w.%]+)?\\s+(\\S[^]*)$", "i").exec(text);
    if (!parts) return refuse("font: " + text.slice(0, 40)), "";
    const pick = (words) => parts[1].match(words)?.[0] ?? "normal";
    return [
      ["font-style", pick(/italic|oblique/i)], ["font-variant", pick(/small-caps/i)],
      ["font-weight", pick(/bolder|bold|lighter|\d+/i)], ["font-size", parts[2]], ["font-family", parts[3]],
    ].map(([name, v]) => name + ":" + value(name, v) + (important && " !important")).join(";");
  }

  // root: whether these declarations are for the picture as a whole.
  function declarations(items, root) {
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
      if (name === "transform-box") {
        if (handwritten && !/^view-box/i.test(given)) box = given;
        continue;
      }
      // The font has these digits and no others.
      if (/^font-variant(?:-numeric)?$/.test(name) && /^(?:(?:tabular|lining)-nums\s*)+$/i.test(given)) continue;
      if (!presentation.has(name) && /^(?:none|normal|auto|0|0 0)$/i.test(given)) continue;
      if (name === "font") kept.push(font(given));
      else if (presentation.has(name)) kept.push(name + ":" + value(name, given));
      else if (!handwritten || idle.test(name)) continue;
      else if (root && /^background(?:-color)?$/.test(name)) {
        const fill = value(name, given).replace(/\s*!important$/, "");
        if (/\s|\(|currentColor/.test(fill) || (background && background !== fill)) refuse("CSS " + name);
        else if (!/^(?:none|transparent)$/i.test(fill)) background = fill;
      } else if (!outer.test(name) || (root ? /^[bp]/ : /^[wh]/).test(name)) refuse("CSS " + name);
    }
    return kept.filter(Boolean).join(";");
  }

  // The picture starts with its root.
  const top = read(/^<(?:"[^"]*"|'[^']*'|[^>"'])*/.exec(svg)[0]);
  // Whether a selector is for the picture as a whole.
  const whole = (selector) =>
    selector === ":root" ||
    (/^(?:svg)?(?:[.#][\w-]+)*$/.test(selector) &&
      (selector.match(/[.#][\w-]+/g) ?? []).every((part) =>
        (part[0] === "#" ? [top.id] : (top.class ?? "").split(/\s+/)).includes(part.slice(1))));

  function rules(items) {
    let css = "";
    for (const { start, items: inner, text } of items) {
      if (text !== undefined) continue;
      if (start[0] === "@") {
        const [, name, query] = /^@([\w-]*)\s*([^]*)$/.exec(start);
        if (/^(?:font-face|property|page|(?:-\w+-)?keyframes)/i.test(name)) continue;
        if (/^media$/i.test(name) && /^(?:screen|all|\(\s*prefers-color-scheme\s*:\s*light\s*\))$/i.test(query)) css += rules(inner);
        else if (!/^media$/i.test(name) || !/^(?:print|\(\s*prefers-(?:color-scheme\s*:\s*dark|reduced-motion(?:\s*:\s*reduce)?|contrast\s*:\s*more)\s*\))$/i.test(query))
          refuse("@" + name);
        continue;
      }
      // Commas inside :is() and [] don't end a selector.
      for (const selector of start.match(/(?:\([^)]*\)|\[[^\]]*\]|[^,])+/g) ?? []) {
        const one = selector.trim();
        // Nothing is ever hovered, focused or selected in a picture, and shapes have no ::before.
        if (/::|:(?:before|after|hover|active|focus(?:-\w+)?|visited|target|checked)\b/.test(one)) continue;
        if (handwritten && inner.some((item) => moves.test(property(item)))) {
          const plain = one.replace(/\[[^\]]*\]/g, "[");
          const weight = [/#/g, /[.[:]/g, /(?:^|[\s>+])[\w]/g].reduce((sum, part) => sum * 1000 + (plain.match(part)?.length ?? 0), 0);
          watched.push({ weight, path: steps(one), items: inner.filter((item) => moves.test(property(item))) });
        }
        const kept = declarations(inner, whole(one));
        if (!kept) continue;
        if (handwritten) {
          const odd = one.replace(/\[[\w-]+(?:[~|]?=(?:"[^"]*"|'[^']*'|[\w-]+))?\]/g, "").match(/~|\[|:(?!first-child\b)[\w-]+|&/);
          if (odd) refuse("the selector " + one.slice(0, 40));
          if (/!important/.test(kept)) refuse("!important");
        }
        css += one + "{" + kept + "}";
      }
    }
    return css;
  }

  // Every style sheet comes first, because one can follow the shapes it is for.
  const styled = svg.replace(/<!--[^]*?-->|<style\b([^>]*)(?<!\/)>([^]*?)<\/style\s*>|<!\[CDATA\[[^]*?\]\]>/g, (tag, type, css) => {
    if (css === undefined) return tag.startsWith("<!--") ? "" : tag;
    // The renderer reads only the type. A browser also leaves out CSS for another medium.
    if (/\stype\s*=\s*["'](?!text\/css["']|["'])/i.test(type)) return "";
    const medium = /\smedia\s*=\s*["']([^"']*)/i.exec(type)?.[1].trim();
    if (medium && !/^(?:all|screen)$/i.test(medium)) return refuse("media=" + medium.slice(0, 40)), "";
    const items = sheet(css);
    if (handwritten)
      for (const { start = "", items: inner = [] } of items) {
        const name = /^@(?:-\w+-)?keyframes\s+["']?([\w-]+)/i.exec(start)?.[1];
        if (!name) continue;
        // A browser reads past !important here.
        const parts = inner.map(({ start: at = "", items: set = [] }) => ({ at, set: set.filter(({ text = "" }) => !/!\s*important$/i.test(text)) }));
        frames.set(name, {
          last: parts.filter(({ at }) => /(?:^|,)\s*(?:to|100%)\s*(?:,|$)/i.test(at)).flatMap(({ set }) => set),
          changes: parts.flatMap(({ set }) => set).map(property),
        });
      }
    return "<style>" + encode(rules(items)) + "</style>";
  });
  watched.sort((a, b) => a.weight - b.weight);
  const moving = frames.size || /<(?:animate|set)\b/.test(styled) || (handwritten && /animation/i.test(svg));

  // Shapes are read in order, so what holds a shape is known before it.
  const [named, smil] = [new Map(), []];
  let parent;
  const result = styled.replace(
    /<style\b[^>]*(?<!\/)>[^]*?<\/style\s*>|<!\[CDATA\[[^]*?\]\]>|<(\/?)([\w:.-]+)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g,
    (tag, close, name, attributes) => {
      if (close) return (parent = parent?.parent), tag;
      if (!name) {
        if (parent && tag.startsWith("<style")) parent.last = { name: "style", attributes: {}, parent, previous: parent.last };
        return tag;
      }
      if (/^(?:\w+:)?foreignObject$/.test(name)) refuse("foreignObject");
      const first = !parent;
      const element = { name: name.replace(/^.*:/, ""), attributes: read(attributes), parent, previous: parent?.last };
      if (parent) parent.last = element;
      const { id, attributeName, fill, style } = element.attributes;
      if (id !== undefined && !named.has(id)) named.set(id, element);
      if (/^(?:animate|set)$/.test(name) && (fill === "freeze" || maybe.test(attributeName))) smil.push(element);
      const last = moving ? settle(element, parse(style ?? "").filter(({ text }) => text)) : [];
      const end = last.length ? declarations(last, false) : "";
      const inside = attributes.replace(/([\w:.-]+)(\s*=\s*)("[^"]*"|'[^']*')/g, (whole, key, equals, quoted) => {
        const given = decode(quoted.slice(1, -1));
        let next = given;
        if (key === "style") next = [declarations(parse(given), first), end].filter(Boolean).join(";");
        else if (/^(?:xlink:)?href$/.test(key)) {
          if (/^\s*data:image\/(?:webp|avif|bmp|x-icon)/i.test(given)) refuse(given.trim().slice(5, 20).split(/[;,]/)[0] + " images");
        } else if (key === "transform-origin") refuse(key);
        else if (key === "transform") turned ||= turns.test(given);
        else if (presentation.has(key) || lengths.has(key)) next = value(key, given);
        return next === given ? whole : key + equals + '"' + encode(next) + '"';
      });
      if (!attributes.endsWith("/")) parent = element;
      return "<" + name + (end && style === undefined ? ' style="' + encode(end) + '"' : "") + inside + ">";
    },
  );
  for (const { attributes, parent: holder } of smil) {
    const link = attributes.href ?? attributes["xlink:href"];
    const element = link ? named.get(link.trim().slice(1)) : holder;
    if (element) doubt(element, attributes.attributeName);
  }
  if (box && turned) refuse("transform-box: " + box);
  return { svg: result, background, missing: [...missing].slice(0, 5).join(", ") };
}

const largest = 3_000_000;
function picture({ Resvg }, { svg: given, width, handwritten }) {
  // resvg takes a label's symbols from another font only if both make as many glyphs of it. A letter
  // with its accent apart, or a note that an emoji is one, would change that. Either can be written as
  // a code, except in CDATA. The codes of XML's own characters stay.
  const source = given
    .replace(/<!\[CDATA\[[^]*?(?:\]\]>|$)|&#(?:x([\da-f]{2,6})|(\d{3,7}));/gi, (part, x, d) => {
      const code = x ? parseInt(x, 16) : +d;
      return code > 127 && code <= 0x10ffff ? String.fromCodePoint(code) : part;
    })
    .replaceAll("\ufe0f", "").normalize();
  const font = {
    fontBuffers: buffers, defaultFontFamily: "Arimo", defaultFontSize: 16, sansSerifFamily: "Arimo", serifFamily: "Arimo",
    monospaceFamily: "Arimo", cursiveFamily: "Arimo", fantasyFamily: "Arimo",
  };
  // Only valid XML gets past this, which is what the checks read.
  new Resvg(source, { font }).free();
  const missing = unknown(source);
  if (missing.length) return { missing: missing.slice(0, 5).join(" ") };
  const { svg, background, missing: unsupported } = supported(source, handwritten);
  if (unsupported) return { unsupported };
  for (;;) {
    const drawing = new Resvg(svg, { font, background, fitTo: { mode: "width", value: width } });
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
