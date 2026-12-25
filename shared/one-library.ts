import { z } from "zod";
import { galleryItem, type Card } from "./gallery";
import type { Hit } from "./gallery-search";
import { fileTitle, type StoredFormat } from "./library";
import type { readImage } from "./images";
import type { PosterAddress } from "./poster";

// What one computer's copy of Artifacts offers the others. A later format is added beside v1,
// which stays, so two versions never negotiate.
export type Entry = {
  serverId: string;
  cards(): Promise<unknown>;
  open(workspaceId: string, type: StoredFormat, key: string): void;
  // A saved still, or nothing. The reader checks it.
  poster?(address: PosterAddress): Promise<unknown>;
  // Part of an imported picture that a still names. Only its own computer has it.
  image?(input: z.infer<typeof readImage.input>): Promise<unknown>;
};
const entry = z.object({
  v1: z.custom<Entry>((value) => {
    const v1 = value as Partial<Entry> | null | undefined;
    return typeof v1?.serverId === "string" && typeof v1.cards === "function" && typeof v1.open === "function";
  }),
});
export const fromEntry = (value: unknown): Entry | undefined => entry.safeParse(value).data?.v1;

// Its artifact ID stays out: only the owning computer may star, preview or delete by it.
const shape = galleryItem.shape;
const remoteCard = z.object({
  id: z.string().min(1),
  label: z.string(),
  key: shape.key.min(1),
  type: shape.type,
  title: shape.title,
  edited: shape.edited,
  starred: shape.starred.catch(undefined),
  updated: shape.updated.catch(undefined),
  kind: shape.kind.catch(undefined),
  app: shape.app.catch(undefined),
  boards: shape.boards.catch(undefined),
  poster: shape.poster.catch(undefined),
  interactive: shape.interactive.catch(undefined),
  excerpt: shape.excerpt.catch(undefined),
  still: shape.still.catch(undefined),
  broken: shape.broken.catch(undefined),
  newer: shape.newer.catch(undefined),
});
const reply = z.object({ cards: z.array(z.unknown()), missing: z.array(z.object({ id: z.string(), label: z.string() })).catch([]) });
// `missing` are the workspaces that couldn't be read.
export function readCards(value: unknown): { cards: Card[]; missing: { id: string; label: string }[] } {
  const { cards, missing } = reply.parse(value);
  return { cards: cards.flatMap((card) => remoteCard.safeParse(card).data ?? []), missing };
}

export type Computer = { id: string; label: string };
// `poster` reads this card's saved still from its own computer.
export type Shown = Card & {
  computer: Computer & { live: boolean; seen?: number; poster?: Entry["poster"] };
};
export const cardId = (card: Card & { computer?: Computer }) =>
  JSON.stringify([card.computer?.id, card.archive?.project, card.id, card.type, card.key]);
export const newestFirst = (a: Card, b: Card) =>
  b.edited - a.edited || a.label.localeCompare(b.label) || a.key.localeCompare(b.key);

export function merged(computers: (Shown["computer"] & { cards: Card[] })[]): Shown[] {
  return computers
    .flatMap(({ cards, ...computer }) => cards.map((card) => ({ ...card, computer })))
    .sort(newestFirst);
}

export type State = "live" | "loading" | "offline" | "unavailable" | "failed";
export function computerState(computer: {
  status: "idle" | "connecting" | "online" | "offline" | "error";
  // Its copy is in the shared list.
  listed: boolean;
  // Long enough since it was found or came on for a slow start to be over.
  waited: boolean;
  answered: boolean;
  failed: boolean;
}): State {
  const { status, listed, waited, answered, failed } = computer;
  if (status === "offline" || status === "error") return "offline";
  if (status !== "online") return waited ? "offline" : "loading";
  if (!listed) return waited ? "unavailable" : "loading";
  return failed ? "failed" : answered ? "live" : "loading";
}

export function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("The computer didn’t answer in time.")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export function titleHit(card: Card, query: string): Hit | undefined {
  const title = fileTitle(card.key, card.title);
  if (fold(title).includes(fold(query.trim())))
    return { artifactId: card.artifactId ?? "", field: "Title", snippet: title };
}

// What this device last saw on each computer. Titles and places only, never contents.
export const cacheLimit = 100;
const textLimit = 200;
const cachedCard = z.object({
  id: z.string(),
  label: z.string(),
  type: shape.type,
  key: z.string(),
  title: z.string(),
  edited: z.number(),
});
export const cacheSchema = z.object({
  computers: z
    .record(z.string(), z.object({ label: z.string(), seen: z.number(), cards: z.array(cachedCard) }))
    .default({}),
});
export type Cache = z.infer<typeof cacheSchema>["computers"];

export function cached(cache: Cache, id: string): { cards: Card[]; seen?: number } {
  return cache[id] ?? { cards: [] };
}

// Returns the same object when there is nothing to write. Times only move forward, so two windows
// holding different reads settle instead of overwriting each other.
export function remember(
  cache: Cache,
  hosts: readonly Computer[],
  // Without cards, the computer was only seen to be on. A workspace ID in `missing` couldn't be read.
  reads: { id: string; seen: number; cards?: Card[]; missing?: string[] }[],
): Cache {
  // Not listed yet, so nothing is known to be removed.
  if (!hosts.length) return cache;
  const next: Cache = {};
  if (hosts.length > 1)
    for (const { id, label } of hosts) {
      const old = cache[id];
      const latest = reads.find((read) => read.id === id && read.seen > (old?.seen ?? 0));
      // What an unreadable workspace last held is still the best guess for it.
      const kept = old?.cards.filter((card) => latest?.missing?.includes(card.id)) ?? [];
      const cards = latest?.cards?.concat(kept).sort(newestFirst).slice(0, cacheLimit).map((card) => ({
        id: card.id,
        label: card.label.slice(0, textLimit),
        type: card.type,
        key: card.key,
        title: card.title.slice(0, textLimit),
        edited: card.edited,
      })) ?? old?.cards;
      if (cards) next[id] = { label, seen: latest?.seen ?? old!.seen, cards };
    }
  const ids = Object.keys(next);
  const same =
    ids.length === Object.keys(cache).length &&
    ids.every((id) => JSON.stringify(next[id]) === JSON.stringify(cache[id]));
  return same ? cache : next;
}
