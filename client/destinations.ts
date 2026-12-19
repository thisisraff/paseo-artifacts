import { usePaseo, useWorkspace } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { destinations } from "../shared/new-artifact";

// Since 0.22, Paseo has workspaces without a project and hides them from a plugin's server side.
// The 0.21 types we build with don't have that null yet.
export const projectless = ({ projectId }: { projectId: string | null }) => projectId === null;
export const projectNeeded =
  "Artifacts needs a project. Open this in a workspace that belongs to one.";

export async function workspaceOptions(paseo: ReturnType<typeof usePaseo>) {
  const options = [];
  let cursor: string | undefined;
  do {
    const { entries, pageInfo } = await paseo.workspaces.list({
      sort: [{ key: "activity_at", direction: "desc" }],
      page: { limit: 100, cursor },
    });
    for (const workspace of entries) {
      if (workspace.background || workspace.archivingAt || projectless(workspace)) continue;
      options.push({
        id: workspace.id,
        project: workspace.projectId,
        projectLabel: workspace.projectDisplayName,
        name: workspace.name,
        label: `${workspace.projectDisplayName} / ${workspace.name}`,
      });
    }
    cursor = pageInfo.hasMore ? (pageInfo.nextCursor ?? undefined) : undefined;
  } while (cursor);
  return options;
}

// Every project on the host with its open workspaces. `current` needs no request, so a page
// opened from a workspace can name it, its project and its models in the first paint.
export function useDestinations(host: string, members: string[], from?: string) {
  const paseo = usePaseo();
  const workspace = useWorkspace(from ?? "");
  const list = useQuery({
    queryKey: ["paseo-artifacts", host, "destinations", members],
    queryFn: async () => {
      const [{ projects }, workspaces] = await Promise.all([
        paseo.projects.list(),
        workspaceOptions(paseo),
      ]);
      return destinations(projects, workspaces);
    },
    retry: false,
  });
  return {
    current: workspace && {
      project: { id: workspace.projectId, label: workspace.projectDisplayName },
      workspace: { id: workspace.id, label: workspace.name },
    },
    projects: list.data,
    isError: list.isError,
    refetch: list.refetch,
  };
}
