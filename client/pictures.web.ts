import type { RpcOutput } from "@getpaseo/plugin";
import { diagramLimit, drawingCost, drawingLimit, pictureBlocks, svgImage, type drawDiagrams } from "../shared/pictures";
import { rasterImage } from "./slide-export.web";

// Every Mermaid and SVG block Word can show, as a PNG at twice its size on the page. One that
// can't be drawn is left out, and Export keeps its source with a note.
export async function drawPictures(
  markdown: string,
  draw: (sources: string[]) => Promise<RpcOutput<typeof drawDiagrams>>,
) {
  const blocks = pictureBlocks(markdown).slice(0, diagramLimit);
  const diagrams = blocks.filter((b) => b.kind === "mermaid").map((b) => b.source);
  const drawn = diagrams.length ? await draw(diagrams) : [];
  const pictures = [];
  let left = drawingLimit;
  for (const { kind, source } of blocks) {
    const result = kind === "svg" ? { svg: source } : drawn[diagrams.indexOf(source)];
    const image = "svg" in result ? svgImage(result.svg) : null;
    if (!image) continue;
    // Drawing holds up the whole page, so all pictures share one allowance.
    const cost = drawingCost("svg" in result ? result.svg : "");
    if (cost > left) continue;
    left -= cost;
    // Word's page holds about 570 px across and 730 down, so no PNG is over 1140 by 1460.
    const scale = 2 * Math.min(1, 570 / image.width, 730 / image.height);
    try {
      const png = await rasterImage(
        image.uri,
        Math.max(1, Math.round(image.width * scale)),
        Math.max(1, Math.round(image.height * scale)),
        // toBlob would wait for an idle moment, up to a second for each picture.
        (canvas) => canvas.toDataURL("image/png").split(",")[1],
      );
      pictures.push({ source, png, width: image.width });
    } catch {
      // Invalid markup, or a browser that won't read this picture back.
    }
  }
  return pictures;
}
