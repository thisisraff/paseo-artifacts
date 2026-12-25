import { createHash, randomUUID } from "node:crypto";
import { rmdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  defineAgentTool,
  type AgentToolContext,
  type AgentToolDefinition,
  type PluginHookContext,
  type PluginHookResult,
  type PluginServerContext,
  type PluginSessionOpenRequest,
  type PluginTurnOutcome,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import { storageKeys, storedFormat, type StoredFormat } from "../shared/library";
import { BoardValidationError } from "./board";
import { argumentBudget, argumentBytes } from "./board-patch";
import { opensHint, withSummary } from "./change-summary";
import type { Consent } from "./consent";
import { jobAt, screenSaved, type Job, type Jobs } from "./creation";
import { ChangedDesign, DocumentError, serialize } from "./files";
import { operations } from "./formats";
import { guarded, noteCreated, noteRead } from "./guarded";
import { ImageError, importImage, importName } from "./images";
import { tellRemoved } from "./guidance";
import { drawScreens, mostScreens } from "./previews";
import { SheetHistoryError } from "./sheet-history";
import { IncompleteFormula, newWorkbook, spreadsheetFolder, SpreadsheetError } from "./spreadsheet";
import { touch } from "./spreadsheet-tools";
import { NewerArtifacts } from "./storage-format";
import { InvalidChanges, preview, sameArtwork, type DesignChange } from "./store";
import { adapters, createInput, guides, inspectInput, inspectName, reject, reviseInput, reviseName, type Problem } from "./submission-formats";

export const createName = "paseo_artifacts_create";
export const checkName = "paseo_artifacts_check";

// When an ordinary chat should make an artifact. Change the policy here, in one line.
const named = "names what to make (a mockup, logo concepts, diagram, plan, report, announcement, deck, budget or tracker) to look at, present, send or share";
const instead = "even if it's short, not as loose files or a chat answer";
const each = "Make one artifact for each thing they name, each with its own call. A budget, table or list of numbers is a spreadsheet, not part of a document.";
const pictures = `Draw logos, icons and illustrations yourself as inline SVG, unless the user wants a photo, a painting or a generated picture. A picture you generate shows only in the chat and isn’t an artifact. Copy its file into the workspace, bring it in with ${importName} and save the artifact in the same turn. Codex keeps its pictures in \${CODEX_HOME:-~/.codex}/generated_images, in a folder for each chat, not in the workspace. Say that you made something only after ${createName} returned saved. Name an artifact by its title in bold, never as a link.`;
const look = `If a call is rejected, leave out or replace what isn’t allowed and send it again until it’s saved. Never stop with nothing saved because of a rule. Tell the user afterwards what you changed. A design or deck isn’t finished when it’s saved: call ${checkName}, open every picture it names with your image viewing tool and fix what looks wrong, all before you reply. ${tellRemoved}`;
const never = "Questions, commit messages, code and project files such as the README or app screens stay as they are.";
const reach = `If the user doesn't say what kind of thing they want (“something for the meeting”, “write this up”), make nothing: answer in chat and end with “Want this as an artifact?” When the user ${named}, make it with ${createName}, ${instead}. ${each} ${pictures} ${look} ${never}`;
// The same with automatic creation off. The tool holds to it whatever the agent does.
const askFirst = `When the user ${named}, offer it as an artifact, ${instead}: call ${createName}, which makes nothing yet, ask them, and end your turn. ${each} ${pictures} ${look} ${never}`;

const again = "Don’t stop here: follow each fix and send it again in this turn. Leave out or replace only what isn’t allowed, keep everything else, and tell the user what you changed.";
const notMade = "Nothing was saved, so the user has nothing yet. " + again;
const notChanged = "Nothing from this call was saved. The artifact is as it was. " + again;
const pageSize = 100;
const reply = (value: object, isError = false) => ({ text: JSON.stringify(value), ...(isError && { isError }) });
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Place = { root: string; project: string };
async function place({ agent, paseo }: AgentToolContext): Promise<Place> {
  const ref = agent.workspaceId && !agent.background ? paseo.workspaces.ref(agent.workspaceId) : null;
  if (!ref || !(await ref.refresh()) || !ref.directory)
    throw reject("no-workspace", "This chat’s workspace isn’t available.", "Tell the user to retry in a chat that belongs to an open workspace.");
  return { root: ref.directory, project: ref.projectId ?? ref.directory };
}

// A long list is cut. Repairing what it shows usually repairs the rest.
const mostProblems = 40;
function problemsOf(error: unknown) {
  const problems = knownProblems(error);
  if (problems.length <= mostProblems) return problems;
  const screens = [...new Set(problems.slice(mostProblems).flatMap(({ screen }) => screen ?? []))];
  return [
    ...problems.slice(0, mostProblems),
    ...reject(
      "more-problems",
      `This list stops at ${mostProblems} problems. There are more${screens.length ? ", in " + screens.join(", ") : ""}.`,
      "Fix the same mistakes everywhere before you send it again.",
    ).problems,
  ];
}
// Known problems go back to the agent whole. Anything else keeps its details in the host's log.
function knownProblems(error: unknown): Problem[] {
  if (error instanceof InvalidChanges) return error.problems;
  if (error instanceof IncompleteFormula)
    return error.all.map(({ where, reason }) => ({
      code: "invalid-formula", cell: where, problem: "This formula can’t be read, so it can’t be saved.", fix: reason,
    }));
  if (error instanceof NewerArtifacts)
    return reject("newer-version", error.message, "Tell the user to update Artifacts on this host.").problems;
  if (error instanceof ImageError)
    return reject("image", "This picture can’t be imported.", error.message).problems;
  if (error instanceof SheetHistoryError)
    return reject("history", error.message, "Tell the user. Don’t repair the files directly.").problems;
  if (error instanceof BoardValidationError || error instanceof DocumentError || error instanceof SpreadsheetError)
    return reject("invalid-request", "Artifacts can’t do this.", error.message).problems;
  console.error("Artifacts tool failed", error);
  return reject("storage", "Artifacts couldn’t read or write its files.", "Retry once with the same input. If it fails again, tell the user to check the workspace folder and free disk space.").problems;
}
async function answer(run: () => Promise<{ status?: string } & Record<string, unknown>>, after: string) {
  try {
    const result = await run();
    return reply(result, ["conflict", "rejected", "stale"].includes(result.status ?? ""));
  } catch (error) {
    return reply({ status: "rejected", next: after, problems: problemsOf(error) }, true);
  }
}

async function list(root: string, types: readonly StoredFormat[] = storageKeys) {
  const found = await Promise.all(types.map((type) => operations[type].list(root)));
  return found.flat().map((item) => ({
    artifact: item.type + "/" + item.key,
    format: "kind" in item && item.kind === "deck" ? "slides" : item.type,
    title: item.title,
    ...("broken" in item && { unreadable: true }),
  }));
}
// An ID is only ever compared with what the workspace holds, never used as a path.
async function find(root: string, artifact: string) {
  const type = storageKeys.find((key) => artifact.startsWith(key + "/"));
  const item = type && (await list(root, [type])).find((entry) => entry.artifact === artifact);
  if (item) return { ...item, type, key: artifact.slice(type.length + 1), adapter: adapters[type] };
  const all = await list(root);
  throw reject(
    "unknown-artifact",
    `This workspace has no artifact ${JSON.stringify(artifact)}.`,
    all.length
      ? "Use one of: " + all.slice(0, 50).map((entry) => `${entry.artifact} (${JSON.stringify(entry.title)})`).join(", ") + "."
      : `There are none yet. Make one with ${createName}.`,
  );
}
function requireSize(input: unknown) {
  const bytes = argumentBytes(input);
  if (bytes > argumentBudget)
    throw reject("too-large", `The input is ${bytes} bytes. One call takes ${argumentBudget}.`, "Send fewer or simpler parts. Add the rest in later calls.");
}
async function requireValid(input: z.infer<typeof createInput>) {
  requireSize(input);
  const adapter = adapters[storedFormat(input.format)];
  const takes = adapter.content[input.format]!;
  const problems = [
    ...(["title", "screens", "planned", "controls", "markdown", "sheets"] as const).flatMap((field) =>
      input[field] !== undefined && !takes.includes(field)
        ? reject("unexpected-field", `Format ${input.format} doesn’t take ${field}.`, `Send only ${takes.join(", ")}.`).problems
        : [],
    ),
    ...(input.format === "document" ? (["markdown"] as const) : (["title", takes[1]] as const)).flatMap((field) =>
      input[field] === undefined ? reject("missing-field", `Format ${input.format} needs ${field}.`, `Add ${field}.`).problems : [],
    ),
  ];
  if (!problems.length) problems.push(...(await adapter.check(input)));
  if (problems.length) throw new InvalidChanges(problems);
  // Refuses a formula that can't be read here, before the call can use up the user's yes.
  if (input.format === "spreadsheet") newWorkbook(input.title!, input.sheets!);
}
const unchecked: Record<StoredFormat, string> = {
  design: `not checked, so not finished: the HTML follows the rules, but nobody has seen how it looks. Before you reply, call ${checkName} with this revision, open each picture and fix what looks wrong. Only if there’s no preview, tell the user that you haven’t seen it`,
  document: "not checked: the Markdown is saved, but how it looks hasn’t been verified",
  spreadsheet: "not checked: the workbook is saved, but how it looks hasn’t been verified",
};

// The revision to work from: the one that was sent, or the current one if nobody edited anything since.
async function base({ root, project }: Place, type: StoredFormat, key: string, sent: string) {
  if (type !== "design") return sent;
  const { revision, boards } = await preview(root, key, project);
  if (revision === sent || (await sameArtwork(root, key, project, sent))) return revision;
  // A brief or an Ask gives its chat a screen's own revision too. That's another mistake than an old one.
  const board = boards.find(({ sourceRevision }) => sourceRevision === sent);
  if (board)
    throw reject(
      "screen-revision", `This is the sourceRevision of screen ${JSON.stringify(board.id)}. This tool needs the revision of the whole artifact.`,
      `Send ${revision}. That’s the current one, and the screen hasn’t changed since the one you sent.`, { screen: board.id },
    );
  return sent;
}

type Create = z.infer<typeof createInput>;
const siblingWait = 2000;
// What a rule refused in each chat's current turn, by request.
type Refused = Map<string, Map<string, { format: Create["format"]; title: string }>>;
const titleOf = ({ title, markdown, request }: Create) => title ?? markdown?.match(/^\uFEFF? {0,3}#[ \t]+(.+)$/m)?.[1].trim() ?? request;

export function submissionTools(consent: Consent, active: ReadonlyMap<string, Job>, jobs: Jobs, batchOf: (agentId: string) => string, refused: Refused) {
  // An agent that sends several artifacts at once tends to stop when one of them is saved. So a save also
  // names what is still missing, after waiting for the creates that the chat sent at the same time.
  const creating = new Map<string, Set<Promise<unknown>>>();
  async function missing(agentId: string) {
    // A create that hangs (a stalled workspace refresh, say) must not hold up this reply, or its retries.
    await Promise.race([Promise.allSettled(creating.get(agentId) ?? []), delay(siblingWait, undefined, { ref: false })]);
    const left = [...(refused.get(agentId) ?? [])].map(([request, { format, title }]) => `${JSON.stringify(title)} (${format}, request ${JSON.stringify(request)})`);
    return left.length ? { missing: `You aren’t done. Refused, so not saved: ${left.join(", ")}. ${again}` } : {};
  }
  async function making<T extends { status: string }>(agentId: string, input: Create, run: () => Promise<T>) {
    const work = run().then((result) => {
      const known = refused.get(agentId);
      for (const [request, item] of known ?? [])
        if (request === input.request || (item.format === input.format && item.title === titleOf(input))) known!.delete(request);
      return result;
    });
    const sent = creating.get(agentId) ?? new Set();
    creating.set(agentId, sent.add(work));
    try {
      const { status, ...result } = await work;
      return { status, ...(status === "saved" && (await missing(agentId))), ...result };
    } finally {
      sent.delete(work);
      if (!sent.size) creating.delete(agentId);
    }
  }
  // Revisions saved lately, to recognize one whose reply never arrived. After a restart it's a conflict.
  const applied = new Map<string, string>();

  async function describe(at: Place, type: StoredFormat, key: string, saved?: string) {
    const state = await adapters[type].describe(at, key);
    return {
      preview: unchecked[type], // First, or an agent stops at the saved state.
      artifact: type + "/" + key, ...state,
      // Someone may have edited it since this save. Only the saved revision is the agent's own.
      revision: saved ?? state.revision,
      open: opensHint(state.title),
    };
  }
  // Shows the artifact's card in this chat. A chat with a brief or an Ask keeps the one it works on.
  // `card` says it's only that: the tools of a brief or an Ask never write to it.
  async function show({ agent, paseo }: AgentToolContext, { root }: Place, format: StoredFormat, key: string) {
    if (format === "spreadsheet") touch(agent, key);
    if (agent.metadata["paseo-artifacts.enabled"] === true) return;
    const rootId = createHash("sha256").update(root).digest("hex");
    await paseo.agents
      .ref(agent.id)
      .setMetadata({ "paseo-artifacts.latest": { format, agentId: agent.id, workspaceId: agent.workspaceId, key, rootId, card: true } })
      .catch(() => {});
  }

  const create = defineAgentTool({
    name: createName,
    description: `Save a new design, document, slide deck or spreadsheet to the user's Artifacts tab, from any chat. If the user names several things, such as an announcement, a budget and a deck, make each one its own artifact in its own call. Budgets, tables and numbers go in a spreadsheet. Before the first of a format in a chat, read ${inspectName} with that guide. A rejected call saved nothing: fix every listed problem and send it again with the same request. After a timeout, repeat the same call. It never makes a second copy. Change it later with ${reviseName}. If an attached brief or Ask names other tools, use those for it. Never write files under artifacts/ yourself.`,
    input: createInput,
    execute: (input, context) =>
      answer(() => making(context.agent.id, input, async () => {
        const { agent, signal } = context;
        const at = await place(context);
        const type = storedFormat(input.format);
        // The chat and its request name the file, so a retry finds it even after a restart.
        const suffix = digest([agent.id, input.request]).slice(0, 12);
        return serialize(at.root, "create:" + suffix, async () => {
          let made = (await list(at.root)).find(({ artifact }) => artifact.replace(/\.md$/, "").endsWith("-" + suffix));
          if (made && "unreadable" in made) {
            // Paseo stopped before it wrote a file. Only an empty folder goes away here.
            const empty = type === "spreadsheet" && made.artifact.startsWith(type + "/") &&
              (await spreadsheetFolder(at.root, made.artifact.slice(type.length + 1)).then(rmdir).then(() => true, () => false));
            if (!empty)
              throw reject("interrupted", "An earlier call with this request left an artifact that can’t be read.", "Send it again with a new request, and tell the user about the unreadable one.");
            made = undefined;
          }
          if (made) {
            const [format, key] = made.artifact.split("/") as [StoredFormat, string];
            const state = await describe(at, format, key);
            return {
              status: "saved", repeated: true, ...state,
              note: "An earlier call with this request made this artifact. This call changed nothing. Inspect it before you revise it. For a different artifact use a new request.",
            };
          }
          const brief = active.get(agent.id);
          if (brief?.working && !brief.revising && !brief.published)
            throw reject(
              "brief-waiting",
              "The user’s attached brief already has an empty artifact waiting.",
              `Finish it with ${operations[storedFormat(brief.format ?? "design")].tools[brief.format === "spreadsheet" ? 1 : 0]} first. Use ${createName} only for a separate artifact.`,
            );
          await requireValid(input).catch((error) => {
            const known = refused.get(agent.id) ?? new Map();
            refused.set(agent.id, known.set(input.request, { format: input.format, title: titleOf(input) }));
            throw error;
          });
          const adapter = adapters[type];
          const save = () =>
            adapter.create(at, input, agent.id, suffix).catch((error) => {
              // Paseo stopped halfway through an earlier call. Its folder has no artifact in it.
              if (error.code !== "EEXIST") throw error;
              throw reject("interrupted", "An earlier call with this request was interrupted and left an unusable folder.", "Send it again with a new request.");
            });
          const title = titleOf(input);
          const ask = await consent.ask(input.request, title, createName, context);
          if (ask) return { status: "needs-approval", next: ask };
          if (signal?.aborted)
            throw reject("cancelled", "The call was cancelled before anything was saved.", "Send it again with the same request if the user still wants it.");
          const { key, revision } = await save();
          await noteCreated(agent.id, at, type, key, revision);
          await show(context, at, type, key);
          return { status: "saved", ...(await describe(at, type, key, revision)) };
        });
      }), notMade),
  });

  const revise = defineAgentTool({
    name: reviseName,
    description: `Change an artifact in this workspace, from any chat. Name it by artifact ID and pass the revision you read. Prefer small changes over replacing whole parts. Designs take the ops screen, element and replace. Slides also take notes and move. Add screens in one call and change existing ones in the next. Documents take replace and markdown. Spreadsheets take set and insertRows. All changes are saved together or not at all. If it changed since that revision, nothing is saved: inspect it, keep the other person's edits and send your changes again. Only a set on spreadsheet rows that nobody else changed is still saved. ${tellRemoved}`,
    input: reviseInput,
    execute: (input, context) =>
      answer(async () => {
        const { agent, signal } = context;
        const at = await place(context);
        requireSize(input);
        const { artifact, type, key, format, adapter } = await find(at.root, input.artifact);
        const { changes, planned, summary } = input;
        const allowed = adapter.ops(format === "slides");
        const wrong = changes.flatMap(({ op }, index) =>
          allowed.includes(op)
            ? []
            : reject("wrong-change", `Format ${format} doesn’t take ${op}.`, "Use " + allowed.join(", ") + ".", { change: index + 1 }).problems,
        );
        if (wrong.length) throw new InvalidChanges(wrong);
        if (planned !== undefined && format !== "slides")
          throw reject("unexpected-field", "Only slides take planned.", "Leave it out.");
        if (!changes.length && planned === undefined)
          throw reject("no-changes", "This call has no changes.", 'Put each one in changes, such as {"op":"screen","id":"home","html":"…"} for a whole screen.');
        return serialize(at.root, "revise:" + artifact, async () => {
          const call = digest([agent.id, at.root, artifact, input.revision, changes, planned]);
          if (signal?.aborted)
            throw reject("cancelled", "The call was cancelled before anything was saved.", "Send it again if the user still wants it.");
          const revision = await base(at, type, key, input.revision);
          // Work on the design or sheet of this chat's brief or Ask is part of it, whichever tool does it.
          const asked = active.get(agent.id);
          const own = type !== "document" && asked?.key === key && storedFormat(asked.format ?? "design") === type && asked.workspaceId === agent.workspaceId ? asked : undefined;
          const batch = own?.revising ? own.batch : batchOf(agent.id);
          let saved: string, others: string | undefined;
          try {
            ({ revision: saved, others } = await guarded(agent.id, at, type, key, revision, changes, () =>
              withSummary(summary, () => adapter.revise(at, key, revision, changes, { batch, planned })),
            ));
          } catch (error) {
            const now = await describe(at, type, key);
            if (!(error instanceof ChangedDesign)) {
              if (type !== "design") throw error;
              // Say what a partly sent deck holds, so nobody reports more than that.
              const { screens, unfinished } = now as { screens?: string[]; unfinished?: object };
              const sent = changes.flatMap((change) => (change.op === "screen" ? [change.id] : []));
              return {
                status: "rejected", next: notChanged, artifact, problems: problemsOf(error), saved: screens, notSaved: sent, unfinished,
              };
            }
            const earlier = applied.get(call);
            if (earlier)
              return {
                status: "saved", repeated: true, ...now,
                note: "An earlier identical call saved these changes. This call changed nothing." +
                  (now.revision === earlier ? "" : " The artifact has changed again since. Inspect it before you revise it."),
              };
            return {
              status: "conflict", artifact, format, title: now.title, sent: input.revision, revision: now.revision,
              problem: "This artifact changed after the revision you sent. Nothing from this call was saved.",
              next: `Read each part you want to change with ${inspectName}, keep the other edits, then send your changes with the revision it returns. If an earlier call of yours timed out, check first whether it was saved.`,
            };
          }
          if (own) own.published = true;
          if (type === "design")
            for (const change of changes as DesignChange[])
              screenSaved(jobs.get(jobAt(agent.workspaceId, key)), change.op === "screen" ? change.id : change.screen);
          applied.set(call, saved);
          if (applied.size > 500) applied.delete(applied.keys().next().value!);
          await show(context, at, type, key);
          return { status: "saved", ...(await missing(agent.id)), reply: tellRemoved, others, ...(await describe(at, type, key, saved)) };
        });
      }, notChanged),
  });

  const inspect = defineAgentTool({
    name: inspectName,
    description:
      "Read artifacts in this workspace. Without input it lists them with their artifact IDs, 100 at a time. With guide it returns how to make that format. With artifact it returns the title, revision and content: a design's or deck's screens, a document's Markdown or a spreadsheet's rows. Read only the part you need with screen, element, find, sheet, start and end.",
    input: inspectInput,
    execute: (input, context) =>
      answer(async () => {
        if (input.guide) return { guide: guides[input.guide] };
        const at = await place(context);
        if (!input.artifact) {
          const ignored = (["screen", "element", "find", "sheet", "end"] as const).filter((part) => input[part] !== undefined);
          if (ignored.length)
            throw reject("missing-field", "This read names no artifact.", `Pass artifact with ${ignored.join(", ")}.`);
          const all = await list(at.root);
          const from = (input.start ?? 1) - 1;
          const artifacts = all.slice(from, from + pageSize);
          const next = from + artifacts.length;
          return {
            artifacts, total: all.length,
            ...(artifacts.length && next < all.length && { next: next + 1, note: "The list goes on. Pass next as start." }),
          };
        }
        const { artifact, format, type, key, adapter } = await find(at.root, input.artifact);
        const extra = (["screen", "element", "find", "sheet", "start", "end"] as const).filter(
          (part) => input[part] !== undefined && !adapter.parts.includes(part),
        );
        if (extra.length)
          throw reject("unexpected-field", `Format ${format} can’t be read by ${extra.join(", ")}.`, "Use " + adapter.parts.join(", ") + ".");
        const { saw, result } = await adapter.read(at, key, input);
        if (type === "spreadsheet") touch(context.agent, key);
        await noteRead(context.agent.id, at, type, key, saw);
        return { artifact, format, ...result };
      }, "Nothing changed."),
  });

  const importer = defineAgentTool({
    name: importName,
    description: `Bring a PNG, JPEG, WebP or GIF file from this workspace into Artifacts, for use in a design or slide. Returns the src for an <img>. Import before you save the page. Importing the same picture again is harmless.`,
    input: z.object({ path: z.string().min(1).max(1024).describe("Path of the file in this workspace") }),
    execute: ({ path }, context) =>
      answer(async () => {
        const { root } = await place(context);
        const image = await importImage(root, path, context.signal);
        return { status: "imported", ...image, next: `Use it as <img src="${image.src}" alt="…" data-art-id="…">. No artifact changed yet.` };
      }, "Nothing was imported."),
  });

  // Screens drawn for one exact revision, so a long deck can be checked in several calls.
  const drawn = new Map<string, Set<string>>();
  const check = defineAgentTool({
    name: checkName,
    description: `Draw the exact saved revision of a design or deck and get a picture file of each screen, up to ${mostScreens} in a call. Open every picture yourself and look for clipped, overlapping or missing content before you say that it looks right. If previews are unavailable, tell the user that you haven't seen it. Documents and spreadsheets are only loaded and validated.`,
    input: z.object({
      artifact: z.string().max(300).describe("Artifact ID from create or inspect"),
      revision: z.string().max(64).describe("The saved revision to check"),
      screens: z.array(z.string().max(120)).min(1).max(mostScreens).optional().describe("Which screens. Default the first ones not checked yet"),
    }),
    execute: ({ artifact: id, revision: sent, screens }, context) =>
      answer(async () => {
        const at = await place(context);
        const { artifact, type, key, format, adapter } = await find(at.root, id);
        const stale = async () => ({
          status: "stale", artifact, sent, revision: (await adapter.describe(at, key)).revision,
          problem: "This artifact changed after the revision you sent. That check says nothing about the current one.",
          next: `Read what changed with ${inspectName}, then check the current revision.`,
        });
        const revision = await base(at, type, key, sent);
        const state = await adapter.describe(at, key);
        if (state.revision !== revision) return stale();
        const validated = { status: "validated", artifact, format, title: state.title, revision };
        if (type !== "design") {
          if (screens) throw reject("unexpected-field", `Format ${format} has no screens.`, "Leave out screens.");
          return {
            ...validated, ...(state.formulaErrors as object | undefined && { formulaErrors: state.formulaErrors }),
            preview: `preview unavailable: Artifacts can’t draw a ${format} here`,
            next: "It loads. Nobody has seen how it looks, so don’t say that you checked that.",
          };
        }
        const design = await preview(at.root, key, at.project);
        if (design.revision !== revision) return stale();
        const saved = design.boards.filter((board) => board.html || board.error || board.mode === "component");
        const apps = saved.filter((board) => board.mode === "component" && !board.error).map((board) => board.id);
        const boards = saved.filter((board) => !apps.includes(board.id));
        const all = boards.map((board) => board.id);
        const unknown = screens?.filter((screen) => !all.includes(screen) && !apps.includes(screen)) ?? [];
        if (unknown.length) throw reject("unknown-screen", `There’s no screen ${unknown.join(", ")}.`, "Use some of: " + [...all, ...apps].join(", ") + ".");
        const broken = boards.filter((board) => !board.html);
        if (broken.length)
          throw new InvalidChanges(broken.map(({ id: screen, error }) =>
            ({ code: "unreadable-screen", screen, problem: error!, fix: `Replace this screen with ${reviseName}.` })));
        const appNote = `Artifacts can’t draw an App here (${apps.join(", ")}). Its source compiles, but nobody has seen it run. Say so, and ask the user to open it in the Artifacts tab.`;
        if (apps.length && (!all.length || screens?.every((screen) => apps.includes(screen))))
          return { ...validated, preview: "preview unavailable: Artifacts can’t draw an App here", next: appNote };
        const address = [at.root, artifact, revision].join("\n");
        const done = drawn.get(address) ?? new Set<string>();
        drawn.set(address, done); // Before the drawing, so that calls at the same time share it.
        if (drawn.size > 200) drawn.delete(drawn.keys().next().value!);
        const waiting = all.filter((screen) => !done.has(screen));
        const chosen = screens?.filter((screen) => !apps.includes(screen)) ?? (waiting.length ? waiting : all).slice(0, mostScreens);
        const result = await drawScreens(
          at.root, key, design, chosen.map((screen) => boards.find((board) => board.id === screen)!),
          async () => (await adapter.describe(at, key)).revision === revision, context.signal,
        );
        if ("stale" in result) return stale();
        if ("unavailable" in result)
          return {
            ...validated, preview: "preview unavailable: " + result.unavailable + ".",
            next: "The page loads and follows the rules, but nobody has seen it. Tell the user that you couldn’t check how it looks.",
          };
        for (const { screen, status } of result.checked)
          if (status === "preview-checked") done.add(screen);
          else done.delete(screen);
        const notChecked = all.filter((screen) => !done.has(screen));
        const shown = result.checked.flatMap(({ image }) => image ?? []);
        return {
          // First, or an agent takes the status for the end of it.
          next: (shown.length
            ? `Not finished: the pictures are drawn, but nobody has looked at them yet. Before you reply, open ${shown.length > 1 ? `all ${shown.length} images` : "the image"} at exactly the path given, with your image viewing tool. It isn’t part of this reply, and file searches skip its hidden folder.`
            : "No screen could be drawn, so nobody has seen it.") +
            (result.checked.some(({ findings }) => findings) ? ` Fix what findings lists with ${reviseName} and check again. To make a screen taller, send it whole with a new height.` : "") +
            (notChecked.length ? " Fix what failed and check the screens in notChecked before you call the whole artifact checked." : "") +
            (apps.length ? " " + appNote : ""),
          ...validated,
          status: notChecked.length || apps.length ? validated.status : "preview-checked",
          screens: result.checked, ...(notChecked.length && { notChecked }),
        };
      }, "Nothing changed."),
  });
  return [create, revise, inspect, importer, check];
}

type Open = (
  payload: { request: PluginSessionOpenRequest },
  context: PluginHookContext,
) => Promise<PluginHookResult<"agent.open.before">>;
// Rides on the one Artifacts open hook, so these tools are there before anyone chooses an artifact.
export function withSubmissionTools(server: PluginServerContext, consent: Consent, active: ReadonlyMap<string, Job>, jobs: Jobs) {
  // One agent turn's design edits undo together.
  const batches = new Map<string, string>();
  const batchOf = (id: string) => batches.get(id) ?? batches.set(id, randomUUID()).get(id)!;
  const refused: Refused = new Map();
  const tools: AgentToolDefinition[] = submissionTools(consent, active, jobs, batchOf, refused);
  const addHook = (name: string, handler: Open) =>
    server.addHook(
      name as "agent.open.before",
      name === "agent.open.before"
        ? async (payload, context) => offer(payload.request, await handler(payload, context))
        : name === "agent.turn.after"
          ? async (payload, context) => {
              try {
                return await handler(payload, context);
              } finally {
                const { agent, outcome } = payload as unknown as { agent: { id: string }; outcome: PluginTurnOutcome };
                batches.delete(agent.id);
                refused.delete(agent.id);
                consent.turnEnded(agent.id, outcome.kind === "canceled");
              }
            }
          : handler,
    );
  async function offer(request: PluginSessionOpenRequest, result: PluginHookResult<"agent.open.before">) {
    const { capabilities } = request;
    if (request.purpose !== "interactive" || request.background || !request.workspaceId || !capabilities.tools) return result;
    const offered = tools.filter((tool) => !capabilities.disabledTools.includes(tool.name));
    if (!offered.length) return result;
    const base = result ?? request;
    // A chat with a brief or an Ask has its own instructions.
    const policy =
      request.metadata?.["paseo-artifacts.enabled"] !== true && offered.some((tool) => tool.name === createName)
        ? (await consent.automatic()) ? reach : askFirst
        : undefined;
    return {
      ...base,
      tools: [
        ...base.tools,
        ...offered.map((tool) =>
          policy && !capabilities.appendSystemPrompt && tool.name === createName
            ? { ...tool, description: tool.description + " " + policy }
            : tool,
        ),
      ],
      ...(policy && capabilities.appendSystemPrompt
        ? { appendSystemPrompt: [...(base.appendSystemPrompt ?? []), policy] }
        : {}),
    };
  }
  return Object.assign(Object.create(server), { addHook }) as PluginServerContext;
}
