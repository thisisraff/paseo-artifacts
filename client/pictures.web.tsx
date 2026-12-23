import type { RpcOutput } from "@getpaseo/plugin";
import { useEffect, useState } from "react";
import { diagramLimit, pictureBlocks, svgImage, type drawDiagrams } from "../shared/pictures";

// A few lines of SVG can ask for hours of drawing, and drawing can't be interrupted. So it happens
// in a sandboxed frame. Chrome and Paseo's desktop app run that in a process of its own, which goes
// away with the frame when a picture takes too long.
// shortcut: Safari and Firefox keep the frame in the page's process, so a hostile picture can still
// hold them up. Draw on the server if they need the same protection.
const pictureTime = 3000;
// Shared by every picture in a document, so one full of slow pictures can't take minutes.
const documentTime = 15_000;
const page = `<meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'unsafe-inline';img-src data:"><script>
onmessage=async({data:{uri,width,height}})=>{
  let png="";
  try{
    const image=new Image();
    image.src=uri;
    await image.decode();
    const canvas=document.createElement("canvas");
    canvas.width=width;
    canvas.height=height;
    canvas.getContext("2d",{willReadFrequently:true}).drawImage(image,0,0,width,height);
    png=canvas.toDataURL("image/png");
  }catch{}
  parent.postMessage(png,"*");
};
parent.postMessage("ready","*");
</script>`;

let frame: HTMLIFrameElement | undefined;
let idle: ReturnType<typeof setTimeout>;
function discard() {
  frame?.remove();
  frame = undefined;
}

// What the frame says next, or undefined if it says nothing in time.
function reply(from: HTMLIFrameElement, ms: number) {
  return new Promise<string | undefined>((resolve) => {
    function done(value?: string) {
      clearTimeout(timer);
      removeEventListener("message", hear);
      resolve(value);
    }
    function hear({ source, data }: MessageEvent) {
      if (source === from.contentWindow && typeof data === "string") done(data);
    }
    // If this page was the busy one, an answer may be waiting behind the timer.
    let timer = setTimeout(() => (timer = setTimeout(done, 50)), ms);
    addEventListener("message", hear);
  });
}

type Image = NonNullable<ReturnType<typeof svgImage>>;
async function rasterise({ uri, width, height }: Image, ms: number) {
  clearTimeout(idle);
  const end = performance.now() + ms;
  if (!frame?.isConnected) {
    frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
    frame.srcdoc = page;
    const ready = reply(frame, ms);
    document.body.append(frame);
    if ((await ready) === undefined) return discard();
  }
  // Twice the size it has in Preview, which is at most 760 px across, and 8 million pixels.
  const scale = Math.min(2, 1520 / width, 8000 / height, Math.sqrt(8e6 / (width * height)));
  const answer = reply(frame, end - performance.now());
  const size = (side: number) => Math.max(1, Math.round(side * scale));
  frame.contentWindow!.postMessage({ uri, width: size(width), height: size(height) }, "*");
  const png = await answer;
  if (png === undefined) return discard();
  idle = setTimeout(discard, 2000);
  return png;
}

type Drawn = { png: string } | { reason: string };
type Drawing = { left: number; results: Map<string, Promise<Drawn>> };
// By the document's text. Preview and Export share one, so Word gets what Preview shows.
const drawings = new Map<string, Drawing>();
export function startDrawing(markdown: string) {
  const drawing: Drawing = { left: documentTime, results: new Map() };
  drawings.delete(markdown);
  drawings.set(markdown, drawing);
  if (drawings.size > 8) drawings.delete(drawings.keys().next().value!);
  return drawing;
}

// Recent pictures, so an edit elsewhere in a document doesn't draw them again.
const recent = new Map<string, string>();
async function draw(drawing: Drawing, image: Image): Promise<Drawn> {
  const slow = { reason: "Picture not drawn. It takes too long to draw. Simplify it." };
  let png = recent.get(image.uri);
  if (png === undefined) {
    if (drawing.left <= 0) return slow;
    const start = performance.now();
    png = (await rasterise(image, Math.min(pictureTime, drawing.left))) ?? undefined;
    drawing.left -= performance.now() - start;
    if (png === undefined) return slow;
  }
  if (!png.startsWith("data:image/png"))
    return { reason: "Picture not drawn. Check that the SVG is complete and valid." };
  recent.delete(image.uri);
  recent.set(image.uri, png);
  if (recent.size > 200) recent.delete(recent.keys().next().value!);
  return { png };
}

// One at a time, so a slow picture is never blamed on the one beside it.
let last: Promise<unknown> = Promise.resolve();
function drawn(drawing: Drawing, image: Image) {
  let result = drawing.results.get(image.uri);
  if (!result) {
    result = last.then(() => draw(drawing, image));
    last = result.catch(() => {});
    drawing.results.set(image.uri, result);
  }
  return result;
}

export function useDrawn(drawing: Drawing, image: Image | null) {
  const [result, show] = useState<Drawn>();
  useEffect(() => {
    let mounted = true;
    if (image) void drawn(drawing, image).then((next) => mounted && show(next));
    return () => {
      mounted = false;
    };
  }, [drawing, image]);
  return result;
}

export function Png({ png, title }: { png: string; title: string }) {
  // The title is still escaped, as in its source.
  const alt = new DOMParser().parseFromString(title, "text/html").body.textContent || "Picture";
  return <img src={png} alt={alt} style={{ display: "block", width: "100%", height: "auto" }} />;
}

// Every Mermaid and SVG block Preview can show, for Word. One that can't be drawn is left out, and
// Export keeps its source with a note.
export async function drawPictures(
  markdown: string,
  ask: (sources: string[]) => Promise<RpcOutput<typeof drawDiagrams>>,
) {
  const blocks = pictureBlocks(markdown).slice(0, diagramLimit);
  const diagrams = blocks.filter((b) => b.kind === "mermaid").map((b) => b.source);
  const answers = diagrams.length ? await ask(diagrams) : [];
  const drawing = drawings.get(markdown) ?? startDrawing(markdown);
  const pictures = [];
  for (const { kind, source } of blocks) {
    const answer = kind === "svg" ? { svg: source } : answers[diagrams.indexOf(source)];
    const image = "svg" in answer ? svgImage(answer.svg) : null;
    const result = image && (await drawn(drawing, image));
    if (result && "png" in result)
      pictures.push({ source, png: result.png.split(",")[1], width: image.width });
  }
  return pictures;
}
