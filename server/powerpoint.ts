import { deckBytes, tooLarge } from "../shared/slide-export";
import { slideLimit } from "../shared/slides";
import PptxGenJS from "pptxgenjs";
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";

// Reserve one distinct picture relationship per slide. Insert the original PNGs
// in the final ZIP pass to avoid multiple full-deck base64 copies in JSZip.
const pixel =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
export async function powerpoint(
  title: string,
  slides: { image: Uint8Array; title?: string; notes?: string }[],
) {
  if (
    !slides.length ||
    slides.length > slideLimit ||
    slides.reduce((n, s) => n + s.image.byteLength, 0) > deckBytes
  )
    throw Error(tooLarge);
  const deck = new PptxGenJS();
  deck.layout = "LAYOUT_WIDE";
  deck.title = title;
  deck.author = "Paseo Artifacts";
  for (const [index, { title, notes }] of slides.entries()) {
    const slide = deck.addSlide();
    // PptxGenJS escapes altText.
    const altText = title || "Slide " + (index + 1);
    slide.addImage({ data: pixel, x: 0, y: 0, w: "100%", h: "100%", altText });
    slide.addNotes(notes ?? "");
  }
  const raw = await deck.write({ outputType: "uint8array" });
  if (!(raw instanceof Uint8Array)) throw Error("Unexpected presentation data.");
  const parts: Record<string, Uint8Array> = unzipSync(raw);
  const core = "docProps/core.xml";
  parts[core] = strToU8(
    strFromU8(parts[core]).replace(
      /(<dcterms:(?:created|modified)\b[^>]*>)[^<]*/g,
      (_, tag: string) => tag + "2000-01-01T00:00:00Z",
    ),
  );
  slides.forEach(({ image }, index) => {
    const key = "ppt/media/image-" + (index + 1) + "-1.png";
    if (!parts[key]) throw Error("Missing slide image relationship.");
    parts[key] = image;
    // PptxGenJS 4.0.1 emits one escaped text run, including literal line breaks.
    // Split that run, preserving blank lines without interpolating raw user text.
    const note = "ppt/notesSlides/notesSlide" + (index + 1) + ".xml";
    parts[note] = strToU8(
      strFromU8(parts[note]).replace(/<a:t>[^<]*<\/a:t>/g, (run) =>
        run.replace(/\r\n?|\n/g, "</a:t></a:r></a:p><a:p><a:r><a:t>"),
      ),
    );
  });
  const files: Zippable = {};
  for (const name of Object.keys(parts).sort()) {
    if (name.endsWith("/")) continue;
    files[name] = name.endsWith(".png") ? [parts[name], { level: 0 }] : parts[name];
  }
  return zipSync(files, { mtime: new Date(2000, 0, 1), level: 6 });
}
