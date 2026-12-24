import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { storageSchema, type ArchiveItem } from "./library";
import { slugSchema } from "./design";

export const galleryItem = z.object({
  starred: z.boolean().optional(),
  updated: z.boolean().optional(),
  key: z.string(),
  artifactId: z.string().optional(),
  type: storageSchema,
  title: z.string().min(1),
  edited: z.number(),
  openedAt: z.number().optional(),
  kind: z.literal("deck").optional(),
  app: z.literal(true).optional(),
  boards: z.number().int().nonnegative().optional(),
  poster: slugSchema.optional(),
  interactive: z.boolean().optional(),
  excerpt: z.string().max(300).optional(),
  // A spreadsheet's first rows and totals as displayed.
  still: z.array(z.array(z.string().max(24)).max(4)).max(5).optional(),
  broken: z.literal(true).optional(),
  newer: z.literal(true).optional(),
});
export type GalleryItem = z.infer<typeof galleryItem>;
export const listGallery = defineRpc({
  name: "artifacts.gallery",
  input: z.strictObject({ workspaceId: z.string().min(1) }),
  output: z.array(galleryItem),
});

export type Card = GalleryItem & { id: string; label: string; archive?: ArchiveItem };
export function recent(
  workspaces: { id: string; label: string; items: GalleryItem[] }[],
  archives: ArchiveItem[] = [],
): Card[] {
  const byId = new Map<string, Card>();
  function add(card: Card) {
    // A damaged archive must stay manageable even when the same ID has a live copy.
    const id = card.archive?.damage
      ? JSON.stringify([card.archive.project, card.id, card.artifactId])
      : card.artifactId ?? JSON.stringify([card.id, card.type, card.key]);
    const previous = byId.get(id);
    // An editable working copy always wins, even after a checkout resets mtimes.
    if (
      !previous ||
      (previous.archive && !card.archive) ||
      (!!previous.archive === !!card.archive && previous.edited < card.edited)
    )
      byId.set(id, card);
  }
  for (const archive of archives)
    add({
      ...archive,
      broken: archive.damage ? true : undefined,
      archive,
      id: archive.workspace,
      key: archive.artifactId,
      label: archive.name && archive.name !== "Archived workspace"
        ? "Archived · last in " + archive.name
        : "Archived",
    });
  for (const { id, label, items } of workspaces)
    for (const item of items) add({ ...item, id, label });
  return [...byId.values()].sort(
    (a, b) => b.edited - a.edited || a.label.localeCompare(b.label) || a.key.localeCompare(b.key),
  );
}

export function galleryBatch(
  workspaces: { id: string; label: string }[],
  list: (input: { workspaceId: string }) => Promise<GalleryItem[]>,
) {
  return Promise.all(
    workspaces.map(async ({ id, label }) => {
      try {
        return { id, label, items: await list({ workspaceId: id }), unavailable: false };
      } catch {
        return { id, label, items: [], unavailable: true };
      }
    }),
  );
}

// Cards already listed speak for themselves. Only the first load and later pages say Loading.
export function loadingNotice(state: { cards: number; fetching: boolean; more: boolean }) {
  if (!state.cards) return state.fetching || state.more ? "Loading artifacts…" : undefined;
  return state.more ? "Loading more workspaces…" : undefined;
}

export function resultCount(count: number) {
  return count + (count === 1 ? " result" : " results");
}
