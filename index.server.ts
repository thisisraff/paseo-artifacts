import { basename } from "node:path";
import { registerSlideExport } from "./server/slide-export";
import { registerSheetImport } from "./server/spreadsheet-upload";
import { registerLibrary } from "./server/library-rpc";
import { registerAppRuntime } from "./server/app-runtime";
import { listGallery } from "./shared/gallery";
import { browse, archiveCards } from "./server/gallery-marks";
import { imagePart } from "./server/images";
import { readImage } from "./shared/images";
import { readBoard } from "./server/read-board";
import { viewBoard } from "./shared/board-view";
import { registerBoardData } from "./server/board-data";
import { jobAt, registerCreation, type Job, type Jobs } from "./server/creation";
import { withSubmissionTools } from "./server/submission";
import { consent } from "./server/consent";
import { creating } from "./shared/settings";
import { registerSpreadsheets, withSpreadsheetTools } from "./server/spreadsheet-tools";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { operations } from "./server/formats";
import { storageKeys } from "./shared/library";
import { archive, archived } from "./server/revisions";
import { listArchived, listArtifacts } from "./shared/library";

export default function contribute(server: PluginServerContext) {
  // The archive event carries only the custom title, which may be null for a
  // named branch. Remember the display name while the workspace is still live.
  const workspaceNames = new Map<string, string>();
  server.handle(listGallery, async ({ workspaceId }, { paseo }) => {
    const workspace = paseo.workspaces.ref(workspaceId);
    if (!(await workspace.refresh()) || !workspace.directory || workspace.current()?.archivingAt)
      throw new Error("Workspace unavailable.");
    if (workspace.name) workspaceNames.set(workspaceId, workspace.name);
    return browse(workspace.directory, workspace.projectId ?? undefined);
  });
  server.handle(listArtifacts, async ({ workspaceId }, { paseo }) => {
    const workspace = paseo.workspaces.ref(workspaceId);
    if (!(await workspace.refresh()) || !workspace.directory) {
      throw new Error("Workspace unavailable.");
    }
    const items = [];
    for (const format of storageKeys)
      items.push(...(await operations[format].list(workspace.directory)));
    return items;
  });
  // The name is the picture's own hash, so only someone who has a page with it can ask for it.
  server.handle(readImage, ({ image, offset }) => imagePart(image, offset));
  server.handle(viewBoard, async ({ workspaceId, key, index, comments }, { paseo }) => {
    const workspace = paseo.workspaces.ref(workspaceId);
    if (!(await workspace.refresh()) || !workspace.directory || workspace.current()?.archivingAt)
      throw Error("Workspace unavailable.");
    const view = await readBoard(workspace.directory, key, index, comments);
    const job = jobs.get(jobAt(workspaceId, key));
    if (view.comments && job?.working)
      return { ...view, comments: { ...view.comments, status: "working" as const, generationAgentId: job.agentId } };
    return view;
  });
  registerBoardData(server);
  const active = new Map<string, Job>();
  const jobs: Jobs = new Map();
  const permission = consent(server.registerSettings(creating));
  const dispose = registerCreation(withSubmissionTools(withSpreadsheetTools(server, permission, active), permission, active, jobs), active, jobs);
  registerSpreadsheets(server);
  const off = server.addHook("workspace.archive.after", async ({ workspace }) => {
    // Paseo 0.22 sends null for a workspace without a project, which the 0.21 types don't have.
    if (workspace.projectId === null) return;
    const name = workspace.name?.trim() || workspaceNames.get(workspace.id) || basename(workspace.cwd);
    workspaceNames.delete(workspace.id);
    await archive(workspace.projectId, workspace.cwd, name);
  });
  server.handle(listArchived, async ({ includeWarnings }) => {
    const warnings = new Set<string>();
    const warn = (message: string) => warnings.add(message);
    const items = await archiveCards(await archived(undefined, warn), warn);
    return includeWarnings ? { items, warnings: [...warnings] } : items;
  });
  registerLibrary(server);
  registerAppRuntime(server);
  const disposeExports = registerSlideExport(server);
  const disposeImports = registerSheetImport(server);
  return () => {
    disposeExports();
    disposeImports();
    off();
    dispose();
  };
}
