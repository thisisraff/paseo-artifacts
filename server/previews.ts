import { createHash, randomUUID } from "node:crypto";
import { readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { usesData } from "../shared/board-data";
import { variables } from "../shared/controls";
import type { Controls } from "../shared/design";
import { guard } from "../shared/guard";
import { appPage } from "../shared/app-runtime";
import { checkApp } from "./app";
import { appRuntime } from "./app-runtime";
import { draw, NoBrowser, type Sheet } from "./browser";
import { artifactRoot, artifactsFolder } from "./files";
import { embedImages } from "./images";
import type { preview } from "./store";

// Pictures of saved screens for the agent to look at. An agent can only see a file in its workspace,
// so they go in one folder that Git ignores and nothing else in Artifacts reads.
const folder = ".previews";
const kept = 12; // for each artifact, or every one of the checked revision
export const mostScreens = 6; // in one call

// The viewer answers `boardData` from the design's saved data. A check starts empty and keeps nothing,
// so it never changes that data or puts it in a picture.
const emptyData = `<script>(() => {
  const {JSON,Map}=globalThis, saved=new Map();
  globalThis.boardData=Object.freeze({
    get:async key=>saved.has(key)?JSON.parse(saved.get(key)):null,
    set:async(key,value)=>{saved.set(key,JSON.stringify(value));return null;},
    delete:async key=>{saved.delete(key);return null;},
    list:async()=>[...saved.keys()]
  });
  document.currentScript.remove();
})()</script>`;

// The App runtime reports a crash to the studio in a message. Here the page is its own studio, so
// throw it again for the browser to see.
const crashes = `<script>addEventListener("message", ({ data }) => {
  if (data?.type === "app-error" && data.kind === "crash") setTimeout(() => { throw Error("The App crashed: " + data.message); });
}); document.currentScript.remove();</script>`;
// The Artifacts panel beside a chat, where the user usually sees an App first.
const panel = 480;

type Board = Awaited<ReturnType<typeof preview>>["boards"][number];
export type Checked = {
  screen: string;
  status: "preview-checked" | "failed";
  image?: string;
  shows?: string;
  problem?: string;
  findings?: string[];
};

function values(html: string, controls: Controls | null) {
  if (!controls) return {};
  const names = variables(html);
  return Object.fromEntries([
    ...["--accent", names.accent?.name].flatMap((name) => (name ? [[name, controls.accent]] : [])),
    ...["--spacing", names.spacing?.name].flatMap((name) => (name ? [[name, controls.spacing + "px"]] : [])),
  ]) as Record<string, string>;
}

// Short, because an agent copies the name by hand and gets a long one wrong.
const short = (...of: string[]) => createHash("sha256").update(JSON.stringify(of)).digest("hex").slice(0, 6);
const picture = (key: string, revision: string, screen: string) => `${short(key)}-${short(key, revision, screen)}.png`;
const pictures = async (dir: string, key: string) =>
  (await readdir(dir)).filter((name) => name.startsWith(short(key) + "-") && name.endsWith(".png"));
export async function forgetPreviews(root: string, key: string) {
  const dir = await artifactRoot(root, folder).catch(() => undefined);
  if (dir) for (const name of await pictures(dir, key)) await unlink(join(dir, name));
}
async function keep(root: string, key: string, { revision, boards }: { revision: string; boards: Board[] }, drawn: { screen: string; png: Buffer }[]) {
  const dir = await artifactRoot(root, folder, true);
  await writeFile(join(dir, ".gitignore"), "*\n", { flag: "wx" }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  const names = new Map<string, string>();
  for (const { screen, png } of drawn) {
    const name = picture(key, revision, screen);
    const temp = join(dir, ".tmp-" + randomUUID());
    try {
      await writeFile(temp, png, { flag: "wx" });
      await rename(temp, join(dir, name));
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
    names.set(screen, join(root, artifactsFolder, folder, name));
  }
  // A long deck is checked in several calls, so the pictures from the earlier ones have to stay.
  const checking = new Set(boards.flatMap(({ id }) => [id, id + " panel"].map((name) => picture(key, revision, name))));
  const own = await pictures(dir, key);
  const dated = await Promise.all(own.map(async (name) => ({ name, at: (await stat(join(dir, name))).mtimeMs })));
  for (const { name } of dated.sort((a, b) => b.at - a.at).slice(kept))
    if (!checking.has(name)) await unlink(join(dir, name)).catch(() => {});
  return names;
}

type View = Sheet & { board: Board; name: string; data: boolean };
async function views(board: Board, controls: Controls | null): Promise<View[]> {
  const { id, html, mode, width, height } = board;
  if (mode === "component") {
    const source = ("source" in board && board.source) || "";
    const { code = "" } = await checkApp(source);
    const page = "<!doctype html>" + guard + emptyData + crashes + appPage(appRuntime().text, await embedImages(code));
    const sheet = { board, html: page, height, scripts: true, app: true, data: usesData(source) || source.includes("useBoardData") };
    return [...new Set([width, Math.min(width, panel)])].map((width, index) => ({ ...sheet, width, name: id + (index ? " panel" : "") }));
  }
  const live = mode === "interactive";
  const page = await embedImages(html!);
  // The viewer's frame puts a doctype first too. Without it the guard, or a page that has none, means quirks mode.
  return [{
    board, name: id, html: "<!doctype html>" + (live ? guard + emptyData : "") + page, width, height, scripts: live,
    variables: live ? {} : values(html!, controls), data: live && usesData(html!),
  }];
}

// `current` says whether the drawn revision is still the saved one, after drawing took its time.
export async function drawScreens(
  root: string,
  key: string,
  design: { revision: string; controls: Controls | null; boards: Board[] },
  boards: Board[],
  current: () => Promise<boolean>,
  signal?: AbortSignal,
): Promise<{ checked: Checked[] } | { unavailable: string } | { stale: true }> {
  const { revision, controls } = design;
  const sheets = (await Promise.all(boards.map((board) => views(board, controls)))).flat();
  let drawn;
  try {
    drawn = await draw(sheets, signal);
  } catch (error) {
    if (!(error instanceof NoBrowser)) console.error("Artifacts preview failed", error);
    return { unavailable: error instanceof NoBrowser ? error.message : "the browser didn’t work" };
  }
  if (!(await current())) return { stale: true };
  const files = await keep(root, key, design, drawn.flatMap((result, index) =>
    "png" in result ? [{ screen: sheets[index].name, png: result.png }] : []));
  return {
    checked: drawn.map((result, index) => {
      const { board: { id }, name, width, height, app, data } = sheets[index];
      if ("failed" in result) return { screen: id, status: "failed", problem: result.failed };
      return {
        screen: id, status: "preview-checked", image: files.get(name),
        shows: `Screen ${id} at revision ${revision}, ` + (app ? `an App just opened, at a width of ${width}px and full length` : `in a ${width}×${height} viewport`) +
          (data ? ". It was drawn with no saved data: the user’s entries were neither shown nor tested" : ""),
        ...(result.findings.length && { findings: result.findings }),
      };
    }),
  };
}
