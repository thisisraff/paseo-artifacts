import type { PluginHostProps } from "@getpaseo/plugin/client";
import type { StoredFormat } from "../shared/library";

export function canDrag(pointer: string, phone: boolean) {
  return pointer !== "touch" || !phone;
}

export function phoneLayout(platform: string, compact: boolean, touchPhone: boolean) {
  return platform === "web" ? touchPhone : compact;
}

export function isPhone({ platform, compact }: PluginHostProps["layout"]) {
  return phoneLayout(platform, compact, platform === "web" && require("./phone.web").touchPhone());
}

export function phoneScreen(
  workspaceId: string,
  type: StoredFormat,
  key: string,
  title: string,
  chat?: string,
) {
  return {
    screenId: "artifact",
    params: { workspaceId, type, file: key, title, ...(chat ? { chat } : {}) },
  };
}

export function recentOnPhone<T extends { openedAt?: number }>(items: T[]) {
  return [...items].sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0));
}

export function boardNotice(refresh?: string, saved?: number) {
  return (
    refresh ??
    (saved === undefined ? undefined : "Page has changed since " + new Date(saved).toLocaleString())
  );
}

export function readingOffset(offset: number, previous: number, next: number) {
  return previous > 0 ? Math.round(Math.min(1, offset / previous) * Math.max(0, next)) : 0;
}

// A new pin can follow the same element to a newer revision. Never replay a
// delete or overwrite someone else's changes to an existing comment.
export async function saveComment(
  kind: string,
  revision: string,
  save: (revision: string) => Promise<{ saved: boolean }>,
  refresh: () => Promise<string | undefined>,
) {
  try {
    return await save(revision);
  } catch (error) {
    const latest = kind === "pin" ? await refresh() : undefined;
    if (!latest || latest === revision) throw error;
    return save(latest);
  }
}
