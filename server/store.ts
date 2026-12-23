// Adapted from paseo-design-canvas 0.5.0, Copyright (c) 2026 961853266hyt. See LICENSE.canvas.
import { serializeOuter } from "parse5";
import { readdir, rmdir, unlink } from "node:fs/promises";
import { recover, type ArchiveItem } from "./revisions";
import { inferControls } from "../shared/controls";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { designFile } from "./storage-format";
import { manifestSchema, type Controls } from "../shared/design";
import { boardWarnings } from "./board-diagnostics";
import { renderScreen } from "./render-screen";
import type { z } from "zod";
import { sizeError, slideLimit, slideSize } from "../shared/slides";
import { appBlocks, checkApp, requireApp } from "./app";
import { BoardValidationError, validateBoard } from "./board";
import { dataRevision, readState } from "./board-data";
import { loadPoster, storePoster } from "./posters";
import { applyOps, type BoardPatch } from "./board-patch";
import { followHeading, patchPage } from "./html-patch";
import type { FeedbackAction, Pin } from "../shared/feedback";
import { editSchema, type Edit } from "../shared/edit";
import { read, folder, sourceRevision, serialize, ChangedDesign } from "./files";
import { available, commit, discardCreated, previewHistory, version, type Files } from "./revisions";
export { ChangedDesign, read, sourceRevision, designRoot } from "./files";

const placeholder = "<!doctype html><html><body></body></html>";
export async function initialize(root: string, title: string, project = root, owner?: string, kind?: "deck") {
  const prefix =
    title
      .toLowerCase()
      .slice(0, 44)
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "design";
  const key = prefix + "-" + randomUUID().slice(0, 8);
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

async function checked(root: string, key: string) {
  const dir = await folder(root, key);
  const raw = await read(join(dir, "design.json"));
  const design = designFile.read(raw);
  const files: Files = { "design.json": raw };
  await Promise.all(
    design.boards.map(async (b) => {
      files[b.file] = await read(join(dir, b.file)).catch(() => null);
    }),
  );
  return { dir, design, files, revision: version(files) };
}

type Page = Awaited<ReturnType<typeof checked>>;
function save(
  root: string,
  project: string,
  state: Page,
  kind: Parameters<typeof commit>[4],
  patch: Files = {},
  batch?: string,
) {
  const { design, dir, files } = state;
  const id = (design.artifactId ??= randomUUID());
  return commit(
    dir,
    project,
    root,
    id,
    kind,
    files,
    {
      ...files,
      ...patch,
      "design.json": designFile.write(manifestSchema.parse(design), 2),
    },
    batch,
  );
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
) {
  return serialize(root, key, async () => {
    const state = await checked(root, key);
    const { design, files } = state;
    const first = design.boards[0];
    const initial =
      design.boards.length === 1 &&
      !first.sourceRevision &&
      first.file === "first.html" &&
      files[first.file] === placeholder;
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
      const before = files[previous.file];
      const expected = typeof input === "string" ? baseRevision : input.baseRevision;
      if (!before || expected !== sourceRevision(before)) throw new ChangedDesign();
      const app = previous.mode === "component";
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
    if (initial && title) design.title = title;
    if (initial && controls) design.controls = controls;
    await save(
      root,
      project,
      state,
      batch && previous && !initial ? "revision" : "agent",
      { [file]: html },
      batch,
    );
    if (unused) await unlink(join(state.dir, unused));
    const blocks = app ? await pinnedBlocks(html, board.id, design.pins) : undefined;
    return {
      title: design.title,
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
  const { title, updatedStill } = await serialize(root, key, async () => {
    const action = editSchema.parse(input);
    const state = await checked(root, key);
    const title = state.design.title;
    if (agent) requireDesign(agent.design, key, title);
    const currentControls = state.design.controls ?? inferControls(state.files);
    const sameControls =
      action.kind === "controls" &&
      action.base &&
      action.base.accent === currentControls?.accent &&
      action.base.spacing === currentControls.spacing;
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
      await save(root, project, state, agent ? "revision" : "layout", {}, agent?.batch);
      return { title };
    }
    const patch: Files = {};
    let still;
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
          still = {
            board: board.id,
            revision: sourceRevision(updated),
            data: { ...before, html: next },
            state: data,
          };
        }
      }
      board.sourceRevision = sourceRevision(updated);
      if (state.design.kind === "deck" && board.title)
        board.title = followHeading(board.title, html, updated);
      patch[board.file] = updated;
    }
    await save(root, project, state, action.kind, patch);
    return { title, updatedStill: still };
  });
  if (updatedStill)
    await storePoster(
      root,
      key,
      updatedStill.board,
      updatedStill.revision,
      updatedStill.data,
      updatedStill.state,
      true,
    ).catch(() => {});
  return title;
}

const pinnedBlocks = (source: string, board: string, pins: Pin[] = []) =>
  appBlocks(source, pins.filter((p) => p.board === board).map((p) => p.element));

export async function preview(root: string, key: string, project = root) {
  const { design, revision, files } = await checked(root, key);
  const names = new Map<string, Set<string>>();
  const apps = new Map<string, Awaited<ReturnType<typeof appBlocks>>>();
  const boards = await Promise.all(design.boards.map(async (board) => {
    try {
      const html = files[board.file];
      if (board.mode === "component") {
        const source = html ?? "";
        apps.set(board.id, await pinnedBlocks(source, board.id, design.pins));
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
    controls:
      design.controls ??
      inferControls(
        Object.fromEntries(
          design.boards.filter((b) => b.mode !== "interactive").map((b) => [b.file, files[b.file]]),
        ),
      ),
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
          action.published && (current === undefined || current !== p.sentElementHash)
            ? "unverified"
            : "not-applied";
        delete p.sent;
        delete p.sentElementHash;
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
