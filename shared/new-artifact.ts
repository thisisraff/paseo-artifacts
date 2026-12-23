import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { createArtifact, ModelChoice } from "./creation";
import type { Card } from "./gallery";
import {
  type LibrarySource,
  type StartingPoint,
  displayFormat,
  formatTable,
  formatKeys,
  type Format,
} from "./library";

// `made` is the workspace an earlier try already created. The same key continues in it.
export type NewWorkspace = { project: string; key: string; made?: string };
export type DraftOptions = {
  // Names this artifact until it is created, so a repeated Create sends one brief.
  key?: string;
  project?: string;
  // One of these two says where the artifact goes. Until then Create waits.
  workspaceId?: string;
  newWorkspace?: NewWorkspace;
  agentId?: string;
  choice?: Format;
  restore?: { brief: string; choice?: Format };
  attachment?: { card: Card; mode: StartingPoint["mode"] };
  notice?: string;
};
export type BriefState = DraftOptions & { brief: string };

// No crypto.randomUUID here: Paseo can be open over plain HTTP on a local network.
export const newKey = () =>
  [Date.now(), Math.random(), Math.random()].map((n) => n.toString(36).slice(-11)).join("-");

export function chooseProject(state: BriefState, project: string): BriefState {
  if (state.project === project) return state;
  const { workspaceId: _, newWorkspace: __, agentId: ___, ...kept } = state;
  return { ...kept, project };
}

// The key belongs to this choice. Keep it until the artifact is created, so Retry continues.
export function startIn(state: BriefState, project: string): BriefState {
  if (state.newWorkspace?.project === project && !state.newWorkspace.made) return state;
  return {
    ...state,
    project,
    workspaceId: undefined,
    agentId: undefined,
    newWorkspace: { project, key: newKey() },
  };
}

export function destinations(
  projects: { projectId: string; projectDisplayName: string }[],
  workspaces: { id: string; project: string; name: string }[],
) {
  const open = projects.map(({ projectId, projectDisplayName }) => ({
    id: projectId,
    label: projectDisplayName,
    workspaces: workspaces
      .filter((w) => w.project === projectId)
      .map(({ id, name }) => ({ id, label: name })),
  }));
  // Workspaces arrive with the latest first. Projects without one come last, by name.
  const recent = (id: string) => workspaces.findIndex((w) => w.project === id) >>> 0;
  return open.sort((a, b) => recent(a.id) - recent(b.id) || a.label.localeCompare(b.label));
}

export function retarget(state: BriefState, workspaceId: string, reachable = true): BriefState {
  if (workspaceId === state.workspaceId) return state;
  const { newWorkspace: _, ...kept } = state;
  const next = { ...kept, workspaceId, agentId: undefined };
  return reachable ? next : dropSource(next);
}

export function dropSource(state: BriefState): BriefState {
  if (!state.attachment) return state;
  return {
    ...state,
    attachment: undefined,
    notice: "Source no longer available. Your brief is still here.",
  };
}

export function tryExample(state: BriefState, choice: Format, brief: string): BriefState {
  return {
    ...state,
    restore: state.restore ?? { brief: state.brief, choice: state.choice },
    brief,
    choice,
  };
}
export function restoreDraft(state: BriefState): BriefState {
  return state.restore ? { ...state, ...state.restore, restore: undefined } : state;
}
export function sourceOf(card: Card): LibrarySource {
  if (card.archive) return { archive: card.archive };
  if (!card.artifactId) throw new Error("Unavailable source");
  return { workspaceId: card.id, key: card.key, artifactId: card.artifactId, type: card.type };
}
// What Create is doing, from the three inputs alone.
export function sending({ agentId, newWorkspace }: BriefState, chat?: string) {
  if (agentId) return `Sending to ${chat ?? "your chat"}…`;
  return newWorkspace && !newWorkspace.made ? "Creating your workspace…" : "Starting your chat…";
}
export function output(state: BriefState) {
  return state.attachment?.mode === "copy"
    ? displayFormat(state.attachment.card)
    : suggestFormat(state.brief, state.choice);
}

// Naming one of these says what to make, even when the brief mentions a dashboard or an app.
const otherKinds = [
  "design", "mockup", "mockups", "mock up", "wireframe", "wireframes", "prototype", "screen", "screens",
  "website", "landing page", "poster", "illustration", "draw", "dessine", "maquette",
  ...formatTable.slides.hints,
  "document", "memo", "report", "proposal", "letter", "essay", "article", "guide", "rapport",
  "spreadsheet", "excel", "xlsx", "csv", "tableur",
];

// Auto picks an App when the brief names something that works, such as a dashboard, calculator or
// tracker, and no other kind. Otherwise the type with the most hints wins, and Design without any.
export function suggestFormat(brief: string, choice?: Format): Format {
  if (choice) return choice;
  const words = " " + brief.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ") + " ";
  const found = (hints: readonly string[]) => hints.filter((hint) => words.includes(" " + hint + " "));
  const works = found(formatTable.app.hints);
  // An invoice or budget tracker is rows and totals, unless it wants charts too.
  const rows = works.join() === "tracker" && found(formatTable.spreadsheet.hints).length;
  if (works.length && !rows && !found(otherKinds).length) return "app";
  let best = formatKeys[0],
    score = 0;
  for (const key of formatKeys) {
    if (key === "app") continue;
    const matches = found(formatTable[key].hints).length;
    if (matches > score) {
      score = matches;
      best = key;
    }
  }
  return best;
}

export class DispatchFailure extends Error {
  // Set when a new workspace was made before the failure. Retry continues in it.
  constructor(message: string, public workspaceId?: string) {
    super(message);
  }
}

export async function submitBrief(
  state: BriefState,
  model: ModelChoice | undefined,
  create: (input: RpcInput<typeof createArtifact>) => Promise<RpcOutput<typeof createArtifact>>,
  // Remember a replaced key before its request goes out, so a lost reply can be retried too.
  keep: (next: NewWorkspace) => void = () => {},
) {
  const { key, workspaceId, brief, agentId, attachment } = state;
  const newWorkspace = state.newWorkspace && {
    project: state.newWorkspace.project,
    key: state.newWorkspace.key,
  };
  const format = output(state);
  const send = (destination?: NewWorkspace) => create({
    ...(destination ? { newWorkspace: destination } : { workspaceId, key }),
    brief,
    agentId,
    model: agentId ? undefined : model,
    ...(attachment && { start: { source: sourceOf(attachment.card), mode: attachment.mode } }),
    format,
  });
  let result = await send(newWorkspace);
  if (newWorkspace && result.status === "failed" && result.archived) {
    const next = { ...newWorkspace, key: newKey() };
    keep(next);
    result = await send(next);
  }
  if (result.status === "failed") throw new DispatchFailure(result.reason, result.workspaceId);
  const made = result.workspaceId ?? workspaceId;
  if (!made) throw new Error("The new workspace is missing from the reply.");
  return { ...result, format, workspaceId: made, brief };
}
