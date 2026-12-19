import { setTimeout, clearTimeout } from "node:timers";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { sourceRevision } from "./files";

type Metadata = {
  brief: string;
  chatTitle?: string;
  referencedFrom?: { artifactId: string; revision: string };
};
// React Native also declares a numeric timer overload. This module runs on the daemon.
const schedule: (callback: () => void, delay: number) => NodeJS.Timeout = setTimeout;
const pending = new Map<string, { data: Metadata; timer: NodeJS.Timeout }>();
const identity = (root: string, key: string, owner: string) => JSON.stringify([root, key, owner]);

// Documents acquire their ID and heading-derived filename only on first write.
// Keep the submitted brief until that commit, not in agent metadata or Markdown.
export function rememberBrief(
  root: string,
  key: string,
  brief: string,
  agent: { id: string; current(): { title?: string | null } | null },
  referencedFrom?: Metadata["referencedFrom"],
) {
  const ref = identity(root, key, agent.id);
  const data = { brief, referencedFrom, chatTitle: agent.current()?.title ?? undefined };
  clearTimeout(pending.get(ref)?.timer);
  pending.set(ref, { data, timer: schedule(() => pending.delete(ref), 3600000).unref() });
}

export function submitted(root: string, name: string, owner?: string) {
  if (!owner) return;
  const key = name.replace(/^.+-([a-f0-9]{8}\.md)$/, "pending-$1");
  const ref = identity(root, key, owner);
  const entry = pending.get(ref);
  if (entry)
    return {
      data: entry.data,
      complete: () => {
        clearTimeout(entry.timer);
        pending.delete(ref);
      },
    };
}

// Only consult titles for a chat in this workspace. Never request a timeline.
export function chatTitles(
  paseo: PluginHandlerContext["paseo"],
  workspaceId: string,
  root: string,
) {
  const reads = new Map<string, Promise<string | undefined>>();
  async function lookup(id: string, key: string, document: boolean) {
    const agent = paseo.agents.ref(id);
    if (!(await agent.refresh()) || agent.workspaceId !== workspaceId) return;
    if (!document) {
      const link = z.object({
        agentId: z.literal(id),
        workspaceId: z.literal(workspaceId),
        rootId: z.literal(sourceRevision(root)),
        key: z.literal(key),
      });
      if (!link.safeParse(agent.metadata?.["paseo-artifacts.latest"]).success) return;
    }
    return agent.current()?.title ?? undefined;
  }
  return (id: string, key: string, document: boolean) => {
    const address = JSON.stringify([id, key, document]);
    if (!reads.has(address))
      reads.set(
        address,
        lookup(id, key, document).catch(() => undefined),
      );
    return reads.get(address)!;
  };
}
