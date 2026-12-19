import type { ArchiveItem, Format } from "../shared/library";
import { personal } from "./personal";
import { cachedSheets, scanGallery } from "./gallery";
import { serialize, sourceRevision } from "./files";
export { setStar } from "./personal";

export async function browse(root: string, project?: string) {
  const workspace = sourceRevision(root);
  const rows = await scanGallery(root, project);
  return personal((state) =>
    rows.map(({ item, revision }) => {
      const entry = (state[item.artifactId] ??= {});
      if (revision) (entry.seenByWorkspace ??= {})[workspace] ??= revision;
      return {
        ...item,
        openedAt: entry.openedByWorkspace?.[workspace],
        starred: !!entry.starred,
        updated: !!revision && entry.seenByWorkspace?.[workspace] !== revision,
      };
    }),
    () => {},
  );
}

export async function archiveCards(items: ArchiveItem[], warn: (message: string) => void = () => {}) {
  const sheets = new Map<string, Awaited<ReturnType<typeof cachedSheets>>>();
  for (const item of items) {
    if (item.damage || item.type !== "spreadsheet") continue;
    if (!sheets.has(item.workspace))
      sheets.set(item.workspace, await cachedSheets(item.workspace).catch(() => []));
    item.still = sheets.get(item.workspace)?.find(row =>
      row.item.artifactId === item.artifactId && row.revision === item.snapshot)?.item.still;
  }
  return personal((state) =>
    items.map((item) => {
      if (item.damage) return { ...item, starred: !!state[item.artifactId]?.starred };
      // Preserve the marker on this snapshot when a continued copy changes later.
      const entry = (state[item.artifactId] ??= {});
      const seen = entry.seenByWorkspace?.[item.workspace];
      const snapshots = (entry.archives ??= {});
      const updated = (snapshots[item.workspace + "-" + item.snapshot] ??=
        !!seen && seen !== item.snapshot);
      return {
        ...item,
        starred: !!entry?.starred,
        updated,
      };
    }),
    warn,
  );
}

export function markOpen(root: string, project: string, type: Format, key: string) {
  return serialize(root, key, async () => {
    const row = (await scanGallery(root, project)).find(
      (r) => r.item.type === type && r.item.key === key,
    );
    if (!row?.revision) return;
    const { revision, item } = row;
    await personal((state) => {
      const entry = (state[item.artifactId] ??= {});
      const workspace = sourceRevision(root);
      (entry.seenByWorkspace ??= {})[workspace] = revision;
      // Distinguish rapid switches even when two visits share a millisecond.
      const time = Object.values(state).reduce(
        (next, record) => Math.max(next, (record.openedByWorkspace?.[workspace] ?? 0) + 1),
        Date.now(),
      );
      (entry.openedByWorkspace ??= {})[workspace] = time;
    });
  });
}
