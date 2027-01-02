// Adapted from paseo-design-canvas 0.5.0, Copyright (c) 2026 961853266hyt. See LICENSE.canvas.
import { serializeOuter } from "parse5";
import { readdir, rmdir, unlink } from "node:fs/promises";
import { filesAt, recover, type ArchiveItem } from "./revisions";
import { variables } from "../shared/controls";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { designFile } from "./storage-format";
import { manifestSchema, runs, type Artboard, type Controls } from "../shared/design";
import { boardWarnings } from "./board-diagnostics";
import { renderScreen } from "./render-screen";
import type { z } from "zod";
import { sizeError, slideLimit, slideSize } from "../shared/slides";
import { appBlocks, checkApp, requireApp } from "./app";
import { BoardValidationError, boardProblems, validateBoard } from "./board";
import { dataRevision, readState } from "./board-data";
import { keepPoster, loadPoster } from "./posters";
import { applyOps, type BoardPatch } from "./board-patch";
import { imageProblems, pixelProblems } from "./images";
import { followHeading, patchPage } from "./html-patch";
import type { FeedbackAction, Pin } from "../shared/feedback";
import { editSchema, type Edit } from "../shared/edit";
import { read, folder, sourceRevision, serialize, ChangedDesign } from "./files";
import { available, commit, discardCreated, previewHistory, version, type Files } from "./revisions";
export { ChangedDesign, read, sourceRevision, designRoot } from "./files";

const placeholder = "<!doctype html><html><body></body></html>";
const designKey = (title: string, suffix: string) =>
  (title
    .toLowerCase()
    .slice(0, 44)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "design") +
  "-" +
  suffix;
export async function initialize(root: string, title: string, project = root, owner?: string, kind?: "deck") {
  const key = designKey(title, randomUUID().slice(0, 8));
  const dir = await folder(root, key, true);
  const artifactId = randomUUID();
  const raw = JSON.stringify(
    {
      artifactId,
      title,
      owner,
      generating: owner ? true : undefined,
      kind,
      boards: [{ id: "first", file: "first.html", ...(kind ? slideSize : { width: 1200, height: 800 }) }],
    },
    null,
    2,
  );
  await commit(
    dir,
    project,
    root,
    artifactId,
    "create",
    {},
    { "first.html": placeholder, "design.json": raw },
  );
  return key;
}

export type NewScreen = {
  id: string;
  title?: string;
  width?: number;
  height?: number;
  mode?: "static" | "interactive" | "component";
  group?: string;
  notes?: string;
  // The source of an App, which is a screen with mode component.
  html: string;
};
const screenSize = { width: 1200, height: 800 };
// A complete design or deck in one save. It appears with all its screens or not at all.
export async function createDesign(
  root: string,
  project: string,
  suffix: string,
  { title, owner, kind, controls, planned, screens }: {
    title: string; owner: string; kind?: "deck"; controls?: Controls; planned?: number; screens: NewScreen[];
  },
) {
  const files: Files = {};
  const boards = screens.map(({ html, ...screen }) => {
    const app = screen.mode === "component";
    const file = screen.id + (app ? ".tsx" : ".html");
    files[file] = html;
    const links = app ? [] : validateBoard(html, undefined, undefined, screen.mode);
    return { ...(kind ? slideSize : screenSize), ...screen, file, links, sourceRevision: sourceRevision(html) };
  });
  const artifactId = randomUUID();
  const design = manifestSchema.parse({
    artifactId, title, owner, kind, controls, boards,
    planned: planned && planned > boards.length ? planned : undefined,
  });
  files["design.json"] = designFile.write(design, 2);
  const key = designKey(title, suffix);
  const dir = await folder(root, key, true);
  try {
    await commit(dir, project, root, artifactId, "agent", {}, files);
  } catch (error) {
    await rmdir(dir).catch(() => {});
    throw error;
  }
  return { key, revision: version(files) };
}

export type DesignChange =
  | ({ op: "screen" } & NewScreen)
  | { op: "element"; screen: string; element: string; outerHTML: string }
  | { op: "replace"; screen: string; find: string; replace: string }
  | { op: "notes"; screen: string; text: string }
  | { op: "move"; screen: string; to: number };
export type ChangeProblem = { code: string; change?: number; screen?: string; line?: number; element?: string; problem: string; fix: string };
export class InvalidChanges extends Error {
  constructor(readonly problems: ChangeProblem[]) {
    super("Invalid changes");
  }
}
export async function appProblems(source: string) {
  const { problem } = await checkApp(source);
  return problem ? [{ code: "app", problem, fix: "Correct the source and send it again." }] : imageProblems(source);
}
// Saved controls win over the CSS of every static page, and nothing else can change them. So when an
// agent gives a controlled variable a new value, the saved one takes it too.
function followStyle(controls: Controls | undefined, before: string | null | undefined, html: string, mode: Artboard["mode"]) {
  if (!controls || !before || runs(mode)) return;
  const was = variables(before);
  const now = variables(html);
  // Another name counts only if it's the variable's own, not just the next best match.
  const changed = (key: keyof Controls) =>
    now[key] && now[key].value !== was[key]?.value && (now[key].name === was[key]?.name || now[key].name === "--" + key);
  if (changed("accent")) controls.accent = now.accent.value!;
  if (changed("spacing")) controls.spacing = now.spacing.value!;
}
// Several changes to any screens in one save, based on the whole design's revision.
// Every problem is collected first, so a refused call changes nothing.
export function reviseDesign(
  root: string,
  key: string,
  project: string,
  expected: string,
  changes: DesignChange[],
  { batch, planned }: { batch: string; planned?: number },
) {
  return serialize(root, key, async () => {
    const { dir, design, files, revision } = await checked(root, key);
    if (revision !== expected) throw new ChangedDesign();
    const { boards } = design;
    if (boards.length === 1 && files[boards[0].file] === placeholder)
      throw new BoardValidationError("This design still waits for the first screen of its brief. The chat with that brief has to make it.");
    const deck = design.kind === "deck";
    const problems: ChangeProblem[] = [];
    const pages = new Map<string, { change: number; html: string }>();
    const failed = new Set<string>();
    const retitled = new Set<string>();
    const existing = new Set(boards.map((item) => item.id));
    let added = false;
    let changed: { change: number; screen: string } | undefined;
    for (const [index, change] of changes.entries()) {
      const id = change.op === "screen" ? change.id : change.screen;
      if (failed.has(id)) continue;
      const fail = (code: string, problem: string, fix: string) => {
        failed.add(id);
        problems.push({ code, change: index + 1, screen: id, problem, fix });
      };
      if (existing.has(id)) changed ??= { change: index + 1, screen: id };
      let board = boards.find((item) => item.id === id);
      const app = change.op === "screen" && change.mode === "component";
      if (app && deck) {
        fail("app-in-slides", "A slide can’t be an App.", "Send the slide as html, or make the App an artifact of its own.");
        continue;
      }
      if (app && board && board.mode !== "component") {
        fail("app-source", "This screen is an HTML page, not an App.", "Send the App with a new screen ID.");
        continue;
      }
      if (board?.mode === "component" && !app && (change.op === "screen" || change.op === "element")) {
        fail("app-source", "This screen is an App, not HTML.", "Change it with op replace, or send its whole source with op screen. For an HTML page use a new screen ID.");
        continue;
      }
      if (change.op === "screen") {
        const { op: _, html, ...details } = change;
        if (details.title) retitled.add(id);
        if (board) Object.assign(board, details, { mode: details.mode });
        else {
          const { width, height } = deck ? boards[0] : screenSize;
          const extension = app ? ".tsx" : ".html";
          const name = id + extension;
          const file = name in files || boards.some((item) => item.file === name) ? id + "_" + randomUUID() + extension : name;
          board = { width, height, ...details, file, links: [] };
          boards.push(board);
          added = true;
        }
        const wrong = deck && sizeError(board, boards[0]);
        if (wrong) fail("slide-size", `This slide is ${board.width}×${board.height}.`, wrong);
        else pages.set(id, { change: index + 1, html });
        continue;
      }
      if (!board) {
        fail("unknown-screen", `There’s no screen ${JSON.stringify(id)}.`, "Use one of: " + boards.map((item) => item.id).join(", ") + ".");
      } else if (change.op === "notes") {
        if (change.text) board.notes = change.text;
        else delete board.notes;
      } else if (change.op === "move") {
        if (change.to > boards.length) {
          fail("position", `There’s no position ${change.to}.`, `Use 1 to ${boards.length}.`);
          continue;
        }
        boards.splice(boards.indexOf(board), 1);
        boards.splice(change.to - 1, 0, board);
      } else {
        const before = pages.get(id)?.html ?? files[board.file];
        if (!before) {
          fail("unreadable-screen", "This screen’s file is missing.", "Tell the user. Don’t repair the file directly.");
          continue;
        }
        try {
          const op = change.op === "element"
            ? { element: change.element, outerHTML: change.outerHTML }
            : { find: change.find, replace: change.replace };
          pages.set(id, { change: index + 1, html: applyOps(before, [op]) });
        } catch (error) {
          if (!(error instanceof BoardValidationError)) throw error;
          const target = change.op === "element" ? `data-art-id ${JSON.stringify(change.element)}` : "this exact text";
          fail("no-match", `Couldn’t change ${target}.`, error.message.replace(/^Operation 1/, "The text"));
        }
      }
    }
    // An added screen starts a new undo history, so the person couldn't take the other change back.
    if (added && changed)
      problems.push({
        code: "two-calls", ...changed, problem: "This call adds a screen and also changes one that was there. The user couldn’t undo that change.",
        fix: "Send it as two calls: first the new screens, then the changes to the others.",
      });
    const most = deck ? slideLimit : 24;
    if (boards.length > most)
      problems.push({ code: "too-many-screens", problem: `This would make ${boards.length} screens.`, fix: `Keep it to ${most}.` });
    const patch: Files = {};
    for (const [id, { change, html }] of pages) {
      const board = boards.find((item) => item.id === id)!;
      if (board.mode === "component" && !failed.has(id)) {
        const found = await appProblems(html);
        problems.push(...found.map((item) => ({ ...item, change, screen: id })));
        if (!found.length) {
          board.sourceRevision = sourceRevision(html);
          patch[board.file] = html;
        }
        continue;
      }
      const found = failed.has(id) ? [] : [...boardProblems(html, board.mode), ...(await imageProblems(html))];
      problems.push(...found.map((problem) => ({ ...problem, change, screen: id })));
      if (failed.has(id) || found.length) continue;
      board.links = validateBoard(html, undefined, undefined, board.mode);
      board.sourceRevision = sourceRevision(html);
      const before = files[board.file];
      if (deck && board.title && before && !retitled.has(id)) board.title = followHeading(board.title, before, html);
      followStyle(design.controls, before, html, board.mode);
      patch[board.file] = html;
    }
    if (Object.keys(patch).length) problems.push(...(await pixelProblems(pagesOf(boards, { ...files, ...patch }))));
    if (problems.length) throw new InvalidChanges(problems);
    const target = planned ?? design.planned;
    if (target && target > boards.length) design.planned = target;
    else delete design.planned;
    const artifactId = (design.artifactId ??= randomUUID());
    const next: Files = { ...files, ...patch, "design.json": designFile.write(manifestSchema.parse(design), 2) };
    // Like a rendered screen, an added one starts a new undo history.
    if (version(next) !== revision)
      await commit(dir, project, root, artifactId, added ? "agent" : "revision", files, next, added ? undefined : batch);
    return version(next);
  });
}

// Undo initialize() when its brief was never delivered. Only an untouched placeholder
// owned by that agent is removed; anything else is left as it is.
export async function discardInitialized(root: string, key: string, project: string, owner: string) {
  const dir = await folder(root, key);
  const names = (await readdir(dir)).sort();
  if (names.join() !== "design.json,first.html") return false;
  const design = designFile.read(await read(join(dir, "design.json")));
  if (design.owner !== owner || !design.generating || !design.artifactId) return false;
  if ((await read(join(dir, "first.html"))) !== placeholder) return false;
  if (!(await discardCreated(project, design.artifactId))) return false;
  await Promise.all(names.map((name) => unlink(join(dir, name))));
  await rmdir(dir);
  return true;
}

const pagesOf = (boards: Artboard[], files: Files) => boards.flatMap(({ file }) => files[file] ?? []);
const unreadable = (file: string) =>
  `${file} can’t be read. It has to be a regular file of at most 2 MB that Paseo may read.`;
export async function checked(root: string, key: string) {
  const dir = await folder(root, key);
  const raw = await read(join(dir, "design.json"));
  const design = designFile.read(raw);
  const files: Files = { "design.json": raw };
  // Files that are there but can't be read. Both these and missing ones are null in `files`.
  const blocked = new Set<string>();
  await Promise.all(
    design.boards.map(async (b) => {
      files[b.file] = await read(join(dir, b.file)).catch((error) => {
        if (error.code !== "ENOENT") blocked.add(b.file);
        return null;
      });
    }),
  );
  return { dir, design, files, blocked, revision: version(files) };
}

type Page = Awaited<ReturnType<typeof checked>>;
async function save(
  root: string,
  project: string,
  state: Page,
  kind: Parameters<typeof commit>[4],
  patch: Files = {},
  batch?: string,
) {
  const { design, dir, files } = state;
  const id = (design.artifactId ??= randomUUID());
  if (design.planned && design.boards.length >= design.planned) delete design.planned;
  const next: Files = { ...files, ...patch, "design.json": designFile.write(manifestSchema.parse(design), 2) };
  await commit(dir, project, root, id, kind, files, next, batch);
  return version(next);
}

export function moveBoard(
  root: string,
  key: string,
  id: string,
  expected: string,
  position: { x: number; y: number },
  project = root,
) {
  return serialize(root, key, async () => {
    const state = await checked(root, key);
    const board = state.design.boards.find((b) => b.id === id);
    if (state.design.kind === "deck") throw new BoardValidationError("Use moveSlide to reorder a deck.");
    if (!board || state.revision !== expected) throw new ChangedDesign();
    Object.assign(board, position);
    await save(root, project, state, "layout");
  });
}

export function unknownBoard(
  id: string,
  key: string,
  title: string,
  boards: readonly { id: string; title?: string }[],
) {
  return new BoardValidationError(
    "Unknown board " +
      JSON.stringify(id) +
      " in attached design " +
      JSON.stringify(title) +
      " (" +
      key +
      "). Available boards: " +
      (boards.map((b) => b.id + (b.title ? " (" + JSON.stringify(b.title) + ")" : "")).join(", ") ||
        "none") +
      ". If the user means a different design, ask them to open it and choose Ask before editing.",
  );
}

export class DesignMismatch extends BoardValidationError {}

// A brief starts with one empty screen. Until that is filled, its title is only the start of the brief.
const empty = ({ boards }: { boards: Artboard[] }, files: Files) =>
  boards.length === 1 && !boards[0].sourceRevision && boards[0].file === "first.html" && files["first.html"] === placeholder;
export async function ownTitle(root: string, key: string) {
  const { design, files } = await checked(root, key);
  return empty(design, files) ? undefined : design.title;
}
export async function designTitle(root: string, key: string) {
  const raw = await read(join(await folder(root, key), "design.json"));
  return designFile.read(raw).title;
}

function requireDesign(requested: string, key: string, title: string) {
  // Match the intent against the same manifest used for the write. Never
  // interpret a model-supplied design name as a path or choose another file.
  if (requested !== key && requested !== title)
    throw new DesignMismatch(
      `Wrong design. Stop here. Open ${JSON.stringify(requested)} and use Ask there. Do not retry this change on the attached design.`,
    );
}

export function publish(
  root: string,
  key: string,
  input: string | BoardPatch,
  title?: string,
  screen?: z.infer<typeof renderScreen>,
  baseRevision?: string,
  project = root,
  controls?: Controls,
  batch?: string,
  interactiveOwner?: string,
  rename = false,
) {
  return serialize(root, key, async () => {
    const state = await checked(root, key);
    const { design, files } = state;
    const first = design.boards[0];
    const initial = empty(design, files);
    if (typeof input === "string" && !screen && design.boards.length > 1)
      throw Error("Specify the screen ID.");
    let details;
    if (typeof input === "string") {
      details = screen ? renderScreen.parse(screen) : first;
    } else {
      requireDesign(input.design, key, design.title);
      details = design.boards.find((b) => b.id === input.id);
      if (!details || initial)
        throw unknownBoard(input.id, key, design.title, initial ? [] : design.boards);
    }
    const previous = initial ? first : design.boards.find((b) => b.id === details.id);
    // sourceRevision only protects HTML. Existing notes require a deckRevision.
    if (screen?.notes !== undefined && (design.kind !== "deck" || (previous && !initial)))
      throw new BoardValidationError(
        "Use screen.notes only for a new deck slide. To edit notes, read and patch with deckRevision.",
      );
    if (design.kind === "deck") {
      const error = sizeError(details, initial ? undefined : first);
      if (error) throw new BoardValidationError(error);
      if (!previous && design.boards.length >= slideLimit)
        throw new BoardValidationError("This deck has reached "+slideLimit+" slides. Edit an existing slide or start another deck.");
    }
    let html: string;
    if (previous && !initial) {
      const app = previous.mode === "component";
      if (app && state.blocked.has(previous.file)) throw new BoardValidationError(unreadable(previous.file));
      // As in `preview`, an App whose file is empty or gone has empty source, which a full render can replace.
      const before = files[previous.file] ?? "";
      const expected = typeof input === "string" ? baseRevision : input.baseRevision;
      if ((!before && !app) || expected !== sourceRevision(before)) throw new ChangedDesign();
      // An App broken by a hand edit has to stay patchable. The result is checked below.
      if (!app) validateBoard(before, undefined, undefined, previous.mode);
      else if (typeof input !== "string" && input.ops.some((op) => "element" in op))
        throw new BoardValidationError("An App has no HTML elements to replace. Patch it with find and replace.");
      html = typeof input === "string" ? input : applyOps(before, input.ops);
    } else {
      if (baseRevision && !previous)
        throw unknownBoard(details.id, key, design.title, design.boards);
      if (baseRevision || typeof input !== "string") throw new ChangedDesign();
      html = input;
    }
    const mode = typeof input === "string" ? screen?.mode : details.mode;
    const app = mode === "component";
    if (app && design.kind === "deck")
      throw new BoardValidationError("Slides can't be Apps. Use a static slide.");
    if (previous && !initial && app !== (previous.mode === "component"))
      throw new BoardValidationError(
        "A screen can't switch between HTML and an App. Render it with a new screen.id.",
      );
    const ids = new Set<string>();
    if (app) await requireApp(html);
    const links = app ? [] : validateBoard(html, ids, undefined, mode);
    const others = design.boards.filter((item) => item !== previous);
    const [picture] = [...(await imageProblems(html)), ...(await pixelProblems([html, ...pagesOf(others, files)]))];
    if (picture) throw new BoardValidationError(picture.problem + " " + picture.fix);
    const extension = app ? ".tsx" : ".html";
    const candidate = details.id + extension;
    const file = previous?.file.endsWith(extension)
      ? previous.file
      : candidate in files
        ? details.id + "_" + randomUUID() + extension
        : candidate;
    // An App can't take over the HTML placeholder's file.
    const unused = previous && file !== previous.file ? previous.file : undefined;
    if (unused) delete files[unused];
    // Save a file that's gone as a new one, which never replaces one that came back meanwhile.
    const gone = files[file] === null;
    if (gone) delete files[file];
    const board = {
      ...previous,
      ...details,
      notes: screen?.notes ?? previous?.notes,
      mode,
      file,
      links,
      sourceRevision: sourceRevision(html),
    };
    // A render names its screen. A patch only changes the page.
    if (design.kind === "deck" && previous?.title && !screen)
      board.title = followHeading(previous.title, files[previous.file]!, html);
    if (previous) design.boards[design.boards.indexOf(previous)] = board;
    else design.boards.push(board);
    if (interactiveOwner && previous?.mode === "interactive") design.owner = interactiveOwner;
    if ((initial || rename) && title) design.title = title;
    if (initial && controls) design.controls = controls;
    else if (previous) followStyle(design.controls, files[previous.file], html, mode);
    const revision = await save(
      root,
      project,
      state,
      // Undo can't bring back a missing file.
      batch && previous && !initial && !gone ? "revision" : "agent",
      { [file]: html },
      batch,
    );
    if (unused) {
      // The App is saved by now. Keep a file somebody edited meanwhile, and never report a failed cleanup as a failed save.
      const path = join(state.dir, unused);
      if ((await read(path).catch(() => null)) === placeholder) await unlink(path).catch(() => {});
    }
    const blocks = app ? await pinnedBlocks(html, board.id, design.pins) : undefined;
    return {
      title: design.title,
      revision,
      sourceRevision: board.sourceRevision,
      warnings: app ? [] : boardWarnings(html, board),
      missing: [
        ...new Set(
          design.pins
            ?.filter(
              (p) =>
                p.board === board.id &&
                !p.descriptor &&
                (!(p.resolution || p.noChange) || p.undone) &&
                (app ? blocks?.[p.element] === null : !ids.has(p.element)),
            )
            .map((p) => p.element),
        ),
      ],
    };
  });
}

export async function edit(
  root: string,
  key: string,
  expected: string,
  input: Edit,
  project = root,
  agent?: { design: string; batch: string },
) {
  return serialize(root, key, async () => {
    const action = editSchema.parse(input);
    const state = await checked(root, key);
    const title = state.design.title;
    if (agent) requireDesign(agent.design, key, title);
    const currentControls = state.design.controls;
    const sameControls =
      action.kind === "controls" &&
      action.base &&
      action.base.accent === currentControls?.accent &&
      action.base.spacing === currentControls?.spacing;
    const boardFile =
      action.kind === "text"
        ? state.design.boards.find((b) => b.id === action.board)?.file
        : undefined;
    const sameBoard =
      action.kind === "text" &&
      boardFile &&
      state.files[boardFile] &&
      action.base === sourceRevision(state.files[boardFile]);
    if (state.revision !== expected && !sameControls && !sameBoard) throw new ChangedDesign();
    if (action.kind === "slide") {
      const { boards, kind } = state.design;
      const index = boards.findIndex((b) => b.id === action.board);
      if (kind !== "deck" || index < 0) throw new BoardValidationError("Choose an existing slide.");
      const { change } = action;
      if (change.op === "notes") {
        if (change.text) boards[index].notes = change.text;
        else delete boards[index].notes;
      } else {
        if (change.to > boards.length)
          throw new BoardValidationError("Choose a slide position from 1 to " + boards.length + ".");
        const [slide] = boards.splice(index, 1);
        boards.splice(change.to - 1, 0, slide);
      }
      return { title, revision: await save(root, project, state, agent ? "revision" : "layout", {}, agent?.batch) };
    }
    const patch: Files = {};
    if (action.kind === "controls") state.design.controls = action.values;
    if ("element" in action) {
      const board = state.design.boards.find((b) => b.id === action.board);
      const html = board && state.files[board.file];
      if (!board || !html || board.mode === "component") throw Error("Check the board file.");
      const updated = patchPage(html, action, board.mode);
      validateBoard(updated, undefined, undefined, board.mode);
      if (board.mode === "interactive") {
        // Only carry a valid still over an exact, source-backed hand edit.
        // A generated target cannot pass patchPage on the original source.
        // Read the data first. If it changes meanwhile, the carried still doesn't count as current.
        const data = dataRevision(await readState(await folder(root, key)).catch(() => null));
        const before = await loadPoster(root, key, board.id);
        if (before) {
          const next = patchPage(before.html, action);
          validateBoard(next);
          const revision = sourceRevision(updated);
          await keepPoster(root, key, board.id, revision, { ...before, html: next }, data, true).catch(
            () => {},
          );
        }
      }
      board.sourceRevision = sourceRevision(updated);
      if (state.design.kind === "deck" && board.title)
        board.title = followHeading(board.title, html, updated);
      patch[board.file] = updated;
    }
    return { title, revision: await save(root, project, state, action.kind, patch) };
  });
}

const pinnedBlocks = (source: string, board: string, pins: Pin[] = []) =>
  appBlocks(source, pins.filter((p) => p.board === board).map((p) => p.element));

export async function preview(root: string, key: string, project = root) {
  const { design, revision, files, blocked } = await checked(root, key);
  const names = new Map<string, Set<string>>();
  const apps = new Map<string, Awaited<ReturnType<typeof appBlocks>>>();
  // A manifest may hold these fields of its own. In this reply source is only an App's code, and unreadable what was found now.
  const boards = await Promise.all(design.boards.map(async ({ source: _source, unreadable: _unreadable, ...board }) => {
    try {
      const html = files[board.file];
      if (board.mode === "component") {
        const source = html ?? "";
        apps.set(board.id, await pinnedBlocks(source, board.id, design.pins));
        if (blocked.has(board.file))
          return { ...board, source, sourceRevision: sourceRevision(source), html: null, error: unreadable(board.file), unreadable: true };
        return {
          ...board,
          source,
          sourceRevision: sourceRevision(source),
          html: null,
          error: source ? ((await checkApp(source)).problem ?? null) : `${board.file} is missing or empty.`,
        };
      }
      if (!html) throw Error();
      if (html === placeholder) return { ...board, html: null, error: null };
      const ids = new Set<string>();
      validateBoard(html, ids, undefined, board.mode);
      names.set(board.id, ids);
      return {
        ...board,
        ...(design.kind || board.mode === "interactive" ? { sourceIds: [...ids] } : {}),
        sourceRevision: sourceRevision(html),
        html,
        error: null,
      };
    } catch {
      return {
        ...board,
        html: null,
        error:
          board.mode === "interactive"
            ? "Check " +
              board.file +
              " for invalid interactive HTML. Use self-contained inline scripts and styles only."
            : files[board.file]?.match(/<script\b/i)
              ? "Scripts and generated text are unsupported. Replace them with static HTML in " +
                board.file +
                "."
              : "Check " + board.file + " for missing or invalid HTML.",
      };
    }
  }));
  return {
    kind: design.kind,
    planned: design.planned && design.planned > design.boards.length ? design.planned : undefined,
    title: design.title,
    owner: design.owner,
    pins: (design.pins ?? []).map((p) => ({
      ...p,
      missing: apps.has(p.board)
        ? apps.get(p.board)?.[p.element] === null
        : p.descriptor ? !names.has(p.board) : !names.get(p.board)?.has(p.element),
    })),
    revision,
    boards,
    generating: design.generating,
    controls: design.controls ?? null,
    ...(await available(project, root, design.artifactId, revision)),
  };
}

// What the studio runs for an App: the saved source or, when that doesn't compile, the last
// version in History that does. `savedAt` marks the older one.
export async function openApp(root: string, key: string, id: string, expected: string, project = root) {
  const { design, files } = await checked(root, key);
  const board = design.boards.find((b) => b.id === id);
  if (board?.mode !== "component") throw new ChangedDesign();
  const source = files[board.file] ?? "";
  if (sourceRevision(source) !== expected) throw new ChangedDesign();
  const { code } = await checkApp(source);
  if (code !== undefined) return { code, revision: expected, savedAt: undefined };
  const history = design.artifactId
    ? await previewHistory(project, design.artifactId, sourceRevision(root))
    : undefined;
  const seen = new Set([source]);
  for (const entry of history?.entries.toReversed() ?? []) {
    const older = (await history!.files(entry.after))[board.file];
    if (!older || seen.has(older)) continue;
    seen.add(older);
    const { code } = await checkApp(older);
    if (code !== undefined)
      return { code, revision: sourceRevision(older), savedAt: Date.parse(entry.at) };
  }
  return { code: null, revision: undefined, savedAt: undefined };
}

type Receipt = {
  kind: "receive" | "unconfirmed";
  id: string;
  pins: { pin: number; generation: number }[];
};
type Resolution = {
  kind: "resolve";
  batch: string;
  id: string;
  resolutions: { pin: number; note: string; noChange?: boolean }[];
};
// Compare the parsed element, including nested markup, in the same serialized
// read as the pin write. null means a valid page without the target. An
// unreadable page (undefined) cannot prove that an element was removed.
async function targetHashes(state: Page, pins: Pin[]) {
  const hashes = new Map<string, Map<string, string>>();
  const apps = new Map<string, Awaited<ReturnType<typeof appBlocks>>>();
  for (const { id, mode, file } of state.design.boards)
    if (mode === "component") apps.set(id, await pinnedBlocks(state.files[file] ?? "", id, pins));
  const scripts = new Map<string, string>();
  return (pin: Pin) => {
    if (apps.has(pin.board)) {
      const blocks = apps.get(pin.board);
      return blocks && (blocks[pin.element]?.hash ?? null);
    }
    let elements = hashes.get(pin.board);
    if (!elements) {
      const board = state.design.boards.find((b) => b.id === pin.board);
      const html = board && state.files[board.file];
      if (!html) return undefined;
      const targets = new Set(pins.filter((p) => p.board === pin.board).map((p) => p.element));
      const found = new Map<string, string>();
      try {
        const code: string[] = [];
        validateBoard(
          html,
          new Set(),
          (id, node) => {
            if (targets.has(id)) found.set(id, sourceRevision(serializeOuter(node)));
          },
          board.mode,
          (node) => code.push(serializeOuter(node)),
        );
        // Generated blocks have no source node. Check the generator without
        // ever running the page on the daemon or when feedback arrives.
        if (board.mode === "interactive")
          scripts.set(board.id, sourceRevision(JSON.stringify(code)));
      } catch {
        return undefined;
      }
      hashes.set(pin.board, found);
      elements = found;
    }
    return pin.descriptor ? scripts.get(pin.board) : (elements.get(pin.element) ?? null);
  };
}
// Code that finding a part can't follow may still change it, so only the same source proves that an App's part is unchanged.
function appRevision({ design, files }: Page, pin: Pin) {
  const board = design.boards.find((b) => b.id === pin.board && b.mode === "component");
  return board && sourceRevision(files[board.file] ?? "");
}

export function updatePins(
  root: string,
  key: string,
  project: string,
  asked: FeedbackAction | Receipt | Resolution | { kind: "end"; id: string; published: boolean },
  expected?: string,
) {
  return serialize(root, key, async () => {
    const state = await checked(root, key);
    const pins = (state.design.pins ??= []);
    // The reply to this pin was lost, so it came again.
    const again = asked.kind === "pin" && asked.draft ? asked : undefined;
    const twin = again && pins.find((p) => p.draft === again.draft);
    if (twin && twin.text === again.text) return [];
    const action = twin ? { kind: "amend" as const, pin: twin.pin, text: again.text } : asked;
    if (expected && state.revision !== expected) throw new ChangedDesign();
    const targetHash = await targetHashes(state, pins);
    const unchanged: Pin[] = [];
    if (action.kind === "pin") {
      const board = state.design.boards.find((b) => b.id === action.board);
      const ids = new Set<string>();
      if (!board || !state.files[board.file]) throw new ChangedDesign();
      if (board.mode === "component") {
        if (action.descriptor || !(await appBlocks(state.files[board.file]!, [action.element]))?.[action.element])
          throw new ChangedDesign();
        ids.add(action.element);
      } else validateBoard(state.files[board.file]!, ids, undefined, board.mode);
      if (action.descriptor) {
        if (
          board.mode !== "interactive" ||
          ids.has(action.element) ||
          !(await loadPoster(root, key, board.id))
        )
          throw new ChangedDesign();
      } else if (!ids.has(action.element)) throw new ChangedDesign();
      const pin = Math.max(state.design.nextPin ?? 1, Math.max(0, ...pins.map((p) => p.pin)) + 1);
      state.design.nextPin = pin + 1;
      pins.push({ ...action, pin, generation: 0 });
    } else if (action.kind === "amend" || action.kind === "delete") {
      const p = pins.find((p) => p.pin === action.pin);
      if (!p || p.sent) throw new ChangedDesign();
      if (action.kind === "delete") pins.splice(pins.indexOf(p), 1);
      else {
        p.text = action.text;
        p.generation++;
        delete p.unconfirmed;
        delete p.retry;
      }
    } else if (action.kind === "reopen") {
      const p = pins.find((p) => p.pin === action.pin);
      if (!p?.sent) throw new ChangedDesign();
      delete p.sent;
      delete p.resolution;
      delete p.sentElementHash;
      delete p.sentSource;
      delete p.noChange;
      delete p.batch;
      delete p.undone;
      p.generation++;
    } else if (action.kind === "receive" || action.kind === "unconfirmed") {
      let changed = false;
      for (const item of action.pins) {
        const p = pins.find((p) => p.pin === item.pin && p.generation === item.generation);
        // A stale attachment must not partially consume the remaining notes.
        if (action.kind === "receive" && (!p || (p.sent && p.sent !== action.id)))
          throw new ChangedDesign();
        if (p && !p.sent) {
          if (action.kind === "receive") {
            p.sent = action.id;
            p.sentElementHash = targetHash(p);
            p.sentSource = appRevision(state, p);
            delete p.unconfirmed;
            delete p.retry;
          } else if (!p.unconfirmed) p.unconfirmed = true;
          else continue;
          changed = true;
        }
      }
      if (!changed) return unchanged;
    } else if (action.kind === "end") {
      // Only release unresolved pins from this exact delivery. A retry must get a
      // new generation so an old chip can never acknowledge or resolve it.
      let changed = false;
      for (const p of pins) {
        if (p.sent !== action.id || p.resolution || p.noChange) continue;
        const current = action.published ? targetHash(p) : undefined;
        p.retry =
          action.published && (current === undefined || current !== p.sentElementHash || appRevision(state, p) !== p.sentSource)
            ? "unverified"
            : "not-applied";
        delete p.sent;
        delete p.sentElementHash;
        delete p.sentSource;
        p.generation++;
        changed = true;
      }
      if (!changed) return unchanged;
    } else if (action.kind === "resolve") {
      for (const item of action.resolutions) {
        const p = pins.find((p) => p.pin === item.pin && p.sent === action.id);
        if (!p) throw new ChangedDesign();
        if (item.noChange) {
          p.noChange = item.note;
          delete p.resolution;
          delete p.batch;
          continue;
        }
        const current = targetHash(p);
        if (
          current === undefined ||
          p.sentElementHash === undefined ||
          current === p.sentElementHash
        ) {
          unchanged.push(p);
          continue;
        }
        delete p.noChange;
        p.resolution = item.note;
        p.batch = action.batch;
      }
      if (unchanged.length === action.resolutions.length) return unchanged;
    }
    await save(
      root,
      project,
      state,
      ["resolve", "receive", "unconfirmed", "end"].includes(action.kind)
        ? "agent-feedback"
        : "feedback",
    );
    return unchanged;
  });
}

// Whether only bookkeeping changed since that revision, such as pins or the end of a brief. Nobody edited it then.
export async function sameArtwork(root: string, key: string, project: string, since: string) {
  const { design, files } = await checked(root, key);
  const before = design.artifactId ? await filesAt(project, design.artifactId, since).catch(() => undefined) : undefined;
  if (!before?.["design.json"]) return false;
  const artwork = (all: Files) => {
    const { generating: _, pins: __, nextPin: ___, owner: ____, ...rest } = designFile.read(all["design.json"]!);
    return version({ ...all, "design.json": JSON.stringify(rest) });
  };
  return artwork(before) === artwork(files);
}

export function finishGeneration(root: string, key: string, project: string) {
  return serialize(root, key, async () => {
    const state = await checked(root, key);
    if (!state.design.generating) return;
    delete state.design.generating;
    await save(root, project, state, "agent-feedback");
  });
}

export async function restoreDesign(root: string, project: string, item: ArchiveItem) {
  const files = await recover(project, item);
  const design = designFile.read(files["design.json"]!);
  if (design.artifactId !== item.artifactId) throw new ChangedDesign();
  const copy: Files = { "design.json": files["design.json"] };
  for (const board of design.boards) {
    const html = files[board.file];
    if (!html) throw new ChangedDesign();
    validateBoard(html, undefined, undefined, board.mode);
    copy[board.file] = html;
  }
  const key = "restored-" + item.artifactId;
  await serialize(root, key, async () => {
    const dir = await folder(root, key, true);
    try {
      await commit(dir, project, root, item.artifactId, "restore", {}, copy);
    } catch (error) {
      await rmdir(dir).catch(() => {});
      throw error;
    }
  });
  return key;
}
