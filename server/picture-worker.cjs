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

const known = new Set(fonts.flatMap((font) => [...characters(font)]));
function unknown(svg) {
  const shown = svg
    .replace(/<!--[^]*?-->|<(title|desc|style|metadata|script)\b[^>]*(?:\/>|>[^]*?<\/\1\s*>)|<[^>]*>/g, " ")
    .replace(/&#(?:x([\da-f]+)|(\d+));/gi, (_, hex, dec) => String.fromCodePoint(hex ? parseInt(hex, 16) : +dec));
  // Spaces, joiners and combining marks draw nothing of their own.
  return [...new Set(shown.match(/[^\p{C}\p{Z}\p{M}]/gu))].filter((c) => !known.has(c.codePointAt(0)));
}

const largest = 3_000_000;
function picture({ Resvg }, { svg, width }) {
  const font = {
    fontBuffers: fonts, defaultFontFamily: "Arimo", sansSerifFamily: "Arimo", serifFamily: "Arimo",
    monospaceFamily: "Arimo", cursiveFamily: "Arimo", fantasyFamily: "Arimo",
  };
  for (;;) {
    const drawing = new Resvg(svg, { font, fitTo: { mode: "width", value: width } });
    const missing = unknown(svg);
    if (missing.length) return { missing: missing.slice(0, 5).join(" ") };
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
