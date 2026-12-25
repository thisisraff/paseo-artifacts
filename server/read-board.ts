import { runs } from "../shared/design";
import { join } from "node:path";
import { designFile } from "./storage-format";
import { validateBoard } from "./board";
import { folder, read, sourceRevision } from "./files";
import { loadPoster } from "./posters";

// Only the selected static source or an exact, revalidated still may cross
// to the phone. A broken board must leave its siblings reachable.
export async function readBoard(root: string, key: string, index: number) {
  const dir = await folder(root, key);
  const design = designFile.read(await read(join(dir, "design.json")));
  const board = design.boards[index];
  if (!board) throw Error("Choose an available board.");
  const interactive = runs(board.mode);
  let capture = null;
  try {
    const html = await read(join(dir, board.file));
    // An App with an empty file is broken, not missing.
    if (html || board.mode === "component") {
      if (interactive) capture = await loadPoster(root, key, board.id, sourceRevision(html));
      else {
        validateBoard(html);
        capture = { html, width: board.width, height: board.height };
      }
    }
  } catch {
    // Keep navigation available even if the source is missing or invalid.
  }
  return {
    labels: design.boards.map((b) => b.title ?? b.id),
    interactive,
    capture,
    controls: design.controls,
  };
}
