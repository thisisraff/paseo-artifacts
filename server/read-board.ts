import { runs } from "../shared/design";
import { join } from "node:path";
import { parse } from "parse5";
import { designFile } from "./storage-format";
import { validateBoard } from "./board";
import { folder, read, sourceRevision } from "./files";
import { readerPoster } from "./posters";

// A still has no meta tags, so read the page's own. Only one in its head counts.
function usesDeviceWidth(source: string) {
  if (!/device-width/i.test(source)) return false;
  const html = parse(source).childNodes.find((node) => node.nodeName === "html");
  const head = html && "childNodes" in html && html.childNodes.find((node) => node.nodeName === "head");
  if (!head || !("childNodes" in head)) return false;
  return head.childNodes.some((node) => {
    if (!("tagName" in node) || node.tagName !== "meta") return false;
    const attr = (name: string) => node.attrs.find((a) => a.name === name)?.value ?? "";
    return (
      attr("name").toLowerCase() === "viewport" &&
      /(?:^|[,;\s])width\s*=\s*device-width(?:$|[,;\s])/i.test(attr("content"))
    );
  });
}

export function readerLayout(
  source: string,
  board: { width: number; height: number; mode?: Parameters<typeof runs>[0] },
  deck: boolean,
  still: { width: number; height: number },
) {
  if (deck) return { width: board.width, height: board.height };
  const { width, height } = still;
  // An App has no viewport tag, and its charts keep the width they were drawn at.
  if (board.mode === "component") return { width, height, page: { deviceWidth: false } };
  if (usesDeviceWidth(source)) return { width, height, page: { deviceWidth: true } };
  // A desktop pane may have been narrower than the fixed page it captured.
  return { width: Math.max(width, board.width), height, page: runs(board.mode) ? { deviceWidth: false } : undefined };
}

// Only the selected static source or a revalidated still may cross
// to the phone. A broken board must leave its siblings reachable.
export async function readBoard(root: string, key: string, index: number) {
  const dir = await folder(root, key);
  const design = designFile.read(await read(join(dir, "design.json")));
  const board = design.boards[index];
  if (!board) throw Error("Choose an available board.");
  const interactive = runs(board.mode);
  let capture = null;
  let staleSavedAt: number | undefined;
  let page;
  try {
    const html = await read(join(dir, board.file));
    // An App with an empty file is broken, not missing.
    if (html || board.mode === "component") {
      if (interactive) ({ capture, staleSavedAt } = await readerPoster(root, key, board.id, sourceRevision(html)));
      else {
        validateBoard(html);
        capture = { html, width: board.width, height: board.height };
      }
      if (capture) {
        const { page: layout, ...size } = readerLayout(html, board, design.kind === "deck", capture);
        capture = { ...capture, ...size };
        page = layout;
      }
    }
  } catch {
    // Keep navigation available even if the source is missing or invalid.
  }
  return {
    labels: design.boards.map((b) => b.title ?? b.id),
    interactive,
    deck: design.kind === "deck",
    board: interactive ? board.id : undefined,
    staleSavedAt,
    page,
    capture,
    controls: design.controls,
  };
}
