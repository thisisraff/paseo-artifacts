import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card } from "../shared/gallery";
import { formatSchema } from "../shared/library";
import {
  cacheLimit, cacheSchema, cardId, cached, computerState, fromEntry, merged, readCards, remember, titleHit, within,
} from "../shared/one-library";

const card = (title: string, edited: number, more: object = {}): Card =>
  ({ id: "w1", label: "Travel / Studio", key: "plan", type: formatSchema.enum.design, title, edited, ...more });
const laptop = { id: "a", label: "Laptop A" };
const desktop = { id: "b", label: "Desktop B" };
const on = (computer: typeof desktop, cards: Card[]) => ({ ...computer, live: true, cards });

test("cards from every computer sit in one list, newest first, each with its computer", () => {
  const list = merged([on(laptop, [card("Old", 1), card("New", 3, { key: "new" })]), on(desktop, [card("Middle", 2)])]);
  assert.deepEqual(list.map((c) => [c.title, c.computer.label]), [["New", "Laptop A"], ["Middle", "Desktop B"], ["Old", "Laptop A"]]);
});

test("the same workspace, type and key on two computers are two cards, each with its own computer", () => {
  const twin = card("Plan", 5, { artifactId: "same-id" });
  const list = merged([on(laptop, [twin]), on(desktop, [twin])]);
  assert.deepEqual(list.map((c) => c.computer.id), ["a", "b"]);
  assert.equal(new Set(list.map(cardId)).size, 2);
  // Within one computer, the workspace, type and key each tell cards apart.
  const near: Card[] = [twin, { ...twin, id: "w2" }, { ...twin, key: "other" }, { ...twin, type: formatSchema.enum.document }];
  assert.equal(new Set(merged([on(laptop, near)]).map(cardId)).size, 4);
});

test("a bad card is dropped without its neighbours, and unknown fields are ignored", () => {
  const { cards, missing } = readCards({
    cards: [
      card("Good", 1, { future: { any: "thing" }, starred: true, artifactId: "x" }),
      { ...card("No time", 1), edited: "yesterday" },
      { ...card("New kind", 1), type: "hologram" },
      null,
      card("Odd preview", 2, { key: "odd", excerpt: 7, still: "x" }),
    ],
    missing: [{ id: "w9", label: "Harbor / Review" }],
    future: 1,
  });
  assert.deepEqual(cards.map((c) => c.title), ["Good", "Odd preview"]);
  assert.deepEqual(missing, [{ id: "w9", label: "Harbor / Review" }]);
  assert.ok(!("future" in cards[0]));
  // The artifact ID belongs to its own computer. This one must never act on it.
  assert.ok(!("artifactId" in cards[0]));
  assert.equal(cards[1].excerpt, undefined);
  assert.throws(() => readCards("not a list"));
});

test("an entry without a format this copy knows is ignored, and v1 still counts beside a newer one", () => {
  const v1 = { serverId: "b", cards: async () => ({}), open() {} };
  assert.equal(fromEntry({ v1 })?.serverId, "b");
  assert.equal(fromEntry({ v1, v2: { anything: true } })?.serverId, "b");
  for (const entry of [{ v2: { serverId: "b" } }, {}, null, "x", { v1: { serverId: "b" } }, { v1: { ...v1, serverId: 7 } }])
    assert.equal(fromEntry(entry), undefined);
});

test("a computer is live only when it is on, listed and answered", () => {
  const ok = { status: "online" as const, listed: true, waited: true, answered: true, failed: false };
  assert.equal(computerState(ok), "live");
  assert.equal(computerState({ ...ok, answered: false }), "loading");
  assert.equal(computerState({ ...ok, failed: true }), "failed");
  assert.equal(computerState({ ...ok, listed: false }), "unavailable");
  assert.equal(computerState({ ...ok, listed: false, waited: false }), "loading");
  for (const status of ["offline", "error"] as const) assert.equal(computerState({ ...ok, status, waited: false }), "offline");
  assert.equal(computerState({ ...ok, status: "connecting" }), "offline");
  assert.equal(computerState({ ...ok, status: "connecting", waited: false }), "loading");
});

test("a silent computer times out alone while another answers", async () => {
  const silent = within(new Promise(() => {}), 20);
  assert.equal(await within(Promise.resolve("cards"), 20), "cards");
  await assert.rejects(silent, /didn’t answer/);
});

test("title search ignores case and accents and never looks at contents", () => {
  const cafe = card("Café Harbour", 1, { excerpt: "Bring a hat" });
  assert.ok(titleHit(cafe, " cafe "));
  assert.equal(titleHit(cafe, "hat"), undefined);
});

const hosts = [laptop, desktop];
const read = (id: string, seen: number, cards: Card[]) => ({ id, seen, cards });

test("the cache keeps titles and places only, never contents", () => {
  const cache = remember({}, hosts, [read("b", 9, [card("Plan", 5, {
    excerpt: "Private text", still: [["Pier", "72"]], poster: "cover", starred: true, boards: 3, artifactId: "x",
  })])]);
  assert.deepEqual(cache, { b: { label: "Desktop B", seen: 9, cards: [
    { id: "w1", label: "Travel / Studio", type: formatSchema.enum.design, key: "plan", title: "Plan", edited: 5 },
  ] } });
  const [shown] = merged([{ ...desktop, live: false, ...cached(cache, "b") }]);
  assert.equal(shown.computer.live, false);
  assert.equal(shown.computer.seen, 9);
});

test("the cache holds the 100 newest cards per computer, and stays small", () => {
  const many = Array.from({ length: 250 }, (_, i) => card("Plan " + "x".repeat(5000), i, { key: "k" + i }));
  const cache = remember({}, hosts, [read("a", 1, many), read("b", 1, many)]);
  for (const id of ["a", "b"]) {
    assert.equal(cache[id].cards.length, cacheLimit);
    assert.equal(cache[id].cards[0].edited, 249);
    assert.equal(cache[id].cards.at(-1)!.edited, 150);
  }
  assert.equal(cacheLimit, 100);
  assert.ok(JSON.stringify(cache).length < 100_000, "two full computers fit in 100 KB");
  assert.deepEqual(cacheSchema.parse({ computers: cache }).computers, cache);
});

test("the cache drops computers removed from Paseo, and only those", () => {
  const cache = remember({}, hosts, [read("a", 1, [card("A", 1)]), read("b", 1, [card("B", 1)])]);
  const third = { id: "c", label: "Studio C" };
  assert.deepEqual(Object.keys(remember(cache, [laptop, third], [])), ["a"]);
  assert.deepEqual(remember(cache, [laptop], []), {}, "one computer needs no cache");
  // Paseo hasn't listed its computers yet: nothing was removed.
  assert.equal(remember(cache, [], []), cache);
});

test("one unreadable workspace keeps its own last cards and never stops the others being remembered", () => {
  const healthy = card("Healthy", 5);
  const gone = card("Gone", 3, { id: "gone" });
  const names = (cache: ReturnType<typeof remember>) => cache.b.cards.map((c) => c.title);
  // A first read stores what could be read.
  const first = remember({}, hosts, [{ ...read("b", 1, [healthy]), missing: ["gone"] }]);
  assert.deepEqual(names(first), ["Healthy"]);
  // With a cache, the readable workspace updates and the unreadable one keeps what was last seen.
  const cache = remember({}, hosts, [read("b", 1, [card("Deleted since", 9, { key: "old" }), healthy, gone])]);
  const partial = { ...read("b", 2, [healthy, card("New", 6, { key: "new" })]), missing: ["gone"] };
  const next = remember(cache, hosts, [partial]);
  assert.deepEqual(names(next), ["New", "Healthy", "Gone"]);
  assert.equal(next.b.seen, 2);
  assert.equal(remember(next, hosts, [partial]), next, "and it settles");
  // Closed in Paseo, the workspace is no longer missing, so its cards go.
  assert.deepEqual(names(remember(next, hosts, [read("b", 3, [healthy])])), ["Healthy"]);
  const many = Array.from({ length: 150 }, (_, i) => card("Plan", 10 + i, { key: "k" + i }));
  assert.equal(remember(cache, hosts, [{ ...read("b", 2, many), missing: ["gone"] }]).b.cards.length, cacheLimit);
});

test("remembering settles: the same or an older read changes nothing, a newer one or a rename does", () => {
  const cache = remember({}, hosts, [read("b", 5, [card("B", 1)])]);
  assert.equal(remember(cache, hosts, [read("b", 5, [card("B", 1)])]), cache);
  assert.equal(remember(cache, hosts, [read("b", 4, [])]), cache);
  const two = remember(cache, hosts, [read("a", 5, [])]);
  assert.equal(remember(two, [desktop, laptop], []), two, "the order Paseo lists computers in doesn't matter");
  assert.deepEqual(remember(cache, hosts, [read("b", 6, [])]).b.cards, []);
  assert.equal(remember(cache, [laptop, { ...desktop, label: "Studio desktop" }], []).b.label, "Studio desktop");
  // It went off after the last read: newer time, same cards.
  const left = remember(cache, hosts, [{ id: "b", seen: 8 }]);
  assert.deepEqual([left.b.seen, left.b.cards.length], [8, 1]);
  assert.equal(remember({}, hosts, [{ id: "b", seen: 8 }]).b, undefined);
});
