import { runs } from "../shared/design";
import { realpath } from "node:fs/promises";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { designFile } from "./storage-format";
import { ChangedDesign, folder, sourceRevision } from "./files";
import { keptState, readState } from "./board-data";
import { workingFiles, type Source } from "./library";
import { recover, previewHistory, version, type Files } from "./revisions";
import { appPoster, cachedPoster, neverWorked, staticRevisionPoster } from "./posters";
import { changeSummary } from "./change-summary";
import { documentSnapshot } from "./restore-document";
import { spreadsheetMarkdown } from "./spreadsheet";

function explanation(entry?: { kind: string; summary?: string }) {
  if (!entry) return "Current workspace file";
  return (
    entry.summary ??
    changeSummary(entry.kind) ??
    (entry.kind === "create" ? "Created artifact" : "Updated by agent")
  );
}

export async function quickLook(source: Source, previous: boolean, board = 0) {
  const item = "archive" in source ? source.archive : source;
  const workspace = "archive" in source ? source.archive.workspace : sourceRevision(source.root);
  const history = await previewHistory(item.project, item.artifactId, workspace);
  let current: Files;
  if ("archive" in source) {
    if (!history) throw new ChangedDesign();
    current = await recover(item.project, source.archive);
  } else current = await workingFiles(source);
  const entries = history?.entries ?? [];
  const head = entries.at(-1);
  const outside = head && head.after !== version(current);
  // Generation completion and pin delivery aren't new artwork. Ignore the
  // empty design or sheet scaffold and keep an agent's batched screen edits together.
  // An imported sheet is also created, but with content.
  const created = item.type === "spreadsheet" && entries.find((e) => e.kind === "create");
  const scaffold =
    created && Object.entries(await history!.files(created.after)).every(([name, value]) => name === "spreadsheet.json" || !value);
  const changes = entries.filter(
    (e) =>
      !["agent-feedback", "feedback"].includes(e.kind) &&
      !((item.type === "design" || scaffold) && e.kind === "create"),
  );
  const latest = changes.at(-1);
  const prior = outside
    ? latest
    : changes.findLast(
        (e) =>
          e !== latest && e.after !== latest?.after && (!latest?.batch || latest.batch !== e.batch),
      );
  const entry = previous ? prior : outside ? undefined : latest;
  if (previous && !prior) throw new ChangedDesign();
  const files = previous ? await history!.files(prior!.after) : current;
  const result = {
    summary: !previous && outside ? "Edited outside Artifacts" : explanation(entry),
    compare: !!prior,
    at: entry ? Date.parse(entry.at) : undefined,
    chat: history?.chat,
    owner: history?.agent,
    markdown: undefined as string | undefined,
    labels: undefined as string[] | undefined,
    capture: null as Awaited<ReturnType<typeof appPoster>>,
  };
  if (item.type === "document") return { ...result, markdown: documentSnapshot(files).markdown };
  if (item.type === "spreadsheet") return { ...result, markdown: spreadsheetMarkdown(files) };
  const design = designFile.read(files["design.json"]!);
  const selected = design.boards[board];
  result.owner = design.owner;
  result.labels = design.boards.map((b) => b.title ?? b.id);
  const key = "archive" in source ? history?.key : source.key;
  const root =
    "archive" in source ? history?.posterRoot : sourceRevision(await realpath(source.root));
  const html = selected && files[selected.file];
  const data = async () =>
    "archive" in source
      ? keptState(source.archive)
      : readState(await folder(source.root, source.key));
  // An App with an empty file is broken, not missing.
  if (root && key && typeof html === "string" && (html || selected.mode === "component")) {
    result.capture =
      selected.mode === "component" && !previous
        ? ((await appPoster(root, key, selected.id, html, data)) ?? (await neverWorked(root, key, selected.id, html)))
        : runs(selected.mode)
        ? await cachedPoster(root, key, selected.id, html, previous ? undefined : data)
        : await staticRevisionPoster(root, key, selected.id, {
            html,
            width: selected.width,
            height: selected.height,
          }).catch(() => null);
  }
  return result;
}

// Only public snapshots, never send, resume or create an agent from a preview.
export async function linkedChat(
  paseo: PluginHandlerContext["paseo"],
  source: Source,
  owner?: string,
  chat?: string,
): Promise<{ agent?: string; agentId?: string; reason?: string }> {
  const unavailable = {
    agent: chat,
    reason: owner ? "Original agent unavailable" : "No linked agent",
  };
  if (!owner || "archive" in source) return unavailable;
  try {
    const ref = paseo.agents.ref(owner);
    if (
      !(await ref.refresh()) ||
      ref.archivedAt ||
      ref.status === "error"
    )
      return unavailable;
    const snap = ref.current();
    if (
      !snap ||
      snap.background ||
      !("workspaceId" in source) ||
      ref.workspaceId !== source.workspaceId
    )
      return unavailable;
    return { agent: [snap.provider, snap.title].filter(Boolean).join(" · "), agentId: owner };
  } catch {
    return unavailable;
  }
}
