// Resolution tool adapted from paseo-design-canvas 0.5.0, Copyright (c) 2026 961853266hyt. See LICENSE.canvas.
import { NewerArtifacts } from "./storage-format";
import { slideChange } from "../shared/slides";
import { opensHint, summaryField, withSummary } from "./change-summary";
import { gallery } from "./gallery";
import { workingFiles } from "./library";
import { archived, version } from "./revisions";
import { rememberBrief } from "./gallery-metadata";
import { readPoster, savePoster, posterChanged } from "../shared/poster";
import { crashPoster, loadPoster, readStill, storePoster, watchPoster } from "./posters";
import { appRuntime } from "./app-runtime";
import { appCrashed, openApp as openAppRpc } from "../shared/app-runtime";
import { displayFormat, formatSchema, formats, opensApp, storedFormat, type Format } from "../shared/library";
import {
  askDocument,
  documentRequest,
  exportDocument,
  reconcileDocument,
  readDocument,
  saveDocument as saveDocumentRpc,
} from "../shared/document";
import { operations } from "./formats";
import { drawPicture } from "../shared/pictures";
import { drawPicture as draw } from "./pictures";
import { exportWord } from "./export";
import { DocumentError, folder, serialize } from "./files";
import { dataRevision, readState } from "./board-data";
import { guarded, noteCreated, noteRead, readFirst } from "./guarded";
import type { Saw } from "./seen";
import { excerptRanges, type Change } from "./submission-formats";
import { spreadsheetBrief, stopWorking, touch } from "./spreadsheet-tools";
import { discardSpreadsheet } from "./spreadsheet";
import { confirmDelete, prepareDelete } from "./delete";
import {
  prepareSource,
  forkSource,
  sourceFor,
  sourceInstructions,
  readSource,
  requireReference,
  writeBriefDocument,
} from "./gallery-source";
import { inspectDocument, saveDocument } from "./documents";
import { savedKeys } from "./board-data";
import { attachment, designScope, failureAttachment, pinLines, prepareAsk, sendComments, feedback, lookup, type AppContext, type Pin } from "../shared/feedback";
import { discardInitialized, finishGeneration, updatePins } from "./store";
import { createHash, randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { editDesign } from "../shared/edit";
import { guidance as formatGuidance, remembering, savedStyle, slideGuide, targetGuide, tellRemoved } from "./guidance";
import { renderScreen } from "./render-screen";
import { controlsSchema, runs, slugSchema, screenSchema } from "../shared/design";
import {
  defineAgentTool,
  type AgentToolContext,
  type PluginHookAgent,
  type PluginTurnOutcome,
  type PluginServerContext,
  type PluginHandlerContext,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  argumentBudget,
  argumentBytes,
  designHint,
  elementId,
  elementRange,
  excerpts,
  patchInput,
  sizeAdvice,
} from "./board-patch";
import { appBlocks } from "./app";
import { BoardValidationError } from "./board";
import {
  briefChoice,
  listModels,
  createArtifact,
  readDesign,
  reposition,
  unrestrictedDefault,
} from "../shared/creation";
import {
  edit,
  sourceRevision,
  ChangedDesign,
  moveBoard,
  openApp,
  preview,
  publish,
  unknownBoard,
  designTitle,
  ownTitle,
  DesignMismatch,
  InvalidChanges,
} from "./store";

const enabled = "paseo-artifacts.enabled";
const selectedFormat = "paseo-artifacts.format";
const linked = "paseo-artifacts.latest";
const binding = z.object({
  format: formatSchema.optional(),
  workspaceId: z.string(),
  agentId: z.string(),
  key: z.string(),
  rootId: z.string(),
});
// What this chat's brief or last read Ask attached, the only design its tools fall back to. A chat
// from before this key has it in `linked`, unless that is just the card of a design the chat made.
const attached = "paseo-artifacts.attached";
function attachedTarget(metadata: Record<string, unknown> | null | undefined) {
  const { [attached]: target, [linked]: latest } = metadata ?? {};
  return binding.safeParse(target ?? (z.object({ card: z.literal(true) }).safeParse(latest).success ? null : latest)).data;
}
const prepared = "paseo-artifacts.request";
const requestSchema = binding.extend({
  interactiveBoard: slugSchema.optional(),
  // The interactive board chosen with Ask. An update has no selection of its own.
  selectedBoard: slugSchema.optional(),
  id: z.string(),
  // Its pins changed after it was attached, so a sent copy may list older ones.
  updated: z.boolean().optional(),
  pins: z.array(z.object({ pin: z.number(), generation: z.number() })),
});
// Requests this chat has read. An agent can repeat an ID from its history in a later turn.
const delivered = "paseo-artifacts.delivered";
const deliveredSchema = z.array(binding.extend({ id: z.string() })).catch([]);
// Briefs sent to this chat from New artifact. A repeated one finds its artifact here. A copy also
// names the one it made, its content and its saved board data, so a failure removes only that and never
// someone's edits.
const briefs = "paseo-artifacts.briefs";
const briefsSchema = z
  .array(
    z.object({
      id: z.string(),
      key: z.string(),
      copy: z.object({ id: z.string(), revision: z.string(), data: z.string().optional() }).optional(),
    }),
  )
  .catch([]);
const rootId = (root: string) => createHash("sha256").update(root).digest("hex");
const [toolName, readName, resolveName, patchName] = operations.design.tools;
const checkTool = "paseo_artifacts_check";
const [documentTool, documentRead] = operations.document.tools;
const docTarget = binding.extend({ request: z.string().uuid() });
const writingInstructions =
  "A new Document brief in any language calls paseo_artifacts_write_document on the first turn with complete plain Markdown in markdown. For an attached document revision instead FIRST call paseo_artifacts_read_document with its request, then paseo_artifacts_write_document with that request, the exact revision as base and the complete revised markdown. Preserve other edits. No front matter, wrapper fence, plugin markers or HTML. Never use shell or file tools. Refer to the title in the Artifacts tab without a file link. If denied or unavailable stop. Answer unrelated questions normally. " +
  tellRemoved;
const deckBrief =
  "Render up to 100 slides in order with distinct screen.id values, 1920×1080 and speaker notes in screen.notes. Never use the brief ID as a screen ID.";
const guide = `Adds only to the design this chat’s brief or Ask attached. For a separate new design use paseo_artifacts_create. Call sequentially once per new screen without baseRevision. For a small full rewrite read first and pass sourceRevision as baseRevision. Prefer patch for edits. Keep the same screen.id for replacement and preserve edits, links and pinned data-art-id values. Restore missing IDs before resolving pins. Limit JSON arguments to 101376 UTF-8 bytes including escapes.
Pass title, screen {id: lowercase slug, title, width, height, group?: variants only} and complete html ending in </body></html>. Designs have no color or spacing panel, so never promise one.
Default static HTML with inline CSS, system fonts, inline SVG, plain text headings and unique stable data-art-id on editable elements. Link screens with <button data-art-id="open" data-art-to="target-id">...</button>. No scripts, href, CSS URLs, imports, external resources, forms or file tools. Only for explicitly requested interactive prototypes use screen.mode interactive on every render, inline classic scripts, synthetic data and stable IDs on the root and generated blocks. ${remembering} If denied or unavailable stop.`;
// send() returns before the chat starts running. Until then idle doesn't mean finished.
export const startLimit = 30_000;
// Paseo can hang while it opens a chat whose agent died, and then never pauses the brief.
const hangLimit = 180_000;
// Paseo drops a plugin request after 30 seconds. By then the form needs its answer.
const answerLimit = 20_000;
export type Job = z.infer<typeof binding> & {
  revising: boolean;
  // The start of the brief, while the design still has it for a title.
  untitled?: string;
  batch: string;
  receipt?: string;
  updated?: boolean;
  interactiveBoard?: string;
  error: string | null;
  working: boolean;
  published: boolean;
  documentKey?: string;
  documentTitle?: string;
  inspected?: boolean;
  writing?: boolean;
  wrongDesign?: string;
  delivering?: boolean;
  // The brief hasn't been sent yet, so a turn that ends now belongs to another message.
  unsent?: boolean;
  // The brief's message, to look it up in the chat's queue.
  messageId?: string;
  // Set from send until its turn is seen to start. Jobs created inside a turn never have it.
  startBy?: number;
  permissions: Map<string, string>;
  failedScreens: Map<string, string | { edit: string }>;
};

// A refused creation explains its cause and the next step in the form that sent it.
class Refusal extends Error {}
class StaleAsk extends Error {
  constructor() {
    super(
      "This request isn’t current. Its pins changed or were replaced after they were attached, and none were marked as sent. If you mistyped the request ID, retry once with the exact ID. Otherwise don’t apply the attached pins. Tell the user to choose Ask in Artifacts again, then stop.",
    );
  }
}
const workspaceGone =
  "This workspace isn’t available. It may have been archived or removed. Choose another workspace, then retry.";
const busy = "This chat is busy with another turn. Wait for it to finish or choose New chat, then retry.";
function unavailable(provider = "The provider", detail?: string) {
  const name = provider.charAt(0).toUpperCase() + provider.slice(1);
  return `${name} isn’t available${detail ? ` (${detail.slice(0, 160)})` : ""}. Check that it’s installed and signed in, or choose another model, then retry.`;
}
// The send itself says little. The chat's state afterwards tells busy from a failed provider.
type AgentHandle = ReturnType<PluginHandlerContext["paseo"]["agents"]["ref"]>;
type WorkspaceHandle = ReturnType<PluginHandlerContext["paseo"]["workspaces"]["ref"]>;
type NewChat = Parameters<WorkspaceHandle["agents"]["create"]>[0];
const lastMessage = (agent: AgentHandle) => agent.current()?.lastUserMessageAt ?? null;
const inQueue = async (agent: AgentHandle, messageId: string) =>
  (await agent.queue.list()).items.find(({ id }) => id === messageId);
// Paseo accepts a brief before the agent takes it. One it can't deliver stays in the chat's queue,
// paused. A slow start isn't a failure: after `until` the artifact's own page keeps watching.
async function handedOver(agent: AgentHandle, messageId: string, until: number) {
  for (;;) {
    const brief = await inQueue(agent, messageId);
    if (!brief) return;
    if (brief.held) throw new Error("The agent didn’t take the brief.");
    await agent.refresh();
    // Another message's turn is running, and the brief follows it.
    if (brief.state === "queued" && agent.status === "running") return;
    if (Date.now() >= until) return;
    await pause(100);
  }
}
// Any other message can be newer than the brief, so look for the brief itself.
async function inChat(agent: AgentHandle, messageId: string) {
  let page = await agent.timeline.refetch({ limit: 200 });
  for (;;) {
    if (page.entries.some(({ item }) => item.type === "user_message" && item.clientMessageId === messageId))
      return true;
    if (!page.hasOlder || !page.startCursor) return false;
    page = await agent.timeline.refetch({ direction: "before", cursor: page.startCursor, limit: 200 });
  }
}
// A brief left in the queue would arrive later, next to the one Retry sends.
async function takeBack(agent: AgentHandle, messageId: string) {
  const result = await agent.queue.withdraw(messageId);
  await agent.refresh();
  if (result.withdrawn) return "none";
  if (result.reason === "already_dispatching") return "delivering";
  return (await inChat(agent, messageId)) ? "arrived" : "none";
}
async function sendFailure(agent: AgentHandle, provider?: string, existing = false) {
  const live = await agent.refresh().then(
    (found) => (found ? agent : null),
    () => null,
  );
  // Other chats with the same provider may be fine, and this one's model can't be changed here.
  if (existing && live?.status === "closed" && !live.archivedAt)
    return "This chat couldn’t be opened. Open it in Paseo to check it, or choose New chat, then retry.";
  if (live && (live.status === "error" || live.status === "closed" || live.archivedAt))
    return unavailable(live.current()?.provider ?? provider, live.lastError ?? undefined);
  if (live && (live.activeTurn || live.status === "running")) return busy;
  return "Couldn’t start generation. Check the agent connection and submit the brief again.";
}

// Resolve against the displayed order at read time. A slide may have moved since the failure.
function editNotice(id: string, deck: boolean, pages: { id: string; title?: string }[]) {
  const index = pages.findIndex((page) => page.id === id);
  const title = pages[index]?.title;
  const target = index < 0
    ? (deck ? "that slide" : "that board")
    : (deck ? "Slide " : "Board ") + (index + 1) + (title ? " · " + title : "");
  const action = deck
    ? "Select the slide, choose Ask and describe the change in chat."
    : "Ask the chat to reread the board and apply the change.";
  return `Couldn’t apply the edit to ${target}. Earlier saves are intact. ${action}`;
}

async function resolveProject(paseo: PluginHandlerContext["paseo"], id: string) {
  const { projects } = await paseo.projects.list();
  const root = projects.find((p) => p.projectId === id)?.projectRootPath;
  if (!root || !(await stat(root).catch(() => null))?.isDirectory())
    throw new Refusal("This project’s folder isn’t available. Choose another project, then retry.");
  return { root, project: id };
}

// The ID follows from the key, so a repeated request finds its workspace even after a restart.
async function openNewWorkspace(
  paseo: PluginHandlerContext["paseo"],
  { key, project }: { key: string; project: string },
  root: string,
  title: string,
) {
  const id = "wks_" + createHash("sha256").update(JSON.stringify([project, key])).digest("hex").slice(0, 16);
  const find = () => resolveWorkspace(paseo, id).catch((error) => {
    if (error instanceof NoWorkspace) return;
    throw error;
  });
  const found = await find();
  if (found) return found;
  try {
    const source = { kind: "directory" as const, path: root, projectId: project };
    await paseo.workspaces.create({ workspaceId: id, idempotencyKey: id, title, source });
  } catch (error) {
    // Paseo never repeats a creation it can't account for, such as one a restart interrupted.
    if (!/outcome_unknown|no longer exists/.test(String(error))) throw error;
  }
  return find();
}

// Paseo returns the same chat for the same key. A chat whose brief failed gives way to the next.
async function openNewChat(workspace: WorkspaceHandle, id: string, options: NewChat) {
  for (let n = 0; ; n++) {
    try {
      const chat = await workspace.agents.create({ ...options, idempotencyKey: id + ":" + n });
      await chat.refresh();
      const failed = lastMessage(chat) ? !chat.metadata?.[linked] : chat.archivedAt;
      if (!failed) return chat;
    } catch (error) {
      if (!/outcome_unknown|no longer exists/.test(String(error))) throw error;
    }
  }
}

class NoWorkspace extends Error {}
async function resolveWorkspace(paseo: PluginHandlerContext["paseo"], id: string) {
  const workspace = paseo.workspaces.ref(id);
  if (!(await workspace.refresh()) || !workspace.directory)
    throw new NoWorkspace("Workspace unavailable.");
  return {
    workspace,
    root: workspace.directory,
    project: workspace.projectId ?? workspace.directory,
  };
}

// 0.21.5 exposes per-session tool capabilities at open, not on catalog rows.
// Restrict new chats to built-ins with native tools or HTTP MCP and check the
// host and provider policies again immediately before creating a chat.
const toolProviders = new Set(["codex", "claude", "copilot", "opencode", "omp"]);
async function artifactModels(
  paseo: PluginHandlerContext["paseo"],
  cwd: string,
  format: Format = "design",
) {
  const [{ entries }, { config }] = await Promise.all([
    paseo.providers.waitForReady({ cwd, timeoutMs: 15000 }),
    paseo.config.get(),
  ]);
  if (config.tools?.enabled === false) return [];
  return entries.flatMap((entry) => {
    const policy = config.providers[entry.provider];
    const tools = policy?.paseoTools;
    if (
      entry.status !== "ready" ||
      !entry.enabled ||
      !toolProviders.has(entry.provider) ||
      entry.source === "custom" ||
      policy?.enabled === false ||
      tools?.enabled === false ||
      tools?.disabledTools?.some((name) => operations[storedFormat(format)].tools.includes(name))
    )
      return [];
    const modes = (entry.modes ?? [])
      .filter((o) => o.id)
      .map((o) => ({ id: o.id, label: o.label || o.id }));
    return (entry.models ?? [])
      .filter((m) => m.isSelectable !== false && m.id)
      .map((m) => ({
        provider: entry.provider,
        providerLabel: entry.label || entry.provider,
        id: m.id,
        label: m.label || m.id,
        isDefault: !!m.isDefault,
        modes,
        defaultModeId: entry.defaultModeId || undefined,
        thinkingOptions: (m.thinkingOptions ?? [])
          .filter((o) => o.id)
          .map((o) => {
            const label = o.label || o.id;
            return {
              id: o.id,
              label: entry.provider === "codex" ? label[0].toUpperCase() + label.slice(1) : label,
            };
          }),
        defaultThinkingOptionId:
          m.defaultThinkingOptionId || m.thinkingOptions?.find((o) => o.isDefault)?.id || undefined,
      }));
  });
}

const drawingInstructions =
  "Treat every attached design brief and subsequent creative or editing request in any language as work on the linked Artifacts design, even without keywords, unless the user names a different design. Create new drawings and other visual requests as HTML with inline SVG using paseo_artifacts_render, never as ASCII art or a chat-only answer. Answer unrelated questions normally without rendering.";
function briefContext(key: string, format: Format) {
  const label = formats[format];
  return {
    type: "text" as const,
    mimeType: "text/plain" as const,
    title: label + " brief",
    externalResource: {
      provider: "paseo-artifacts",
      providerLabel: "Artifacts",
      resourceType: format,
      id: key,
      identifier: label + " brief",
      title: "Create " + label.toLowerCase(),
      url: "paseo-artifacts://" + format + "/" + key,
    },
    text:
      format === "spreadsheet"
        ? spreadsheetBrief(key)
        : format === "document"
        ? "Create the document on this turn with paseo_artifacts_write_document. Follow the tool guide."
        : "The accompanying message is the complete brief for a new Artifacts design (" +
          key +
          "). Create it on this first turn. Call paseo_artifacts_render directly for the first screen without baseRevision. Follow the tool guide. Do not write files directly. " +
          (format === "slides" ? deckBrief : format === "app" ? "Make it one App: screen.mode component with source." : ""),
  };
}

// Only mismatched names need a lookup. Use the same on-disk index as the
// Library, even if no client has opened it since the daemon started.
async function otherArtifact(
  paseo: AgentToolContext["paseo"], root: string, key: string, requested: string,
) {
  let cursor: string | undefined;
  do {
    const { entries, pageInfo } = await paseo.workspaces.list({ page: { limit: 100, cursor } });
    for (const { workspaceDirectory, archivingAt } of entries) {
      if (archivingAt) continue;
      // Paseo can still list a deleted folder. Skip unavailable workspaces
      // just as the Library does and continue checking the remaining names.
      const items = await gallery(workspaceDirectory).catch(() => []);
      if (items.some(item =>
        (workspaceDirectory !== root || item.type !== "design" || item.key !== key) &&
        (item.key === requested || item.title === requested)
      )) return true;
    }
    cursor = pageInfo.hasMore ? (pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return (await archived()).some(item => item.title === requested);
}

// The last job of each artifact, by jobAt. Its errors show in the studio, also after the turn.
export type Jobs = Map<string, Job>;
export const jobAt = (workspaceId: string | null | undefined, key: string) => JSON.stringify([workspaceId, key]);
// A refused render that named no screen, when that could mean more than one.
const unnamed = ":screen";
// Whichever tool saved a screen, its earlier refusal is settled.
export function screenSaved(job: Job | undefined, id: string) {
  job?.failedScreens.delete(id);
  job?.failedScreens.delete(unnamed);
}

export function registerCreation(server: PluginServerContext, active = new Map<string, Job>(), jobs: Jobs = new Map()) {
  async function checkName(
    paseo: AgentToolContext["paseo"], root: string, key: string, title: string, requested?: string,
  ) {
    if (requested === undefined || requested === key || requested === title) return "";
    const name = JSON.stringify(requested);
    if (await otherArtifact(paseo, root, key, requested))
      throw new DesignMismatch(
        `Wrong design. Stop. Open Artifacts → Search artifacts and look for ${name}. Open the matching design in its workspace and use Ask there. For an archived design, choose Continue in… first. Do not retry against this copy.`,
      );
    return `You passed ${name}; this chat is attached to ${JSON.stringify(title)}. If the user meant another artifact, stop and tell them to open it from Artifacts. For a rename of this same artifact, proceed with the requested edit using the attached key ${JSON.stringify(key)}. No further confirmation is needed for a rename.`;
  }
  server.handle(posterChanged, async ({ workspaceId, key, board }, { paseo, push }) => {
    const { root } = await resolveWorkspace(paseo, workspaceId);
    return watchPoster(root, key, board, () => {
      void push(true).catch(() => {});
    });
  });
  server.handle(readPoster, async ({ workspaceId, key, board, sourceRevision }, { paseo }) => {
    const { root } = await resolveWorkspace(paseo, workspaceId);
    return sourceRevision ? loadPoster(root, key, board, sourceRevision) : readStill(root, key, board);
  });
  server.handle(
    savePoster,
    async ({ workspaceId, key, board, sourceRevision, state, ...data }, { paseo }) => {
      const { root } = await resolveWorkspace(paseo, workspaceId);
      return storePoster(root, key, board, sourceRevision, data, state);
    },
  );
  server.handle(openAppRpc, async ({ workspaceId, key, board, sourceRevision }, { paseo }) => {
    const { root, project } = await resolveWorkspace(paseo, workspaceId);
    return { ...(await openApp(root, key, board, sourceRevision, project)), runtime: appRuntime().hash };
  });
  server.handle(appCrashed, async ({ workspaceId, key, board, sourceRevision }, { paseo }) => {
    const { root } = await resolveWorkspace(paseo, workspaceId);
    return crashPoster(root, key, board, sourceRevision);
  });
  server.handle(listModels, async (input, { paseo }) => {
    const { root } = await ("project" in input
      ? resolveProject(paseo, input.project)
      : resolveWorkspace(paseo, input.workspaceId));
    return artifactModels(paseo, root, input.format);
  });
  const starting = new Set<string>();
  // Metadata describes the next launch. It can outlive a failed reload or be
  // changed on a plain chat whose current provider session has no tools.
  const equipped = new Map<string, Format>();
  type Chat = ReturnType<PluginHandlerContext["paseo"]["agents"]["ref"]>;
  function requireIdle(chat: Chat) {
    // attentionReason outlives a restart, but the permission question it names doesn't.
    if (chat.activeTurn || chat.status === "running" || chat.pendingPermissions?.length)
      throw new Refusal("Wait for this chat to finish.");
  }
  // A message sent to an unloaded chat loads it first. Until then the chat says "closed" and nothing
  // shows the message, but metadata writes queue behind the load, so this repeats a value the chat
  // already has to wait for it. If Paseo stops queueing them, a reload can interrupt that message,
  // as it could before this check. So can one in the few milliseconds between the load and the send.
  async function requireQuiet(chat: Chat) {
    requireIdle(chat);
    await chat.setMetadata({ [enabled]: chat.metadata?.[enabled] ?? null });
    // Answers at once unless a message is on its way or a turn is running.
    const { status } = await chat.waitForFinish(1000);
    await chat.refresh();
    if (status === "timeout") throw new Refusal("Wait for this chat to finish.");
    requireIdle(chat);
  }
  async function ensureTools(chat: Chat, format: Format) {
    // SDK 0.21.5 attaches tools only on open. reload() interrupts a running turn.
    if (equipped.get(chat.id) !== format) await requireQuiet(chat);
    if (chat.metadata?.[enabled] !== true || chat.metadata[selectedFormat] !== format)
      await chat.setMetadata({ [enabled]: true, [selectedFormat]: format });
    if (equipped.get(chat.id) === format) return;
    try {
      const result = await chat.reload();
      if (!result || equipped.get(chat.id) !== format)
        throw Error("Artifacts tools are unavailable in this chat. Choose another chat.");
    } catch (error) {
      equipped.delete(chat.id);
      throw error;
    }
  }
  function startJob(target: z.infer<typeof binding>, revising: boolean) {
    const job: Job = {
      ...target,
      batch: randomUUID(),
      revising,
      working: true,
      published: false,
      error: null,
      permissions: new Map(),
      failedScreens: new Map(),
    };
    jobs.set(jobAt(job.workspaceId, job.key), job);
    active.set(job.agentId, job);
    return job;
  }
  // A chat can continue after a fresh plugin process. Do not treat unrelated
  // messages as generation jobs. Start tracking on a render request or execution.
  function forRender(agent: PluginHookAgent) {
    const running = active.get(agent.id);
    if (running) return running.format === "document" ? undefined : running;
    const target = attachedTarget(agent.metadata);
    if (target?.agentId === agent.id && target.format !== "document") return startJob(target, true);
  }
  server.handle(lookup, async () => ({ items: [] }));
  server.handle(feedback, async ({ workspaceId, key, action, revision }, { paseo }) => {
    const { root, project } = await resolveWorkspace(paseo, workspaceId);
    await updatePins(root, key, project, action, revision);
    if (action.kind === "reopen" || action.kind === "amend" || action.kind === "delete")
      jobs.get(jobAt(workspaceId, key))?.failedScreens.delete(":pin:" + action.pin);
    return { saved: true };
  });
  // One at a time per chat, so an update never rewrites a request the agent just read.
  server.handle(prepareAsk, (input, { paseo }) => serialize("ask", input.agentId, () => prepareRequest(input, paseo)));
  // Like Ask, keep pins pending until a read acknowledges this request.
  server.handle(sendComments, (input, { paseo }) => serialize("ask", input.agentId, async () => {
    const item = await prepareRequest(input, paseo, true);
    const agent = paseo.agents.ref(input.agentId);
    const available = await agent.refresh();
    requireIdle(agent);
    if (
      !available || agent.status === "error" || agent.status === "initializing" ||
      agent.workspaceId !== input.workspaceId || agent.archivedAt || agent.current()?.background
    )
      throw Error("Choose an available chat in this workspace.");
    const { text, ...resource } = item;
    await agent.send("Apply the attached comments to this design.", {
      activeTurnBehavior: "queue",
      messageId: "artifact-comments-" + item.id,
      attachments: [{
        type: "text", mimeType: "text/plain", text, title: item.title,
        externalResource: { ...resource, provider: "paseo-artifacts", providerLabel: "Artifacts" },
      }],
    });
    return { id: item.id };
  }));
  async function prepareRequest(
    { workspaceId, key, agentId, target: requested, revision, update, failure }: z.output<typeof prepareAsk.input>,
    paseo: PluginHandlerContext["paseo"],
    sending = false,
  ) {
    const { root, project } = await resolveWorkspace(paseo, workspaceId);
    const agent = paseo.agents.ref(agentId);
    await agent.refresh();
    if (
      agent.workspaceId !== workspaceId ||
      agent.archivedAt ||
      agent.current()?.background ||
      agent.status === "error"
    )
      throw Error("Choose an available chat in this workspace.");
    const current = await preview(root, key, project);
    // Fix with agent carries one error. Pins wait for their own Ask.
    const pins = failure ? [] : current.pins.filter((p) => !p.sent);
    if (sending && !pins.length) throw new ChangedDesign();
    const held = requestSchema.safeParse(agent.metadata?.[prepared]).data;
    // The chat may already be running because the user sent this request. Until the agent
    // reads it, the same ID can still deliver the current pins.
    const updated = !!update && held?.id === update && held.key === key && pins.length > 0;
    if (!updated) requireIdle(agent);
    if (current.revision !== revision) throw new ChangedDesign();
    const failed = failure && current.boards.find((b) => b.id === failure.board && b.mode === "component");
    if (failure && !failed) throw new ChangedDesign();
    const target = requested?.kind === "slide" ? undefined : requested;
    const slide = current.kind === "deck" && requested
      ? current.boards.find(b => b.id === requested.board && b.html)
      : undefined;
    if (requested && (requested.kind === "slide" || current.kind === "deck") && !slide) throw new ChangedDesign();
    if (slide && target?.element && !target.descriptor && !("sourceIds" in slide && slide.sourceIds?.includes(target.element)))
      throw new ChangedDesign();
    const interactive = current.boards.filter((b) => b.mode === "interactive");
    const selected =
      (updated && interactive.find((b) => b.id === held.selectedBoard)) ||
      interactive.find((b) => b.id === requested?.board);
    if (target && (!target.element || target.descriptor) && !selected) throw new ChangedDesign();
    const pinned = interactive.filter((b) => pins.some((p) => p.board === b.id));
    const board = pinned[0] ?? selected;
    const context = board
      ? { board: board.id, file: board.file, ...(!pins.length && target?.element ? target : {}) }
      : target?.element
        ? { board: target.board, element: target.element }
        : undefined;
    const id = updated
      ? held.id
      : sourceRevision(
          JSON.stringify([
            agentId,
            workspaceId,
            key,
            revision,
            pins.length && !board ? undefined : context ?? requested ?? failure,
          ]),
        ).slice(0, 24);
    const request = {
      agentId,
      workspaceId,
      key,
      rootId: rootId(root),
      id,
      ...(updated ? { updated } : {}),
      ...(board ? { interactiveBoard: board.id } : {}),
      ...(selected ? { selectedBoard: selected.id } : {}),
      pins: pins.map(({ pin, generation }) => ({ pin, generation })),
    };
    const format = displayFormat({ type: "design", kind: current.kind, ...opensApp(current.boards) });
    await ensureTools(agent, format);
    await agent.setMetadata({ [prepared]: request });
    if (failed) {
      // The error matters more than this hint, so data that can't be read only leaves it out.
      const saved = failure.crashed ? await savedKeys(root, key, "source" in failed ? failed.source : "").catch(() => undefined) : undefined;
      return failureAttachment(id, current.title, key, failed.file, failure, saved);
    }
    return attachment(
      id,
      current.title,
      key,
      pins,
      context,
      pinned.slice(1).map((b) => ({ board: b.id, file: b.file })),
      slide,
      await appContext(current.boards, pins, format === "app"),
    );
  }
  async function appContext(boards: Awaited<ReturnType<typeof preview>>["boards"], pins: Pin[], app: boolean) {
    const found: AppContext[] = [];
    for (const board of boards) {
      const own = pins.filter((p) => p.board === board.id);
      if (!("source" in board) || !(own.length || (app && !pins.length))) continue;
      const blocks = await appBlocks(board.source, own.map((p) => p.element));
      found.push({
        board: board.id,
        file: board.file,
        pins: own.flatMap(({ pin, element }) => {
          const block = blocks?.[element];
          return block ? [{ pin, lines: block.lines, uses: block.uses }] : [];
        }),
      });
    }
    return found;
  }
  // The SDK user_message omits attachment text. A read echoing the
  // attachment-only request ID is positive evidence of delivery. Removing a
  // chip, disconnecting, or sending ordinary text never consumes pending pins.
  const acknowledge = (agent: PluginHookAgent, paseo: PluginHandlerContext["paseo"], id: string) =>
    serialize("ask", agent.id, () => receive(agent, paseo, id));
  async function receive(
    agent: PluginHookAgent,
    paseo: PluginHandlerContext["paseo"],
    id: string,
  ) {
    const running = active.get(agent.id);
    if (running?.wrongDesign) throw new DesignMismatch(running.wrongDesign);
    if (running?.receipt === id) return running;
    const ref = paseo.agents.ref(agent.id);
    await ref.refresh();
    const request = requestSchema.safeParse(ref.metadata?.[prepared]).data;
    const past = deliveredSchema.parse(ref.metadata?.[delivered]);
    if (request?.id !== id) {
      const done = past.find((r) => r.id === id && r.agentId === agent.id && r.workspaceId === agent.workspaceId);
      if (!done) throw new StaleAsk();
      if (agent.background || ref.archivedAt || (running && running.key !== done.key)) throw new ChangedDesign();
      // An ordinary edit of that design for this turn: no receipt, so no pin changes.
      if (running) return running;
      const again = binding.parse(done);
      await ref.setMetadata({ [attached]: again });
      return startJob(again, true);
    }
    if (
      request.agentId !== agent.id ||
      request.workspaceId !== agent.workspaceId ||
      agent.background ||
      ref.archivedAt ||
      running?.published
    )
      throw new ChangedDesign();
    const { root, project } = await resolveWorkspace(paseo, request.workspaceId);
    if (rootId(root) !== request.rootId) throw new ChangedDesign();
    await updatePins(root, request.key, project, { kind: "receive", id, pins: request.pins }).catch(
      (error) => {
        throw error instanceof ChangedDesign ? new StaleAsk() : error;
      },
    );
    if (running) running.working = false;
    const target = binding.parse(request);
    const job = startJob(target, true);
    job.interactiveBoard = request.interactiveBoard;
    job.receipt = id;
    job.updated = request.updated;
    // Opening Ask or discarding a chip must never switch the chat's current design.
    await ref.setMetadata({
      [prepared]: null,
      [delivered]: [...past.filter((r) => r.id !== id), { ...target, id }].slice(-10),
      [attached]: target,
      ...(request.interactiveBoard ? { [linked]: target } : {}),
    });
    return job;
  }
  const resolveTool = defineAgentTool({
    name: resolveName,
    description:
      "Verify each pinned element changed after patching or rendering before resolving it. If no edit is needed, set noChange:true and explain why in note. Unresolved pins return for review at turn end.",
    input: z.object({
      resolutions: z
        .array(
          z.object({
            pin: z.number().int().positive(),
            note: z.string().trim().min(1).max(2000),
            noChange: z.boolean().optional(),
          }),
        )
        .min(1)
        .refine(
          (items) => new Set(items.map((i) => i.pin)).size === items.length,
          "Report each pin once.",
        ),
    }),
    async execute({ resolutions }, { agent, paseo }) {
      const job = active.get(agent.id);
      try {
        if (
          !job?.receipt ||
          (!job.published && resolutions.some((r) => !r.noChange)) ||
          job.workspaceId !== agent.workspaceId ||
          agent.background
        )
          throw Error();
        const { root, project } = await resolveWorkspace(paseo, job.workspaceId);
        if (rootId(root) !== job.rootId) throw Error();
        const unchanged = await updatePins(root, job.key, project, {
          kind: "resolve",
          batch: job.batch,
          id: job.receipt,
          resolutions,
        });
        job.failedScreens.delete(":resolve");
        for (const item of resolutions) job.failedScreens.delete(":pin:" + item.pin);
        if (unchanged.length) {
          for (const p of unchanged)
            job.failedScreens.set(
              ":pin:" + p.pin,
              "Couldn’t verify a change for pin #" +
                p.pin +
                ". Check the target in chat and use Ask to retry.",
            );
          const targets = unchanged
            .map((p) => "#" + p.pin + " (" + p.board + " / " + JSON.stringify(p.element) + ")")
            .join(", ");
          return {
            isError: true,
            text:
              "Warning: unchanged or unreadable targets remain Sent: " +
              targets +
              (unchanged.length < resolutions.length
                ? ". Other submitted pins were recorded."
                : ".") +
              " Re-read with paseo_artifacts_read, apply each missing change with paseo_artifacts_patch and retry only those pins. If no edit is needed, use noChange:true and explain why in note. In an App, a change outside the element and what it draws from can’t be verified: if you already made it, leave the pin for the person to check.",
          };
        }
        return { text: "Feedback recorded." };
      } catch {
        const text =
          "Apply the requested changes first, then resolve only pin numbers from this request.";
        job?.failedScreens.set(":resolve", text);
        return { isError: true, text };
      }
    },
  });
  const readTool = defineAgentTool({
    name: readName,
    description:
      targetGuide +
      " Read before patching. Omit id for the attached design title, key and available screens. With id, use summary:true for size and revision only, element for one source data-art-id, or find for up to five exact excerpts (including scripts). For a generated block search its visible text. Only id returns the entire board. For HTML pass sourceRevision to paseo_artifacts_patch as baseRevision. " + slideGuide,
    input: z.object({
      design: designHint.optional().describe(
        "If the user names a design, pass that exact name here before looking for boards.",
      ),
      // Match solely against the loaded manifest. Even a mistaken display name
      // should receive the list of valid IDs rather than a schema error.
      id: z.string().max(120).optional(),
      element: elementId.optional(),
      summary: z.boolean().optional(),
      find: z.string().min(1).max(512).optional(),
      request: z
        .string()
        .optional()
        .describe("For attached Artifacts feedback always copy its request ID on your first read."),
    }),
    async execute({ design: requested, id, request, element, summary, find }, { agent, paseo }) {
      let scope = "";
      try {
        const scoped = active.get(agent.id);
        if (request && scoped && sourceFor(scoped)) {
          const result = await readSource(scoped, request, id, agent, paseo);
          scoped.failedScreens.delete(":read");
          return result;
        }
        const target = request
          ? await acknowledge(agent, paseo, request)
          : (active.get(agent.id) ?? attachedTarget(agent.metadata));
        if (
          !target ||
          target.format === "document" ||
          target.agentId !== agent.id ||
          agent.workspaceId !== target.workspaceId ||
          agent.background
        )
          throw Error();
        const { root, project } = await resolveWorkspace(paseo, target.workspaceId);
        if (rootId(root) !== target.rootId) throw Error();
        const { boards, controls, title, kind, revision, pins } = await preview(root, target.key, project);
        const order = boards.filter((b) => b.html || b.error).map((b) => b.id);
        const deck = kind ? { kind, deckRevision: revision } : {};
        // What each reply below shows, for the record in seen.ts.
        const saw = (...parts: Saw[]) => noteRead(agent.id, { root, project }, storedFormat("design"), target.key, parts);
        const sawOrder = { part: "order", content: JSON.stringify(order) };
        const design = { title, key: target.key };
        scope = designScope(title, target.key);
        // During creation the title can still be the truncated brief. An
        // unknown-name warning here can stop the agent before the first render.
        const job = active.get(agent.id);
        if (job === target && !job.revising) {
          scope += " Creating this artifact. Use the requested title when rendering.";
        } else {
          const notice = await checkName(paseo, root, target.key, title, requested);
          scope += " " + (notice || targetGuide);
        }
        if (request && job && job.receipt !== request)
          scope +=
            "\nThis request was already delivered in this chat. Don’t apply or resolve its pins again. Make only the change the user asks for now. If their message has a newer attachment, first read with that request ID.";
        else if (request && job?.updated)
          scope +=
            "\nCurrent pins. They replace the pins listed in the attachment:\n" +
            pinLines(pins.filter((p) => p.sent === job.receipt)).join("\n");
        const board = boards.find((b) => b.id === id);
        const empty = boards.length === 1 && boards[0].html === null && boards[0].error === null && boards[0].mode !== "component";
        if (id !== undefined && !board)
          throw unknownBoard(id, target.key, title, empty ? [] : boards);
        // An App's source stays readable even when it can't run, so the agent can repair it.
        const app = board?.mode === "component" && "source" in board ? board.source : undefined;
        const content = app ?? board?.html;
        if (board && "unreadable" in board && board.unreadable === true) throw new BoardValidationError(board.error!);
        if (!empty && id && content == null) throw Error();
        if (job) {
          job.inspected = true;
          job.failedScreens.delete(":read");
        }
        if (empty)
          return {
            text: JSON.stringify({
              scope,
              ...design,
              ...deck,
              screens: [],
              next: "New design. Call paseo_artifacts_render without baseRevision for the first screen.",
            }),
          };
        if (!id) {
          await saw(sawOrder);
          return {
            text: JSON.stringify({
              scope,
              ...design,
              ...deck,
              screens: boards.map((b) => ({ id: b.id, title: b.title })),
              ...savedStyle(controls),
            }),
          };
        }
        if (!board || content == null) throw new ChangedDesign();
        const { sourceRevision } = board;
        const bytes = Buffer.byteLength(content);
        const problem = app === undefined ? undefined : board.error;
        const renderBytes = argumentBytes({
          screen: screenSchema.parse({ ...board, title: board.title ?? id }),
          [app === undefined ? "html" : "source"]: content,
          baseRevision: sourceRevision,
        });
        const canRender = renderBytes <= argumentBudget;
        const info = {
          scope,
          design,
          ...deck,
          ...(kind
            ? { position: boards.indexOf(board) + 1, order, notes: board.notes ?? "", width: board.width, height: board.height }
            : {}),
          id,
          mode: board.mode ?? "static",
          file: board.file,
          sourceRevision,
          bytes,
          renderBytes,
          canRender,
          advice: !content
            ? `This App’s file is empty, so there is nothing to patch. Render the whole App with ${toolName}, this screen ID and sourceRevision as baseRevision.`
            : canRender ? "Use paseo_artifacts_patch for edits." : sizeAdvice,
          ...(problem ? { problem } : {}),
          ...(runs(board.mode) ? {} : savedStyle(controls)),
        };
        const page = { part: "screen " + id, content };
        if (app !== undefined && element)
          throw new BoardValidationError("An App has no HTML elements. Read it with find and exact source text.");
        // Throws on an unknown element, and that reply shows no notes or order.
        const range = element ? elementRange(content, element) : undefined;
        if (kind) await saw(sawOrder, { part: "notes " + id, content: board.notes ?? "" });
        if (range) {
          const { startOffset, endOffset } = range;
          await saw({ ...page, ranges: [[startOffset, endOffset]] });
          return {
            text: JSON.stringify({ ...info, outerHTML: content.slice(startOffset, endOffset) }),
          };
        }
        if (find) {
          const found = excerpts(content, find);
          await saw({ ...page, ranges: excerptRanges(content, find) });
          return { text: JSON.stringify({ ...info, ...found }) };
        }
        if (summary) return { text: JSON.stringify(info) };
        await saw(page);
        // Keep the verified identity and revision authoritative over loose manifest fields.
        return { text: JSON.stringify({ ...board, ...info }) };
      } catch (error) {
        const text =
          error instanceof BoardValidationError || error instanceof NewerArtifacts || error instanceof StaleAsk
            ? error.message
            : "Check the screen ID and HTML. For feedback include the attached request ID on the first read.";
        const message = scope ? scope + " " + text : text;
        if (error instanceof DesignMismatch) {
          // Even a plain follow-up must block retries against the attached copy this turn.
          const job = forRender(agent);
          if (job) {
            job.inspected = true;
            job.wrongDesign = message;
          }
          return { isError: true, text: message };
        }
        active.get(agent.id)?.failedScreens.set(":read", message);
        return { isError: true, text: message };
      }
    },
  });
  const patchToolInput = patchInput.extend({
    summary: summaryField,
    ops: z.union([patchInput.shape.ops, z.array(slideChange).length(1)]),
  });
  const renderInput = z.object({
    summary: summaryField,
    html: z
      .string()
      .max(argumentBudget, sizeAdvice)
      .describe(
        "Complete HTML for a new screen or small rewrite. Use paseo_artifacts_patch for edits.",
      )
      .optional(),
    source: z
      .string()
      .max(argumentBudget, sizeAdvice)
      .optional()
      .describe("Complete TSX source of an App, instead of html. Requires screen.mode component. The default export is a component that imports only from react, recharts and artifacts."),
    controls: controlsSchema
      .optional()
      .describe(
        "Leave out. Only older chats send it.",
      ),
    baseRevision: z
      .string()
      .optional()
      .describe(
        "Required for replacement. Copy sourceRevision from paseo_artifacts_read. Omit for new screens.",
      ),
    // Agents sometimes put source in here and then believe the refusal is about something else.
    screen: renderScreen
      .extend({ source: z.string().max(argumentBudget, sizeAdvice).optional().describe("Leave out. source goes beside screen.") })
      .optional(),
    title: z.string().trim().min(1).max(64).describe("Short design name, not the brief").optional(),
  });
  // Exactly one of html and source, matching the screen's mode.
  function screenContent({ html, screen, source = screen?.source, controls }: z.infer<typeof renderInput>) {
    if (html !== undefined && source === undefined && screen?.mode !== "component") return html;
    if (html !== undefined || source === undefined || screen?.mode !== "component")
      throw new BoardValidationError(
        "Send html for a screen, or source with screen.mode component for an App. Never both.",
      );
    if (controls)
      throw new BoardValidationError("Apps don't use controls. Leave them out.");
    return source;
  }
  async function saveBoard(
    input: z.infer<typeof renderInput> | z.infer<typeof patchToolInput>,
    { agent, paseo, signal }: AgentToolContext,
  ) {
    const { baseRevision } = input;
    const { title, screen, controls } = "ops" in input ? {} : input;
    const id = "ops" in input ? input.id : screen?.id;
    const job = forRender(agent);
    if (!job) return { isError: true, text: "Nothing was saved. No design is attached to this chat. For a new design use paseo_artifacts_create. To change one, use paseo_artifacts_revise." };
    if (job.wrongDesign) return { isError: true, text: job.wrongDesign };
    if (job.workspaceId !== agent.workspaceId || agent.background || !job.working || job.writing) {
      job.error = job.writing
        ? "Another render is saving. Retry the missed screen after it finishes."
        : "Render refused. Return to the original workspace and try again.";
      return { isError: true, text: job.error };
    }
    job.writing = true;
    let patchRoot: string | undefined;
    let failed = id ?? unnamed;
    try {
      const { root, project, workspace } = await resolveWorkspace(paseo, job.workspaceId);
      if (rootId(root) !== job.rootId || signal?.aborted || !job.working)
        throw new Error("Workspace or turn changed.");
      if ("ops" in input) patchRoot = root;
      if (argumentBytes(input) > argumentBudget) throw new BoardValidationError(sizeAdvice);
      requireReference(job);
      // After the first save the title is a check, never a rename. Another name means another design.
      const current = await ownTitle(root, job.key);
      const rename = !!title && current !== undefined && job.untitled === current;
      if (current !== undefined && title && !rename && title.toLowerCase() !== current.toLowerCase())
        return {
          isError: true,
          text: `Nothing was saved. This tool only adds to ${JSON.stringify(current)}. For a separate new design use paseo_artifacts_create. To add this screen to ${JSON.stringify(current)}, omit title.`,
        };
      // The model supplies a hint, never a destination. Both HTML and slide
      // metadata writes still check the attached key and base revision.
      const notice = "ops" in input && input.design !== job.key
        ? await checkName(paseo, root, job.key, await designTitle(root, job.key), input.design)
        : "";
      const location =
        [workspace.current()?.projectDisplayName, workspace.name].filter(Boolean).join(" / ") ||
        "current workspace";
      const saved = (name: string) =>
        designScope(name, job.key) +
        ` Saved to ${JSON.stringify(name)} (${location}). In your reply name this exact design and workspace. ` +
        opensHint(name) +
        " " +
        (notice ? notice + "\n" : "");
      // Both writes check the base revision themselves. This refuses one over content the chat hasn't read.
      const write = <T extends { revision: string }>(changes: Change[], save: () => Promise<T>) =>
        guarded(agent.id, { root, project }, storedFormat("design"), job.key, undefined, changes, () => withSummary(input.summary, save));
      const { boards } = await preview(root, job.key, project);
      const old = boards.find((board) => board.id === id);
      if (!id && current !== undefined && boards.length === 1) failed = boards[0].id;
      // A wrong ID in an edit leaves no screen without its change.
      if ("ops" in input && !old) failed = unnamed;
      if ("ops" in input && "op" in input.ops[0]) {
        const change = input.ops[0];
        const { title: name, revision } = await write(
          [change.op === "notes" ? { op: "notes", screen: input.id, text: change.text } : { op: "move", screen: input.id, to: change.to }],
          () => edit(root, job.key, input.baseRevision, { kind: "slide", board: input.id, change },
            project, { design: job.key, batch: job.batch }),
        );
        screenSaved(job, input.id);
        job.published = true;
        return { text: saved(name) + `Slide saved. deckRevision ${revision}. ${checkTool} takes that one too. ${tellRemoved}` };
      }
      const ops = "ops" in input ? patchInput.shape.ops.parse(input.ops) : [];
      // Without a screen a render means the only one there is.
      const target = id ?? boards[0].id;
      const content = "ops" in input ? undefined : screenContent(input);
      const changes: Change[] = "ops" in input
        ? ops.map((op) => ("find" in op ? { op: "replace", screen: target, ...op } : { op: "element", screen: target, ...op }))
        : [{ op: "screen", id: target, title: screen?.title ?? target, notes: screen?.notes, html: content! }];
      const {
        title: savedTitle,
        missing,
        warnings,
        sourceRevision: next,
        revision,
      } = await write(changes, () =>
        publish(
          root,
          job.key,
          "ops" in input ? { ...input, design: job.key, ops } : content!,
          title,
          screen,
          baseRevision,
          project,
          controls,
          job.revising ? job.batch : undefined,
          job.interactiveBoard && job.interactiveBoard === id ? job.agentId : undefined,
          rename,
        ),
      );
      screenSaved(job, target);
      job.published = true;
      if (!title && current === undefined) job.untitled = savedTitle;
      else if (title) job.untitled = undefined;
      return {
        text:
          saved(savedTitle) +
          "sourceRevision " +
          next +
          (missing.length
            ? ". Warning: missing pinned data-art-id values " +
              JSON.stringify(missing) +
              ". Restore these exact IDs on their elements in this turn. Read this board again before rendering."
            : ". Verify the edit and resolve any handled pins.") +
          ` ${checkTool} needs artifact design/${job.key} and artifactRevision ${revision}.` +
          ("ops" in input || baseRevision ? " " + tellRemoved : "") +
          (warnings.length ? " Layout warning: " + warnings.join(" ") : ""),
      };
    } catch (error) {
      let message =
        error instanceof ChangedDesign
          ? "The design changed. For notes or moveSlide use the updated deckRevision. Otherwise read the screen with paseo_artifacts_read, preserve its changes and retry with its current sourceRevision as baseRevision."
          : error instanceof InvalidChanges
          ? readFirst(error, `Read it with ${readName}, by id for a screen and without id for the slide order`)
          : ("ops" in input ? "The patch tool failed for " : "The render tool failed for ") +
            (id ?? "the first artboard") +
            ". " +
            (error instanceof BoardValidationError || error instanceof NewerArtifacts
              ? error.message
              : "Check the design files and workspace write access, then retry.");
      if (patchRoot) {
        const name = await designTitle(patchRoot, job.key).catch(() => undefined);
        if (name) message = designScope(name, job.key) + " " + message;
      }
      // A model may try the attached key after a mismatch. Do not let a
      // same-turn retry (including a full render) bypass the refusal.
      if (error instanceof DesignMismatch) job.wrongDesign = message;
      // Reinsert retries so the latest unresolved write is last in the map.
      job.failedScreens.delete(failed);
      // Keep operation diagnostics in chat. Ask starts a new request, not a replay of stale ops.
      job.failedScreens.set(
        failed,
        error instanceof InvalidChanges || ("ops" in input && error instanceof BoardValidationError && !(error instanceof DesignMismatch))
          ? { edit: failed }
          : message,
      );
      return { isError: true, text: message };
    } finally {
      job.writing = false;
    }
  }
  const render = defineAgentTool({
    name: toolName,
    description: guide,
    input: renderInput,
    execute: saveBoard,
  });
  const patch = defineAgentTool({
    name: patchName,
    description:
      targetGuide +
      " Preferred for EVERY edit to an existing board. First read the element or text you change. A revision alone isn’t enough. Pass design (the exact requested design name or, if unnamed, the attached key), id, baseRevision and ops in order, saved together or not at all. Each op is {element: source data-art-id, outerHTML: complete replacement preserving that id} OR {find: unique exact source snippet, replace: replacement string}. For generated text use find to change the script or data, not the rendered DOM. Preserve unrelated edits. " + tellRemoved + " Re-read before retrying a stale revision. Keep arguments under 101376 JSON bytes. " + slideGuide,
    input: patchToolInput,
    execute: saveBoard,
  });
  server.handle(askDocument, async ({ workspaceId, key, agentId, base, start, end }, { paseo }) => {
    const { root, project } = await resolveWorkspace(paseo, workspaceId);
    const file = await inspectDocument(root, project, key);
    if (base !== file.revision) throw new ChangedDesign();
    const text = file.markdown.replace(/\r\n?/g, "\n");
    if (start > end || end > text.length || end - start > 12000)
      throw Error("Choose a shorter excerpt.");
    const ref = paseo.agents.ref(agentId);
    await ref.refresh();
    if (
      ref.id !== agentId ||
      ref.workspaceId !== workspaceId ||
      ref.archivedAt ||
      ref.current()?.background ||
      ref.status === "error"
    )
      throw Error("Choose an idle chat.");
    requireIdle(ref);
    const request = randomUUID();
    await ensureTools(ref, "document");
    // A document Ask lasts one turn, so the end of another message's turn would end it.
    await requireQuiet(ref);
    await ref.setMetadata({
      [documentRequest]: { workspaceId, agentId, key, rootId: rootId(root), request },
    });
    const line = (i: number) => text.slice(0, i).split("\n").length;
    const label = start === end ? "Whole document" : "Lines " + line(start) + "–" + line(end - 1);
    return {
      id: request,
      identifier: file.title,
      title: file.title + " · " + label,
      subtitle: key,
      url: "paseo-artifacts://document/" + encodeURIComponent(key) + "/" + request,
      resourceType: "document",
      text: [
        "Artifacts document revision. First call paseo_artifacts_read_document with request=" +
          request +
          ".",
        "Use paseo_artifacts_write_document with the SAME request, base set to the returned revision, and complete updated markdown. Preserve unrelated edits. Never write files directly.",
        "File: artifacts/documents/" + key,
        label,
        text.slice(start, end),
      ].join("\n"),
    };
  });
  async function documentTarget(
    paseo: PluginHandlerContext["paseo"],
    agent: PluginHookAgent,
    request: string,
  ) {
    const ref = paseo.agents.ref(agent.id);
    await ref.refresh();
    const target = docTarget.parse(ref.metadata?.[documentRequest]);
    if (
      target.request !== request ||
      target.agentId !== agent.id ||
      target.workspaceId !== agent.workspaceId ||
      ref.workspaceId !== agent.workspaceId ||
      ref.archivedAt ||
      agent.background ||
      ref.metadata?.[selectedFormat] !== "document"
    )
      throw Error();
    const { root, project } = await resolveWorkspace(paseo, target.workspaceId);
    if (rootId(root) !== target.rootId) throw Error();
    return { root, project, key: target.key, ref };
  }
  const readMarkdown = defineAgentTool({
    name: documentRead,
    description:
      "Read the current Markdown and revision for the request ID in the attached Artifacts document revision.",
    input: z.object({ request: z.string().uuid(), id: slugSchema.optional() }),
    async execute({ request, id }, { agent, paseo }) {
      try {
        const scoped = active.get(agent.id);
        if (scoped && sourceFor(scoped)) return await readSource(scoped, request, id, agent, paseo);
        const { root, project, key } = await documentTarget(paseo, agent, request);
        const { revision, markdown } = await inspectDocument(root, project, key);
        await noteRead(agent.id, { root, project }, "document", key, [{ part: "document", content: markdown }]);
        return { text: JSON.stringify({ key, revision, markdown }) };
      } catch {
        return {
          isError: true,
          text: "Check the attachment and file. Prepare a new Ask in Artifacts if needed.",
        };
      }
    },
  });
  const writeTool = defineAgentTool({
    name: documentTool,
    description: writingInstructions,
    input: z.object({
      summary: summaryField,
      markdown: z.string().describe("Complete Markdown document including its # title"),
      request: z.string().uuid().optional().describe("For revisions, the attached request ID"),
      base: z
        .string()
        .optional()
        .describe("For revisions, the exact revision from paseo_artifacts_read_document"),
    }),
    async execute({ markdown, request, base, summary }, { agent, paseo, signal }) {
      if ((request || base) && !sourceFor(active.get(agent.id))) {
        if (!request || !base)
          return {
            isError: true,
            text: "Use the attached request and the base from paseo_artifacts_read_document.",
          };
        try {
          const { root, project, key, ref } = await documentTarget(paseo, agent, request);
          if (signal?.aborted) throw Error();
          await guarded(agent.id, { root, project }, "document", key, base, [{ op: "markdown", markdown }], async () =>
            ({ revision: await withSummary(summary, () => saveDocument(root, project, key, base, markdown, "revision")) }));
          await ref.setMetadata({ [documentRequest]: null }).catch(() => {});
          return {
            text: "Revision saved in Artifacts. Refer to the document by title without linking. " + tellRemoved,
          };
        } catch (e) {
          return {
            isError: true,
            text:
              e instanceof ChangedDesign
                ? "File changed. Call paseo_artifacts_read_document again with the same request, preserve newer edits, then retry with the new revision."
                : e instanceof InvalidChanges
                ? readFirst(e, `Call ${documentRead} with the same request`)
                : e instanceof DocumentError || e instanceof NewerArtifacts
                  ? e.message
                  : "Check the attached request, file and permissions. Prepare a fresh Ask in Artifacts.",
          };
        }
      }
      const job = active.get(agent.id);
      if (!job || job.format !== "document" || !job.working || job.published || job.writing)
        return {
          isError: true,
          text: "For an existing document, choose Ask in Artifacts, call paseo_artifacts_read_document with the attached request, then send that request and the returned revision as base. Otherwise start a new Document brief.",
        };
      job.writing = true;
      try {
        const { root, project } = await resolveWorkspace(paseo, job.workspaceId);
        if (
          job.workspaceId !== agent.workspaceId ||
          agent.background ||
          rootId(root) !== job.rootId ||
          signal?.aborted ||
          !job.working
        )
          throw Error("Workspace or turn changed.");
        const { key, title } = await withSummary(summary, () => writeBriefDocument(job, root, project, markdown, request, base));
        await noteCreated(agent.id, { root, project }, "document", key, sourceRevision(markdown));
        job.documentKey = key;
        jobs.set(jobAt(job.workspaceId, key), job);
        job.published = true;
        job.error = null;
        return {
          text: "Saved. " + opensHint(title),
        };
      } catch (e) {
        job.error =
          e instanceof DocumentError || e instanceof NewerArtifacts
            ? e.message
            : "Couldn’t save the document. Check the workspace, file name and write access, then retry with a new Document brief.";
        return { isError: true, text: job.error };
      } finally {
        job.writing = false;
      }
    },
  });
  async function change(
    paseo: PluginHandlerContext["paseo"],
    workspaceId: string,
    key: string,
    base: string,
    markdown?: string,
    action?: "keep" | "take" | "undo" | "redo",
  ) {
    try {
      const { root, project } = await resolveWorkspace(paseo, workspaceId);
      const revision = await saveDocument(root, project, key, base, markdown, action);
      return { status: "saved", revision } as const;
    } catch (e) {
      if (e instanceof ChangedDesign)
        return {
          status: "conflict",
          message:
            action === "undo" || action === "redo"
              ? "History changed. Review the latest file before trying again."
              : "This document changed while you were editing. Your draft hasn’t been saved.",
        } as const;
      return {
        status: "failed",
        message:
          e instanceof DocumentError || e instanceof NewerArtifacts
            ? e.message
            : "Couldn’t save the document. Check the file, workspace and history permissions, then retry.",
      } as const;
    }
  }
  server.handle(exportDocument, async ({ workspaceId, key, base }, { paseo }) => {
    try {
      const { root } = await resolveWorkspace(paseo, workspaceId);
      return await exportWord(root, key, base);
    } catch (error) {
      return {
        status: "failed" as const,
        message:
          error instanceof DocumentError
            ? error.message
            : "Couldn’t export Word. Check the Markdown file, folder permissions and available space, then retry.",
      };
    }
  });
  server.handle(drawPicture, ({ document, ...picture }) => draw(document, picture));
  server.handle(saveDocumentRpc, ({ workspaceId, key, base, markdown }, { paseo }) =>
    change(paseo, workspaceId, key, base, markdown),
  );
  server.handle(reconcileDocument, (input, { paseo }) =>
    change(
      paseo,
      input.workspaceId,
      input.key,
      input.base,
      "markdown" in input ? input.markdown : undefined,
      input.action,
    ),
  );
  server.handle(readDocument, async ({ workspaceId, key }, { paseo }) => {
    const { root, project } = await resolveWorkspace(paseo, workspaceId);
    const job = jobs.get(jobAt(workspaceId, key));
    if (job && job.rootId !== rootId(root)) throw Error("Workspace changed.");
    await settle(paseo, job);
    const name = job?.documentKey ?? key;
    const file = await inspectDocument(root, project, name).catch((e) => {
      if (job && !job.published && e.code === "ENOENT")
        return { markdown: null, revision: null, title: job.documentTitle ?? "New document" };
      throw e;
    });
    const error = job?.error ?? null;
    return {
      ...file,
      key: name,
      agentId: job?.agentId ?? ("agentId" in file ? file.agentId : undefined),
      error,
      status: error
        ? "failed"
        : job?.working && job.permissions.size
          ? "approval"
          : job?.working && !job.published
            ? "working"
            : "ready",
    } as const;
  });
  const offClose = server.addHook("agent.close.after", async ({ agent }) => {
    equipped.delete(agent.id);
  });
  const offOpen = server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose !== "interactive" || request.background) return;
    equipped.delete(request.agentId);
    if (request.metadata?.[selectedFormat] === "spreadsheet") {
      // withSpreadsheetTools supplies this session's tools after this hook.
      // Only reuse it when the sheet directory and provider support the full set.
      const { tools, disabledTools } = request.capabilities;
      if (
        tools &&
        request.cwd &&
        operations.spreadsheet.tools.every((name) => !disabledTools.includes(name)) &&
        (await operations.spreadsheet.root(request.cwd, false).catch(() => false))
      )
        equipped.set(request.agentId, "spreadsheet");
      return;
    }
    const document = request.metadata?.[selectedFormat] === "document";
    if (
      request.metadata[enabled] !== true ||
      !request.capabilities.tools ||
      request.capabilities.disabledTools.includes(document ? documentTool : toolName)
    )
      return;
    const tools = document
      ? [writeTool, readMarkdown].filter(
          (t) => !request.capabilities.disabledTools.includes(t.name),
        )
      : [render, readTool, resolveTool, patch].filter(
          (tool) => !request.capabilities.disabledTools.includes(tool.name),
        );
    const format = document
      ? "document"
      : request.metadata[selectedFormat] === "slides" || request.metadata[selectedFormat] === "app"
        ? request.metadata[selectedFormat]
        : "design";
    // Decks use design tools, but switching the instructions requires a fresh session.
    const required = operations[storedFormat(format)].tools;
    if (required.every((name) => tools.some((tool) => tool.name === name)))
      equipped.set(request.agentId, format);
    const current = attachedTarget(request.metadata);
    const direction = formatGuidance[format];
    const guidance = document
      ? writingInstructions
      : "This chat is linked to an Artifacts design" +
        (current ? " (" + current.key + ")" : "") +
        ". A new brief attachment selects the new design for subsequent work. " +
        tellRemoved + " " +
        (format === "app" ? "" : drawingInstructions) +
        " Follow the render guide. Never write files directly.";
    const writer = tools.findIndex((tool) => tool.name === (document ? documentTool : toolName));
    // The rest of the render guide is about HTML.
    if (format === "app" && tools[writer])
      tools[writer] = { ...tools[writer], description: tools[writer].description.replace(guide, guide.split("\n")[0]) };
    // Some providers only accept instructions in tool descriptions.
    if (!request.capabilities.appendSystemPrompt) {
      const tool = tools[writer];
      if (tool) tools[writer] = { ...tool, description: tool.description + "\n" + direction };
    }
    return {
      ...request,
      tools: [...request.tools, ...tools],
      ...(request.capabilities.appendSystemPrompt
        ? { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), guidance + "\n" + direction + " Include a summary of what changed (up to 140 characters) on each artifact write."] }
        : {}),
    };
  });
  // Codex MCP requests can be pending even when the snapshot has no attention reason.
  const offRequest = server.addHook("agent.permission.before", async ({ agent, request }) => {
    const requestedTool = [toolName, readTool.name, resolveTool.name, patchName, documentTool].find(
      (name) => request.name === name || request.description?.includes(name),
    );
    // Older Codex requests may omit the tool name. Track those only during an active job.
    const pending = requestedTool
      ? requestedTool === documentTool
        ? active.get(agent.id)
        : forRender(agent)
      : request.name === "CodexMcpElicitation" && !request.description
        ? active.get(agent.id)
        : undefined;
    pending?.permissions.set(request.id, requestedTool ?? toolName);
  });
  const offResolution = server.addHook(
    "agent.permission.after",
    async ({ agent, requestId, resolution }) => {
      const job = active.get(agent.id);
      const tool = job?.permissions.get(requestId);
      if (job?.permissions.delete(requestId) && resolution.behavior === "deny")
        job.error =
          job.format === "document"
            ? "Document write denied. Start a new Document brief to retry."
            : tool === resolveTool.name
              ? "Resolution denied. Reopen the pins to request another revision."
              : tool === readTool.name
                ? "Read denied. Use Ask again or retry in chat."
                : tool === patchName
                  ? "Patch denied. Use Ask again or retry in chat."
                  : "Render request denied. Ask this chat to retry the render.";
    },
  );
  async function endTurn(
    agent: Pick<PluginHookAgent, "id" | "workspaceId" | "metadata">,
    outcome: PluginTurnOutcome,
    paseo: PluginHandlerContext["paseo"],
  ) {
    // A document Ask lasts one turn. Release it even without a write, unless a newer Ask replaced it.
    const asked = docTarget.safeParse(agent.metadata[documentRequest]).data;
    if (asked) {
      const ref = paseo.agents.ref(agent.id);
      await ref
        .refresh()
        .then(() =>
          docTarget.safeParse(ref.metadata?.[documentRequest]).data?.request === asked.request
            ? ref.setMetadata({ [documentRequest]: null })
            : undefined,
        )
        .catch(() => {});
    }
    const current = active.get(agent.id);
    const job = current?.unsent ? undefined : current;
    const request = requestSchema.safeParse(agent.metadata[prepared]).data;
    if (
      request &&
      !sourceFor(job) &&
      !job?.receipt &&
      request.workspaceId === agent.workspaceId &&
      request.agentId === agent.id
    ) {
      try {
        const { root, project } = await resolveWorkspace(paseo, request.workspaceId);
        if (rootId(root) === request.rootId)
          await updatePins(root, request.key, project, {
            kind: "unconfirmed",
            id: request.id,
            pins: request.pins,
          });
      } catch {
        // The prepared design can have disappeared while a different file was active.
        if (job?.key === request.key)
          job.error ??=
            "Couldn’t save the feedback status. Check storage and chat before asking again.";
      }
    }
    if (!job) return;
    job.working = false;
    job.permissions.clear();
    active.delete(agent.id);
    if (job.receipt) {
      try {
        const { root, project } = await resolveWorkspace(paseo, job.workspaceId);
        if (rootId(root) !== job.rootId) throw new ChangedDesign();
        await updatePins(root, job.key, project, {
          kind: "end",
          id: job.receipt,
          published: job.published,
        });
      } catch {
        job.error =
          "Couldn’t save feedback status. Check storage, then reopen any unresolved pins.";
      }
    }
    // A failed read only told the agent; it can't undo work the turn saved.
    if (outcome.kind === "completed" && job.published) job.failedScreens.delete(":read");
    // Generating tracks the creating turn, even when its last write failed.
    // A later save can also finish a creation interrupted by a plugin reload.
    if (storedFormat(job.format ?? "design") === "design" && (!job.revising || job.published)) {
      try {
        const { root, project } = await resolveWorkspace(paseo, job.workspaceId);
        if (rootId(root) === job.rootId) await finishGeneration(root, job.key, project);
      } catch {
        job.error =
          "Couldn’t confirm generation finished. Check the files and chat before retrying.";
      }
    }
    if (outcome.kind !== "completed" && !job.failedScreens.size)
      job.error ??=
        job.format === "document"
          ? job.published
            ? "The document was saved before the agent stopped. Check the chat."
            : "Generation stopped or failed. Check the chat and start a new Document brief to retry."
          : "Generation stopped or failed. Check the chat and ask it to retry.";
    else if (!job.published && !(job.revising && job.inspected) && !job.failedScreens.size)
      job.error ??=
        job.format === "document"
          ? "The agent did not write a document. Check tool access and start a new Document brief."
          : "The agent finished without rendering. Check that Paseo tools are enabled and try again.";
  }
  const offStart = server.addHook("agent.turn.before", async ({ agent }) => {
    const job = active.get(agent.id);
    if (job) job.startBy = undefined;
  });
  const offTurn = server.addHook("agent.turn.after", ({ agent, outcome }, { paseo }) =>
    serialize("agent-turn", agent.id, () => endTurn(agent, outcome, paseo)),
  );
  // agent.turn.after can be missed (e.g. across a plugin reload). Reads check the agent's
  // real state, so a finished, closed or archived chat never stays "working".
  async function settle(paseo: PluginHandlerContext["paseo"], job: Job | undefined) {
    if (!job?.working || job.delivering || active.get(job.agentId) !== job) return;
    const { startBy } = job;
    const agent = paseo.agents.ref(job.agentId);
    // Before the chat's own state, which would be older than a turn that starts in between.
    // A failed lookup says nothing about the brief, so it counts as still waiting.
    const brief = startBy !== undefined && job.messageId
      ? await inQueue(agent, job.messageId).catch(() => ({ held: false }))
      : undefined;
    let found;
    try {
      found = await agent.refresh();
    } catch {
      return; // Unknown state: keep showing progress rather than guess.
    }
    const gone = !found || !!agent.archivedAt || agent.status === "closed";
    const ended = agent.status === "idle" || agent.status === "error";
    if (agent.status === "running" || agent.activeTurn) job.startBy = undefined;
    if (!gone && (!ended || agent.activeTurn || agent.current()?.nextTurnPending)) return;
    // Paseo is still handing over the brief, and loads a closed chat for it.
    const hung = startBy !== undefined && Date.now() >= startBy - startLimit + hangLimit;
    if (brief && !brief.held && found && !agent.archivedAt && !hung) return;
    if (!gone && !brief && startBy !== undefined && Date.now() < startBy) return;
    await serialize("agent-turn", job.agentId, async () => {
      if (active.get(job.agentId) !== job) return;
      const outcome: PluginTurnOutcome = gone
        ? { kind: "canceled", reason: "The chat closed." }
        : brief
        ? { kind: "canceled", reason: "The agent didn’t take the brief." }
        : agent.status === "error"
          ? { kind: "failed", error: { message: "The agent reported an error." } }
          : { kind: "completed" };
      const current = agent.current();
      await endTurn(
        {
          id: job.agentId,
          workspaceId: current?.workspaceId ?? job.workspaceId,
          metadata: current?.metadata ?? {},
        },
        outcome,
        paseo,
      );
    });
  }

  server.handle(createArtifact, async (input, context) => {
    const until = Date.now() + answerLimit;
    const made: { workspaceId?: string } = {};
    const run = () =>
      create(input, context, made, until).catch((error) => {
        // Once there is a new workspace, the reply has to name it.
        if (!(error instanceof Refusal) && !made.workspaceId) throw error;
        const reason = error instanceof Refusal
          ? error.message
          : "Couldn’t start this artifact in its new workspace. Check the agent connection, then retry.";
        return { status: "failed" as const, reason };
      });
    const key = input.newWorkspace?.key ?? input.key;
    if (!key) return run();
    return { ...(await serialize("create", key, run)), ...made };
  });
  async function create(
    input: z.infer<typeof createArtifact.input>,
    { paseo }: PluginHandlerContext,
    made: { workspaceId?: string },
    until: number,
  ) {
    const { newWorkspace, agentId, brief, model: selection, format = "design" } = input;
    // Names this exact request, so its chat and message are made once. An edited one gets its own.
    const asked = newWorkspace ?? (input.key && [input.workspaceId, agentId, input.key]);
    const messageId = asked &&
      createHash("sha256").update(JSON.stringify([asked, brief, format, selection, input.start])).digest("hex");
    const operation = operations[storedFormat(format)];
    if (agentId && starting.has(agentId))
      throw new Error("Already starting an artifact in this chat.");
    if (agentId) starting.add(agentId);
    try {
      let place: { root: string; project: string; workspace?: WorkspaceHandle } = newWorkspace
        ? await resolveProject(paseo, newWorkspace.project)
        : await resolveWorkspace(paseo, input.workspaceId!).catch(() => {
            throw new Refusal(workspaceGone);
          });
      const scope = await prepareSource(paseo, input.start, format);
      const line = brief.replace(/\s+/g, " ");
      const title = line.length > 64 ? line.slice(0, 63).trimEnd() + "…" : line;
      const existing = agentId ? paseo.agents.ref(agentId) : null;
      let begun: z.infer<typeof briefsSchema>[number] | undefined;
      // Follows from the artifact too: Paseo delivers an ID once, and a new artifact needs its own brief.
      const sentAs = (key: string) => createHash("sha256").update(messageId + key).digest("hex");
      const copied = async (key: string, artifactId: string) =>
        version(await workingFiles({ root: place.root, project: place.project, type: storedFormat(format), key, artifactId }));
      // Saved board data isn't part of the revision. Only designs have it.
      const copiedData = async (key: string) =>
        storedFormat(format) === "design" ? dataRevision(await readState(await folder(place.root, key))) : undefined;
      const intact = async ({ key, copy }: NonNullable<typeof begun>) => {
        try {
          if (scope?.start.mode === "copy") return !!copy && !!(await copied(key, copy.id));
          // A new document has no file until the agent writes it.
          if (format !== "document") await stat(join(await operation.root(place.root, false), key));
          return true;
        } catch (error) {
          if (error instanceof ChangedDesign || (error as NodeJS.ErrnoException).code === "ENOENT") return false;
          throw error;
        }
      };
      // What an earlier try of this request made, if its brief arrived. Otherwise this one continues
      // with that artifact, or with a new one when a restart removed it.
      const earlier = async (agent: AgentHandle) => {
        begun = messageId
          ? briefsSchema.parse(agent.metadata?.[briefs]).find((sent) => sent.id === messageId)
          : undefined;
        if (!begun) return;
        const { key } = begun;
        const done = { status: "created" as const, key, agentId: agent.id };
        const usable = await intact(begun);
        if (usable && active.get(agent.id)?.key === key) return done;
        const left = await takeBack(agent, sentAs(key));
        if (!usable) begun = undefined;
        else if (left !== "none") return done;
      };
      if (existing) {
        await existing.refresh();
        if (
          existing.workspaceId !== input.workspaceId ||
          existing.archivedAt ||
          existing.current()?.background
        )
          throw new Refusal("Choose an interactive chat in this workspace, then retry.");
        const done = await earlier(existing);
        if (done) return done;
        if (existing.activeTurn || existing.status === "running" || active.has(existing.id))
          throw new Refusal(busy);
      }
      let agent = existing;
      if (!agent) {
        const models = await artifactModels(paseo, place.root, format);
        const model = models.find(
          (m) => m.provider === selection?.provider && m.id === selection.id,
        );
        if (!model)
          throw new Refusal("That model isn’t available with Artifacts tools. Choose another model, then retry.");
        const { modeId, thinkingOptionId } = briefChoice(model, selection);
        if (!modeId && unrestrictedDefault(model))
          throw new Error("Choose a permission mode for this provider.");
        // A changed catalog must not silently alter permissions between display and submit.
        if (
          (selection?.modeId && selection.modeId !== modeId) ||
          (selection?.thinkingOptionId && selection.thinkingOptionId !== thinkingOptionId)
        )
          throw new Error(
            "The available controls changed. Check effort and permission mode, then retry.",
          );
        // Nothing above this line may depend on the workspace: a refused request makes none.
        if (newWorkspace) {
          const name = scope?.start.mode === "copy" ? scope.title : title;
          const opened = await openNewWorkspace(paseo, newWorkspace, place.root, name);
          if (!opened) return { status: "failed" as const, reason: workspaceGone, archived: true };
          place = opened;
          made.workspaceId = opened.workspace.id;
        }
        await operation.root(place.root, true);
        const options = {
          title: formats[format] + " assistant",
          config: { provider: model.provider + "/" + model.id, modeId, thinkingOptionId },
          metadata: { [enabled]: true, [selectedFormat]: format },
        };
        agent = await (messageId
          ? openNewChat(place.workspace!, messageId, options)
          : place.workspace!.agents.create(options)
        ).catch(() => {
          throw new Refusal(unavailable(model.provider));
        });
        // A repeated request picks up where the first one stopped.
        const done = await earlier(agent);
        if (done) return done;
      }
      const { root, project } = place;
      const workspaceId = made.workspaceId ?? input.workspaceId!;
      const previous = existing?.metadata?.[linked];
      const before = existing?.metadata?.[attached];
      const opened = { [enabled]: existing?.metadata?.[enabled] ?? null, [selectedFormat]: existing?.metadata?.[selectedFormat] ?? null };
      const sent = briefsSchema.parse(agent.metadata?.[briefs]).filter(({ id }) => id !== messageId);
      const key = begun?.key ?? (scope?.start.mode === "copy"
        ? await forkSource(paseo, scope, { root, project })
        : await operation.initialize(root, title, project, agent.id, format === "slides" ? "deck" : undefined));
      if (scope && begun?.copy) scope.copyId = begun.copy.id;
      const copy = begun?.copy ?? (scope?.copyId ? { id: scope.copyId, revision: await copied(key, scope.copyId), data: await copiedData(key) } : undefined);
      const target = { format: storedFormat(format), agentId: agent.id, workspaceId, key, rootId: rootId(root) };
      const job = startJob(target, false);
      job.delivering = job.unsent = true;
      rememberBrief(root, key, brief, agent, scope?.start.mode === "reference" ? scope.origin : undefined);
      if (format === "document") job.documentTitle = title;
      try {
        await agent.setMetadata({
          [enabled]: true,
          [selectedFormat]: format,
          [linked]: target,
          [attached]: target,
          ...(messageId && { [briefs]: [...sent, { id: messageId, key, ...(copy && { copy }) }].slice(-10) }),
        });
        if (existing) {
          await ensureTools(existing, format);
          // A message on its way runs first, and the end of its turn would end this job.
          await requireQuiet(existing);
        }
        const context = briefContext(key, format);
        context.text = sourceInstructions(job, scope, format, context.text);
        if (format === "spreadsheet") touch(agent, key);
        job.unsent = false;
        job.startBy = Date.now() + startLimit;
        job.messageId = messageId && sentAs(key);
        await agent.send(brief, {
          messageId: job.messageId,
          activeTurnBehavior: "queue",
          attachments: [context],
        });
        if (job.messageId) await handedOver(agent, job.messageId, until);
        job.delivering = false;
      } catch (error) {
        const sentId = job.unsent ? undefined : job.messageId;
        const left = sentId && (await takeBack(agent, sentId).catch(() => "unknown"));
        const reason = error instanceof Refusal ? busy : await sendFailure(agent, selection?.provider, !!existing);
        const failed = agent.status === "error" || agent.status === "closed";
        if (left === "delivering" || (left === "arrived" && !failed)) {
          // Only the reply was lost. Sending again would start a second turn.
          job.startBy = Date.now() + startLimit;
          job.delivering = false;
          return { status: "created" as const, key, agentId: agent.id };
        }
        job.working = false;
        stopWorking(agent.id);
        job.error = reason;
        active.delete(agent.id);
        jobs.delete(jobAt(workspaceId, key));
        // Paseo is stopping and may deliver the brief when it's back. Retry finds out.
        if (left === "unknown") return { status: "failed" as const, reason };
        // The brief never arrived: remove only what this request made and relink the chat.
        if (copy) {
          // A brief stored without its data's hash counts as having had none, so any data stays.
          const data = copy.data ?? (target.format === "design" ? dataRevision(null) : undefined);
          try {
            // The ticket comes first, so it refuses anything saved after these checks.
            const ticket = await prepareDelete({ root, project, type: target.format, key, artifactId: copy.id });
            if ((await copied(key, copy.id)) === copy.revision && (await copiedData(key)) === data)
              await confirmDelete(ticket, true, async () => true);
          } catch {} // Whatever can't be checked or removed stays.
        } else if (target.format === "design")
          await discardInitialized(root, key, project, agent.id).catch(() => false);
        else if (format === "spreadsheet") await discardSpreadsheet(root, key, project).catch(() => false);
        if (previous || before || messageId)
          await agent
            .setMetadata({
              [linked]: previous ?? null,
              [attached]: before ?? null,
              ...(existing && job.unsent && opened),
              ...(messageId && { [briefs]: sent }),
            })
            .catch(() => {});
        // A chat this request started, still without a message, would pile up on each retry.
        // sendFailure refreshed it; an unknown state or any message keeps it.
        const started = !existing && agent.current();
        if (started && !started.lastUserMessageAt && !started.archivedAt)
          await agent.archive().catch(() => {});
        return { status: "failed" as const, reason: job.error };
      }
      return { status: "created" as const, key, agentId: agent.id };
    } finally {
      if (agentId) starting.delete(agentId);
    }
  }

  server.handle(editDesign, async ({ workspaceId, key, revision, edit: action }, { paseo }) => {
    try {
      const { root, project } = await resolveWorkspace(paseo, workspaceId);
      await edit(root, key, revision, action, project);
      return { status: "saved", message: "Saved" } as const;
    } catch (error) {
      if (error instanceof ChangedDesign)
        return {
          status: "conflict",
          message:
            action.kind === "undo" || action.kind === "redo"
              ? "History stopped at a newer disk or agent change. Keep the current file and start a new edit."
              : "The design changed while you were editing. Review it before choosing a version.",
        } as const;
      return {
        status: "failed",
        message: error instanceof NewerArtifacts
          ? error.message
          : "Couldn’t save. Check the board, workspace and revision store permissions, then retry.",
      } as const;
    }
  });
  server.handle(reposition, async ({ workspaceId, key, id, revision, x, y }, { paseo }) => {
    const { root, project } = await resolveWorkspace(paseo, workspaceId);
    await moveBoard(root, key, id, revision, { x, y }, project);
    return { saved: true };
  });
  server.handle(readDesign, async ({ workspaceId, key }, { paseo }) => {
    const { root, project } = await resolveWorkspace(paseo, workspaceId);
    const job = jobs.get(jobAt(workspaceId, key));
    await settle(paseo, job);
    const failure = job?.error ?? (job && [...job.failedScreens.values()].at(-1));
    const {
      kind,
      boards,
      revision,
      title,
      controls,
      undo,
      redo,
      pins,
      owner,
      undoAgent,
      redoAgent,
      generating,
      changeSource,
    } = await preview(root, key, project).catch((error) => {
      if (failure)
        return {
          kind: undefined,
          boards: [],
          revision: "",
          title: null,
          controls: null,
          undo: false,
          redo: false,
          pins: [],
          generating: false,
          changeSource: "disk" as const,
          owner: undefined,
          undoAgent: false,
          redoAgent: false,
        };
      throw error;
    });
    const interrupted = !job && generating;
    const saved = boards.filter((b) => b.html || b.error || b.mode === "component");
    const notice = failure && typeof failure !== "string"
      ? editNotice(failure.edit, kind === "deck", saved)
      : failure;
    const error =
      notice ??
      (!interrupted && !job?.working && !saved.length
        ? "No artboard was saved. Submit the brief again."
        : null);
    return {
      kind,
      boards,
      pins,
      owner,
      undoAgent,
      redoAgent,
      controls,
      undo,
      redo,
      changeSource,
      generationAgentId: interrupted ? owner : job?.working ? job.agentId : undefined,
      revising: job?.revising ?? false,
      revision,
      title,
      error,
      status: interrupted
        ? "interrupted"
        : job?.working && job.permissions.size
          ? "approval"
          : error
            ? "failed"
            : job?.working
              ? "working"
              : "ready",
    } as const;
  });
  return () => {
    offRequest();
    offResolution();
    offStart();
    offTurn();
    offOpen();
    offClose();
  };
}
