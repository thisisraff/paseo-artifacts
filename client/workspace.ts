import type { Card, GalleryItem } from "../shared/gallery";
import { documentName, documentRequest } from "../shared/document";
import { formatSchema, type Format } from "../shared/library";
import { anchor } from "../shared/feedback";
import { editSchema } from "../shared/edit";
import { useAgents, usePaseo, type PluginWorkspaceLayout, type PluginWorkspaceLayoutState } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { artifactsIcon } from "../shared/icon";

const key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,95}$/);
const params = z
  .strictObject({
    design: key.optional(),
    document: documentName.optional(),
    spreadsheet: key.optional(),
    chat: z.string().min(1).optional(),
  })
  // Paseo launches the workspace panel from + with empty params.
  .refine((p) => [p.design, p.document, p.spreadsheet].filter(Boolean).length <= 1);

// Only the live picker list supplies rows. A concurrent rename or removal
// can leave different metadata in the Gallery response.
export function chooserRows(
  files: readonly Pick<GalleryItem, "type" | "key" | "title" | "broken" | "kind">[],
  history: readonly GalleryItem[],
) {
  const id = (file: Pick<GalleryItem, "type" | "key">) => file.type + ":" + file.key;
  const visits = new Map(history.map((item) => [id(item), item]));
  return files
    .filter((file) => !file.broken)
    .map((file) => {
      const visit = visits.get(id(file));
      return { ...file, openedAt: visit?.openedAt, edited: visit?.edited ?? 0 };
    })
    .sort(
      (a, b) =>
        (b.openedAt ?? 0) - (a.openedAt ?? 0) ||
        b.edited - a.edited ||
        a.title.localeCompare(b.title),
    );
}

// Cards mark a damaged archived copy as broken too, so check for an archive first.
export function copySource(card: Card) {
  return card.archive
    ? { archive: card.archive }
    : { workspaceId: card.id, type: card.type, key: card.key, artifactId: card.artifactId! };
}
// A broken live copy has no readable ID, so Delete names it by workspace and key.
export function removalRequest(card: Card) {
  return card.broken && !card.archive
    ? { broken: { workspaceId: card.id, type: card.type, key: card.key } }
    : { source: copySource(card) };
}
// The internal key means nothing to a person. The title names the copy.
// Archiving can remove the workspace folder, and Paseo's public workspace list has no archived ones
// to check, so never promise that files remain there.
export function deleteNotice(card: { title: string; archive?: unknown; broken?: boolean }) {
  if (card.broken && !card.archive)
    return `Artifacts can’t read “${card.title}”. Delete removes only the files below from the workspace. Git keeps anything you committed. You can’t undo this here.`;
  return (
    (card.archive
      ? "This removes Artifacts’ archived copy and its history. The workspace folder may be gone, so this may be the last copy. Files committed to Git can still come back."
      : "This removes “" + card.title + "” from the workspace and deletes its history in Artifacts. Git keeps anything you committed.") +
    " Other copies are unaffected. You can’t undo this here."
  );
}
export function deletedNotice(card: { archive?: unknown }) {
  return card.archive
    ? "Archived copy deleted from Artifacts."
    : "Working copy deleted.";
}

export type Target = z.infer<typeof params>;
export function fileTarget(format: Format, key: string, chat?: string): Target {
  return format === "document"
    ? { document: key, chat }
    : format === "spreadsheet"
      ? { spreadsheet: key, chat }
      : { design: key, chat };
}
export type OpenStudio = (workspaceId: string, target: Target) => void;

const link = z.object({
  workspaceId: z.string(),
  agentId: z.string(),
  key: z.string(),
  format: formatSchema.default("design"),
});

export function chatArtifact<T extends { key: string; type: Format; broken?: boolean }>(
  metadata: unknown,
  workspaceId: string,
  agentId: string,
  files: readonly T[],
) {
  const target = link.safeParse(metadata).data;
  if (!target || target.agentId !== agentId || target.workspaceId !== workspaceId) return;
  // Document publication replaces the temporary slug but keeps the unique suffix.
  const suffix =
    target.format === "document" && /^pending-[a-f0-9]{8}\.md$/.test(target.key)
      ? target.key.slice("pending".length)
      : undefined;
  const matches = files.filter(
    (f) =>
      f.type === target.format &&
      !f.broken &&
      (suffix ? f.key !== target.key && f.key.endsWith(suffix) : f.key === target.key),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
// Whether a visible panel already shows this file, so its card in the chat would only repeat it.
export function showing(
  { panes, tabs }: Pick<PluginWorkspaceLayoutState, "panes" | "tabs">,
  format: Format,
  key: string,
) {
  return tabs.some(({ id, panelId, params }) =>
    panelId === "paseo-artifacts/" + panel.id &&
    panes.some((pane) => pane.activeTabId === id) &&
    Object.entries(fileTarget(format, key)).every(([name, value]) => value === undefined || params[name] === value));
}
// The composer's Artifact pill returns to the chat's own artifact; a chat without one gets a brief.
export function pillTarget<T extends { key: string; type: Format; broken?: boolean }>(
  metadata: unknown,
  workspaceId: string,
  agentId: string,
  files: readonly T[],
): Target {
  const file = chatArtifact(metadata, workspaceId, agentId, files);
  return file ? fileTarget(file.type, file.key, agentId) : { chat: agentId };
}

export const panel = {
  id: "artifacts-studio",
  title: "Artifacts",
  icon: artifactsIcon,
  params,
  identity: (_params: Target) => "artifacts",
};

type Layout = {
  subscribe?(listener: () => void): () => void;
  open(...args: Parameters<PluginWorkspaceLayout["open"]>): void;
} & {
  get(): { tabs: readonly { panelId: string }[] };
};
// The 0.21.5 + launcher creates a new tab even for the same identity. Only
// close its fresh, empty instance. Retarget the existing tab with state intact.
export function reuseChooser(
  layout: Pick<Layout, "open"> & {
    subscribe(listener: () => void): () => void;
    get(): { tabs: readonly { id: string; panelId: string; modified: boolean }[] };
    close(id: string): void;
  },
  tab: { id: string; state: unknown },
) {
  if (tab.state !== undefined) return false;
  const tabs = layout.get().tabs.filter((t) => t.panelId === "paseo-artifacts/" + panel.id);
  if (tabs.length < 2 || !tabs.some((t) => t.id === tab.id && !t.modified)) return false;
  // Close can be deferred. A reveal before it completes may target the
  // disposable tab instead, particularly when + was in an earlier pane.
  const removed = () => !layout.get().tabs.some((t) => t.id === tab.id);
  const show = () => {
    if (layout.get().tabs.some((t) => tabs.some((original) => original.id === t.id)))
      openPanel(layout, {});
  };
  layout.close(tab.id);
  if (removed()) show();
  else {
    const unsubscribe = layout.subscribe(() => {
      if (!removed()) return;
      unsubscribe();
      show();
    });
  }
  return true;
}

// The + launcher opens its tab in the clicked pane, which hides a chat there.
export function besideChat(
  layout: {
    get(): { tabs: readonly { id: string; panelId: string; paneId: string | null }[] };
    move(
      id: string,
      placement: { type: "beside" } | { type: "split"; paneId: string; side: "right" },
    ): { paneId: string | null };
  },
  tab: { id: string; state: unknown },
) {
  if (tab.state !== undefined) return;
  const { tabs } = layout.get();
  const hasChat = (pane: string | null) =>
    tabs.some((t) => t.paneId === pane && t.panelId === "paseo/agent");
  const pane = tabs.find((t) => t.id === tab.id)?.paneId;
  if (!pane || !hasChat(pane)) return;
  // "beside" is Paseo's side pane, which can itself hold the only chat or another one.
  if (!hasChat(layout.move(tab.id, { type: "beside" }).paneId)) return;
  try {
    layout.move(tab.id, { type: "split", paneId: pane, side: "right" });
  } catch {
    // Paseo refuses to split a pane nested too deeply. The chooser still works over the chat.
  }
}

export function reveal(layout: Layout, target: Target, hasChats: () => Promise<boolean>) {
  const waiting = () =>
    layout
      .get()
      .tabs.every((t) => ["paseo/new_tab", "paseo/files", "paseo/changes"].includes(t.panelId));
  // On a fresh profile the host restores chat asynchronously. Splitting first
  // would make that restoration target the newly focused right pane.
  if (!target.chat && layout.subscribe && waiting()) {
    let pending = true;
    const cancel = () => {
      if (!pending) return;
      pending = false;
      clearTimeout(timer);
      unsubscribe();
    };
    const finish = () => {
      if (!pending) return;
      cancel();
      // No Artifacts tab existed when we started waiting. A new one (e.g.
      // from +) is a later choice, so don't replace its params on reveal.
      if (hasStudio(layout)) return;
      openPanel(layout, target);
    };
    // A chat can be hidden, or the lookup can fail. Bound the wait in either case.
    const timer = setTimeout(finish, 1200);
    const unsubscribe = layout.subscribe(() => {
      if (!waiting()) finish();
    });
    // Empty workspaces never emit a restored chat tab.
    void hasChats().then(
      (found) => { if (!found) finish(); },
      () => { /* Keep listening for the native tab. */ },
    );
    return cancel;
  }
  openPanel(layout, target);
}
function hasStudio(layout: Layout) {
  return layout.get().tabs.some((t) => t.panelId === "paseo-artifacts/" + panel.id);
}
function openPanel(layout: Layout, target: Target) {
  layout.open(
    { panelId: panel.id, params: params.parse(target) },
    hasStudio(layout) ? { intent: "reveal" } : { intent: "reveal", placement: { type: "beside" } },
  );
}

const view = z.object({ x: z.number(), y: z.number(), zoom: z.number().positive() });
const editing = z.object({
  target: anchor.optional(),
  comment: anchor.extend({ text: z.string(), pin: z.number().optional(), draft: z.string().optional() }).optional(),
  pending: z
    .object({
      revision: z.string(),
      action: editSchema,
      phase: z.enum(["draft", "saving", "conflict", "failed"]),
      message: z.string(),
    })
    .optional(),
});
export type Editing = z.infer<typeof editing>;
const canvas = z.object({
  editing: editing.optional(),
  manual: view.nullable().optional(),
  fitSingle: z.boolean().optional(),
  previewView: view.nullable().optional(),
  history: z.array(z.string()),
  selected: z.string().optional(),
  interactive: z.string().optional(),
  draft: z.object({ id: z.string(), x: z.number(), y: z.number() }).optional(),
  notice: z.string().optional(),
});
export type CanvasState = z.infer<typeof canvas>;
const file = z.object({
  canvas: canvas.optional(),
  chat: z.string().optional(),
  replacement: z.string().min(1).optional(),
});
export function chatForDesign(
  chat: string | undefined,
  replacement: string | undefined,
  data?: { status: string; generationAgentId?: string; owner?: string },
) {
  if (data?.status === "interrupted") return data.generationAgentId ?? data.owner;
  return data?.generationAgentId ?? replacement ?? data?.owner ?? chat;
}
const documentView = z.object({
  replacement: z.string().optional(),
  selection: z
    .object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative() })
    .optional(),
  draft: z.object({ base: z.string(), text: z.string() }).optional(),
  failure: z.object({ status: z.enum(["conflict", "failed"]), message: z.string() }).optional(),
  mode: z.enum(["preview", "source"]),
  preview: z.number().nonnegative(),
  source: z.number().nonnegative(),
});
export type DocumentView = z.infer<typeof documentView>;
export type DocumentPatch =
  Partial<DocumentView> | ((current: DocumentView) => Partial<DocumentView>);

export function changeDocument(current: DocumentView, patch: DocumentPatch): DocumentView {
  const next = { ...current, ...(typeof patch === "function" ? patch(current) : patch) };
  // Paseo validates the entire pane layout as JSON before persisting it.
  for (const field of ["draft", "failure", "selection"] as const)
    if (next[field] === undefined) delete next[field];
  return next;
}

export function afterSave(
  current: DocumentView,
  submitted: NonNullable<DocumentView["draft"]>,
  revision: string,
): Partial<DocumentView> {
  if (current.draft?.base !== submitted.base) return {};
  return {
    failure: undefined,
    draft:
      current.draft.text === submitted.text
        ? undefined
        : { text: current.draft.text, base: revision },
  };
}

// A spreadsheet tab: its sheet, selection and any formula-bar input not yet saved.
const sheetView = z.object({
  sheet: z.string().optional(),
  anchor: z.string().optional(),
  focus: z.string().optional(),
  chat: z.string().optional(),
  replacement: z.string().optional(),
  draft: z
    .object({
      sheet: z.string(),
      cell: z.string(),
      base: z.string(),
      text: z.string().max(32_767),
      failure: z.string().optional(),
    })
    .optional(),
  // A width that didn't save, kept for Retry. null means Fit content.
  resize: z
    .object({
      sheet: z.string(),
      column: z.string(),
      width: z.number().nullable(),
      failure: z.string().optional(),
    })
    .optional(),
});
export type SheetView = z.infer<typeof sheetView>;
export const sessionSchema = z.object({
  documents: z.record(documentName, documentView).default({}),
  briefFormats: z.record(z.string(), formatSchema).default({}),
  files: z.record(key, file).default({}),
  briefs: z.record(z.string(), z.string().max(8000)).default({}),
  sheets: z.record(key, sheetView).default({}),
});
type Session = z.infer<typeof sessionSchema>;
export function changeFile(state: Session, key: string, patch: z.infer<typeof file>): Session {
  // Paseo validates the entire pane layout as JSON before persisting it, so drop undefined fields.
  const next = JSON.parse(JSON.stringify({ ...state.files[key], ...patch }));
  return { ...state, files: { ...state.files, [key]: next } };
}
export function changeSheet(state: Session, file: string, patch: Partial<SheetView>): Session {
  const next = { ...state.sheets[file], ...patch };
  // Paseo validates the entire pane layout as JSON before persisting it.
  for (const field of Object.keys(next) as (keyof SheetView)[])
    if (next[field] === undefined) delete next[field];
  return { ...state, sheets: { ...state.sheets, [file]: next } };
}
export function changeBrief(state: Session, chat: string, text: string): Session {
  const briefs = { ...state.briefs };
  if (text) briefs[chat] = text;
  else delete briefs[chat];
  return { ...state, briefs };
}
// A running chat with a pending Ask on this document is revising it.
export function editsDocument(
  agent: { workspaceId: string; status: string; metadata?: Readonly<Record<string, unknown>> },
  workspaceId: string,
  key: string,
) {
  const request = agent.metadata?.[documentRequest] as { key?: unknown } | null | undefined;
  return agent.workspaceId === workspaceId && agent.status === "running" && request?.key === key;
}
export function documentStatus(s: { busy: boolean; conflict: boolean; draft: boolean; editing: boolean }) {
  if (s.busy) return "Saving…";
  if (s.conflict) return "Conflicted";
  if (s.draft) return "Unsaved";
  return s.editing ? "Agent editing…" : "Saved";
}
// "closed" is a chat Paseo hasn't loaded, such as after a restart. Archived chats aren't listed.
export function canAsk(
  chat: { workspaceId: string; background: boolean; status: string },
  workspaceId: string,
) {
  return chat.workspaceId === workspaceId && !chat.background && chat.status !== "error";
}
// The list fills in gradually, so only the daemon can say a missing chat is really gone.
export async function chatGone(
  paseo: Pick<ReturnType<typeof usePaseo>, "agents">,
  workspaceId: string,
  id: string,
) {
  const chat = paseo.agents.ref(id);
  return !(await chat.refresh()) || !!chat.archivedAt || chat.workspaceId !== workspaceId;
}
// Ask goes to the linked or chosen chat. Once that is gone, a workspace's only chat needs no choice.
export function askChat(
  agents: readonly { id: string }[],
  preferred: string | undefined,
  gone = !preferred,
) {
  return (
    agents.find((a) => a.id === preferred)?.id ??
    (gone && agents.length === 1 ? agents[0]!.id : undefined)
  );
}
export const unsureChat = {
  title: "The original chat isn’t available right now.",
  detail: "Open it in Paseo, then Ask again. Or choose another chat.",
};
export function useAskChat(workspaceId: string, preferred: string | undefined) {
  const paseo = usePaseo();
  const agents = useAgents({ where: (a) => canAsk(a, workspaceId) });
  const missing = !!preferred && !agents.some((a) => a.id === preferred);
  const { data: gone = !preferred } = useQuery({
    queryKey: ["paseo-artifacts", "chat-gone", workspaceId, preferred],
    queryFn: () => chatGone(paseo, workspaceId, preferred!),
    enabled: missing,
    retry: false,
  });
  return { agents, agentId: askChat(agents, preferred, gone), unsure: missing && !gone };
}
export function chatPane(tabs: readonly { id: string; panelId: string; paneId: string | null }[]) {
  const studio = tabs.find((t) => t.panelId === "paseo-artifacts/" + panel.id);
  if (!studio) return;
  return tabs.find(
    (t) =>
      t.paneId &&
      t.paneId !== studio.paneId &&
      (t.panelId === "paseo/new_tab" || t.panelId === "paseo/agent"),
  )?.id;
}

// Native focus reveals the correct chat but can reuse a tab behind Artifacts.
// Only move that chat when the two tabs would hide one another.
export function placeChat(
  layout: {
    get(): {
      panes: readonly { kind: string; id: string }[];
      tabs: readonly {
        panelId: string;
        id: string;
        paneId: string | null;
        params: Readonly<Record<string, string | number | undefined>>;
      }[];
    };
    move(id: string, placement: { type: "pane"; paneId: string }): void;
  },
  agentId: string,
) {
  const { panes, tabs } = layout.get();
  const studio = tabs.find((t) => t.panelId === "paseo-artifacts/" + panel.id);
  const chat = tabs.find((t) => t.panelId === "paseo/agent" && t.params.agentId === agentId);
  const left = panes.find((p) => p.kind === "main" && p.id !== studio?.paneId);
  if (left && studio?.paneId && chat?.paneId === studio.paneId)
    layout.move(chat.id, { type: "pane", paneId: left.id });
}
