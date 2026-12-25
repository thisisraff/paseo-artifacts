import { Worker } from "node:worker_threads";
import { decodeHTMLStrict } from "entities";
import type { RpcOutput } from "@getpaseo/plugin";
import { documentId, pictureBlocks, svgImage, type drawPicture as rpc, type Picture } from "../shared/pictures";
import { DocumentError, sourceRevision } from "./files";
// Paseo compiles the server to one file, where even import() is parsed at every start. As bytes,
// these cost a start little until the first picture.
import mermaid from "mermaid/dist/mermaid.min.js" with { type: "bytes" };
import engine from "@resvg/resvg-wasm" with { type: "bytes" };
import wasm from "@resvg/resvg-wasm/index_bg.wasm" with { type: "bytes" };
import regular from "@expo-google-fonts/arimo/400Regular/Arimo_400Regular.ttf" with { type: "bytes" };
import italic from "@expo-google-fonts/arimo/400Regular_Italic/Arimo_400Regular_Italic.ttf" with { type: "bytes" };
import bold from "@expo-google-fonts/arimo/700Bold/Arimo_700Bold.ttf" with { type: "bytes" };
import boldItalic from "@expo-google-fonts/arimo/700Bold_Italic/Arimo_700Bold_Italic.ttf" with { type: "bytes" };
import symbols from "@expo-google-fonts/noto-sans-symbols-2/400Regular/NotoSansSymbols2_400Regular.ttf" with { type: "bytes" };
import emoji from "@expo-google-fonts/noto-emoji/400Regular/NotoEmoji_400Regular.ttf" with { type: "bytes" };
import code from "./picture-worker.cjs" with { type: "bytes" };

// A few lines can ask for hours of drawing, so every picture is drawn in a worker that is ended
// when it takes too long.
const pictureTime = 3000;
// Shared by every picture in a document, so one full of slow pictures can't take minutes.
const documentTime = 15_000;
// A few hundred nested layers can ask for 4 GB well within that time.
const pictureMemory = 1_000_000_000;

type Size = { width?: string; height?: string };
type Reply = { svg?: string; png?: Uint8Array; css?: Size; missing?: string; unsupported?: string; error?: string; broken?: boolean };
let worker: Worker | undefined;
let idle: ReturnType<typeof setTimeout>;

function end() {
  clearTimeout(idle);
  void worker?.terminate();
  worker = undefined;
}

// What the worker says next, or undefined if it stops, says nothing in time or takes too much memory.
function reply(from: Worker, ms: number) {
  return new Promise<Reply | undefined>((resolve) => {
    const most = process.memoryUsage.rss() + pictureMemory;
    function done(value?: Reply) {
      clearTimeout(timer);
      clearInterval(watch);
      from.off("message", done).off("error", failed).off("exit", failed);
      resolve(value);
    }
    const failed = () => done();
    // If this thread was the busy one, an answer may be waiting behind the timer.
    const timer = setTimeout(() => setImmediate(failed), ms);
    const watch = setInterval(() => process.memoryUsage.rss() > most && done(), 50);
    from.on("message", done).on("error", failed).on("exit", failed);
  });
}

async function ready() {
  clearTimeout(idle);
  if (worker) return worker;
  const next = new Worker(new TextDecoder().decode(code), {
    eval: true, env: {}, execArgv: [],
    workerData: { engine, wasm, fonts: [regular, italic, bold, boldItalic, symbols, emoji], mermaid },
  });
  // Starting isn't the picture's fault, so it has its own time.
  if (!(await reply(next, 20_000))) {
    void next.terminate();
    throw Error("The drawing worker didn't start.");
  }
  // Failures after this are seen by reply(). An idle worker must not bring the plugin down.
  next.on("error", () => next === worker && end());
  next.unref();
  return (worker = next);
}

export type Drawn = RpcOutput<typeof rpc>;
// Preview shows an SVG that isn't drawn as code. Paseo may still draw a diagram there.
const refused = (kind: Picture["kind"], why: string) => ({
  reason: (kind === "svg" ? "Picture not drawn. " : "Word will show this as code. ") + why,
});
const slow = "It takes too long to draw. Simplify it.";

async function draw({ kind, source }: Picture, ms: number): Promise<Drawn> {
  const start = performance.now();
  async function ask(job: { source: string } | { svg: string; width: number; handwritten: boolean; root: string; size?: string; unread?: string; css?: Size }) {
    const answer = reply(worker!, ms - (performance.now() - start));
    worker!.postMessage(job);
    const result = await answer;
    if (!result || result.broken) end();
    return result;
  }
  let svg = source;
  if (kind === "mermaid") {
    if (source.length > 50_000) return refused(kind, "It is too large. Split it into smaller ones.");
    const result = await ask({ source });
    if (!result) return refused(kind, slow);
    if (!result.svg)
      return refused(kind, "Artifacts can’t draw it: " + (result.error?.trim().split("\n")[0].slice(0, 240) || "check its syntax."));
    svg = result.svg;
  }
  let image = svgImage(svg);
  const invalid = refused(kind, "Check that the SVG is complete and valid.");
  if (!image) return invalid;
  // A Gantt chart's 11 px labels stay about 9. Other diagrams have larger ones. A picture's can be any
  // size, so it is always shown whole.
  const least = kind === "svg" ? 0 : /^<svg[^>]*\saria-roledescription="gantt"/.test(image.svg) ? 0.8 : 0.6;
  const render = ({ svg, width, height, size, unread, root }: NonNullable<typeof image>, css?: Size) => {
    // Twice the size it has in Preview, and 4 million pixels.
    const shown = Math.max(760, width * least);
    const scale = Math.min(2, (2 * shown) / width, 8000 / width, 8000 / height, Math.sqrt(4e6 / (width * height)));
    return ask({ svg, width: Math.max(1, Math.round(width * scale)), handwritten: kind === "svg", root, size, unread, css });
  };
  let result = await render(image);
  // Only the worker reads CSS. A size it finds there needs the picture laid out again.
  if (result?.css) result = await render((image = svgImage(svg, result.css)!), result.css);
  if (!result) return refused(kind, slow);
  if (result.missing) return refused(kind, "Artifacts has no font for: " + result.missing);
  if (result.unsupported) return refused(kind, "Artifacts can’t draw what it uses: " + result.unsupported);
  // A crash says nothing about time.
  if (result.broken) return refused(kind, "The renderer stopped on it. Simplify it.");
  // The renderer refuses the largest ones itself, before drawing.
  if (!result.png) return result.error?.includes("limit") ? refused(kind, slow) : invalid;
  const title = decodeHTMLStrict(image.title) || (kind === "svg" ? "Picture" : "Diagram");
  const { width, height } = image;
  return { png: Buffer.from(result.png).toString("base64"), width, height, minWidth: Math.round(width * least), title };
}

// By the document's text. Preview and Export share one, so Word gets what Preview shows.
type Drawing = { left: number; asked: Map<string, Promise<Drawn>> };
const drawings = new Map<string, Drawing>();
// Recent pictures, so an edit elsewhere in a document doesn't draw them again.
const recent = new Map<string, Drawn & { png: string }>();
let held = 0;
function remember(key: string, picture: Drawn & { png: string }) {
  recent.set(key, picture);
  held += picture.png.length;
  for (const [old, { png }] of recent) {
    if (held <= 60_000_000) break;
    recent.delete(old);
    held -= png.length;
  }
}

// One at a time, and the document asked for last goes first, so leaving a slow one is enough.
const waiting: { drawing: Drawing; run: () => Promise<void> }[] = [];
let busy = false;
function next() {
  if (busy || !waiting.length) return;
  const newest = [...drawings.values()].reverse().find((d) => waiting.some((job) => job.drawing === d));
  const [job] = waiting.splice(Math.max(0, waiting.findIndex((job) => job.drawing === newest)), 1);
  busy = true;
  void job.run().finally(() => {
    busy = false;
    next();
    if (busy) return;
    idle = setTimeout(end, 10_000);
    (idle as unknown as NodeJS.Timeout).unref();
  });
}

export function drawPicture(document: string, picture: Picture): Promise<Drawn> {
  const drawing = drawings.get(document) ?? { left: documentTime, asked: new Map() };
  drawings.delete(document);
  drawings.set(document, drawing);
  if (drawings.size > 20) drawings.delete(drawings.keys().next().value!);
  const key = sourceRevision(picture.kind + picture.source);
  const known = drawing.asked.get(key) ?? recent.get(key);
  if (known) return Promise.resolve(known);
  const result = new Promise<Drawn>((resolve, reject) => {
    async function run() {
      try {
        const allowed = Math.min(pictureTime, drawing.left);
        if (allowed > 0) await ready();
        const start = performance.now();
        const drawn = allowed > 0 && (await draw(picture, allowed));
        drawing.left -= performance.now() - start;
        // The document ran out of time, which says nothing about this picture.
        if (!drawn || ("reason" in drawn && drawing.left <= 0 && allowed < pictureTime)) {
          drawing.asked.delete(key);
          return resolve({
            ...refused(picture.kind, "The pictures before it took too long. Simplify them, or try again."),
            again: true,
          });
        }
        if ("png" in drawn) {
          // Kept by its bytes above, not for as long as the document is known.
          remember(key, drawn);
          drawing.asked.delete(key);
        }
        resolve(drawn);
      } catch (error) {
        drawing.asked.delete(key);
        reject(error);
      } finally {
        // Trying again, or exporting it, gets the whole time for what is left.
        if (!waiting.some((job) => job.drawing === drawing)) drawing.left = documentTime;
      }
    }
    waiting.push({ drawing, run });
  });
  drawing.asked.set(key, result);
  next();
  return result;
}

// Every picture Preview shows, for Word, by the text of its block. Paseo gives up on an export after
// 30 seconds, and other documents may be drawn first.
export async function drawnPictures(markdown: string, time = 22_000) {
  const document = documentId(markdown);
  const blocks = pictureBlocks(markdown);
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(reject, time, new DocumentError("Export took too long. Try again, or simplify the pictures."));
  });
  const results = await Promise.race([Promise.all(blocks.map((block) => drawPicture(document, block))), late])
    .finally(() => clearTimeout(timer));
  return new Map(blocks.flatMap(({ source }, i) => {
    const drawn = results[i];
    return "png" in drawn ? [[source, { ...drawn, type: "png" as const, data: Buffer.from(drawn.png, "base64") }]] : [];
  }));
}
