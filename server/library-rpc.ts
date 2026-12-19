import { inspectVersion } from "../shared/quick-look";
import { quickLook, linkedChat } from "./quick-look";
import { ChangedDesign, sourceRevision } from "./files";
import { starArtifact, openedArtifact } from "../shared/gallery-marks";
import { setStar, markOpen } from "./gallery-marks";
import { searchGallery } from "../shared/gallery-search";
import { chatTitles } from "./gallery-metadata";
import { searchWorkspace, searchArchives } from "./gallery-search";
import type { PluginServerContext, PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  continueArtifact,
  inspectArchive,
  prepareRemoval,
  removeArtifact,
  restoreArtifact,
  type LibrarySource,
} from "../shared/library";
import { continueIn, readArchive, type Source } from "./library";
import { gallery } from "./gallery";
import { prepareBrokenDelete, prepareDelete, confirmDelete, type Broken } from "./delete";

type Paseo = PluginHandlerContext["paseo"];
async function workspace(paseo: Paseo, id: string) {
  const ref = paseo.workspaces.ref(id);
  if (!(await ref.refresh()) || !ref.directory || !ref.projectId || ref.current()?.archivingAt)
    throw Error("Workspace unavailable.");
  return { root: ref.directory, project: ref.projectId };
}
export async function resolve(paseo: Paseo, input: LibrarySource): Promise<Source> {
  return "archive" in input ? input : { ...input, ...(await workspace(paseo, input.workspaceId)) };
}

// A workspace may have been archived or restored while the confirmation was open.
export async function verifyDeleteTarget(paseo: Paseo, source: Source | Broken) {
  let cursor: string | undefined;
  do {
    const { entries, pageInfo } = await paseo.workspaces.list({ page: { limit: 100, cursor } });
    for (const entry of entries) {
      if ("archive" in source) {
        if (
          entry.projectId === source.archive.project &&
          sourceRevision(entry.workspaceDirectory) === source.archive.workspace
        )
          throw new ChangedDesign();
      } else if ("workspaceId" in source && entry.id === source.workspaceId) {
        if (
          entry.archivingAt ||
          entry.workspaceDirectory !== source.root ||
          entry.projectId !== source.project
        )
          throw new ChangedDesign();
        return;
      }
    }
    cursor = pageInfo.hasMore ? (pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  if (!("archive" in source)) throw new ChangedDesign();
}

// Re-check at copy time, including workspaces outside the visible page.
async function hasLiveCopy(paseo: Paseo, id: string) {
  let cursor: string | undefined;
  do {
    const { entries, pageInfo } = await paseo.workspaces.list({ page: { limit: 100, cursor } });
    for (const entry of entries) {
      if (entry.archivingAt) continue;
      const { root, project } = await workspace(paseo, entry.id);
      if ((await gallery(root, project)).some((item) => item.artifactId === id)) return true;
    }
    cursor = pageInfo.hasMore ? (pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return false;
}

export function registerLibrary(server: PluginServerContext) {
  server.handle(inspectVersion, async ({ source, board, previous }, { paseo }) => {
    const target = await resolve(paseo, source);
    const { owner, chat, ...view } = await quickLook(target, previous, board);
    return { ...view, ...(await linkedChat(paseo, target, owner, chat)) };
  });
  server.handle(starArtifact, async ({ artifactId, starred }) => {
    await setStar(artifactId, starred);
    return true as const;
  });
  server.handle(openedArtifact, async ({ workspaceId, type, key }, { paseo }) => {
    const { root, project } = await workspace(paseo, workspaceId);
    await markOpen(root, project, type, key);
    return true as const;
  });
  server.handle(searchGallery, async ({ workspaceId, query }, { paseo }) => {
    if (!workspaceId) return searchArchives(query);
    const { root, project } = await workspace(paseo, workspaceId);
    return searchWorkspace(root, project, query, chatTitles(paseo, workspaceId, root));
  });
  server.handle(inspectArchive, ({ item, board, cover }) => readArchive(item, board, cover));
  server.handle(continueArtifact, async ({ source, workspaceId }, { paseo }) =>
    continueIn(await resolve(paseo, source), await workspace(paseo, workspaceId), (id) =>
      hasLiveCopy(paseo, id),
    ),
  );
  server.handle(restoreArtifact, async ({ item, workspaceId }, { paseo }) => {
    const dest = await workspace(paseo, workspaceId);
    if (dest.project !== item.project) throw Error("Choose a workspace in the same project.");
    return continueIn({ archive: item }, dest, (id) => hasLiveCopy(paseo, id));
  });
  server.handle(prepareRemoval, async (input, { paseo }) =>
    "broken" in input
      ? prepareBrokenDelete({ ...input.broken, ...(await workspace(paseo, input.broken.workspaceId)) })
      : { ticket: await prepareDelete(await resolve(paseo, input.source)) },
  );
  server.handle(removeArtifact, async ({ ticket, confirm }, { paseo }) => {
    await confirmDelete(
      ticket,
      confirm === "delete-copy",
      (id) => hasLiveCopy(paseo, id),
      (source) => verifyDeleteTarget(paseo, source),
    );
    return true as const;
  });
}
