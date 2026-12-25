import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { atomic, read, serialize } from "./files";
import { seenDirectory } from "./revisions";

// What each chat knows of each artifact: for every part, the content it last read or wrote. A change
// may only replace content its chat knows, so nobody's edit is overwritten unseen. It's kept on disk,
// as hashes, so a restart neither forgets a read nor makes an edit look read.
export type Parts = Record<string, string>; // A part that's missing or empty holds nothing to lose.
type Range = [number, number];
export type Need = { part: string; range?: Range };
export type Saw = { part: string; content: string; ranges?: Range[] };

// `r` holds the character ranges it knows, or nothing when it knows the whole part.
const entry = z.object({ h: z.string(), r: z.array(z.tuple([z.number(), z.number()])).optional() });
const artifactSchema = z.record(z.string(), entry);
type Known = z.infer<typeof artifactSchema>;
const fileSchema = z.object({ version: z.literal(1), known: z.array(z.object({ at: z.string(), parts: artifactSchema })) });
const mostArtifacts = 50;

const hash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 24);
const current = (known: Known, part: string, content: string) =>
  Object.hasOwn(known, part) && known[part].h === hash(content) ? known[part] : undefined;
const covers = (ranges: Range[] | undefined, [from, to]: Range) => !ranges || ranges.some(([a, b]) => a <= from && to <= b);
function merge(ranges: Range[]) {
  const merged: Range[] = [];
  for (const [from, to] of ranges.filter(([a, b]) => a < b).sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}
const about = (content: string, ranges: Range[]) => {
  const r = merge(ranges);
  return { h: hash(content), ...(!covers(r, [0, content.length]) && { r }) };
};

// The parts a change would write over without its chat knowing them, and why.
export function unseen(known: Known, parts: Parts, needs: Need[]) {
  const found = new Map<string, string>();
  for (const { part, range } of needs) {
    const content = parts[part] ?? "";
    const has = Object.hasOwn(known, part);
    if (!content && !has) continue;
    const entry = current(known, part, content);
    if (entry && covers(entry.r, range ?? [0, content.length])) continue;
    found.set(part, entry ? "you have read only some of it" : has ? "it changed after you last read or wrote it" : "you haven’t read it");
  }
  return found;
}

export function afterRead(known: Known, saw: Saw[]): Known {
  const next = { ...known };
  for (const { part, content, ranges } of saw) {
    if (!content) delete next[part];
    else if (!ranges) next[part] = { h: hash(content) };
    else {
      const entry = current(known, part, content);
      if (!entry || entry.r) next[part] = about(content, [...(entry?.r ?? []), ...ranges]);
    }
  }
  return next;
}

// What it still knows of a part it changed: everything outside the change, moved along, and the
// change itself when it knew all it replaced.
function carry(ranges: Range[], before: string, after: string): Range[] {
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before[start] === after[start]) start++;
  let end = 0;
  while (end < most - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  const tail = before.length - end;
  const shift = after.length - before.length;
  return [
    ...ranges.flatMap(([a, b]): Range[] => [[a, Math.min(b, start)], [Math.max(a, tail) + shift, b + shift]]),
    ...(covers(ranges, [start, tail]) ? [[start, tail + shift] as Range] : []),
  ];
}
// After its own save. `wrote` names the parts it wrote whole, and `moved` where a part went.
export function afterWrite(known: Known, before: Parts, after: Parts, wrote: string[], moved = (part: string) => part): Known {
  const next: Known = {};
  for (const [part, entry] of Object.entries(known)) {
    const to = moved(part);
    const [old, now] = [before[part] ?? "", after[to] ?? ""];
    if (entry.h !== hash(old)) next[to] = entry; // It didn't know this part any more, and still doesn't.
    else if (now) next[to] = entry.r ? about(now, carry(entry.r, old, now)) : { h: hash(now) };
  }
  for (const part of wrote) {
    if (after[part]) next[part] = { h: hash(after[part]) };
    else delete next[part];
  }
  return next;
}

// shortcut: a chat's file stays after the chat is gone, sweep old ones if they add up
async function open(agentId: string) {
  const dir = await seenDirectory();
  const name = hash(agentId) + ".json";
  // Without a readable record the chat knows nothing and has to read again.
  const raw = await read(join(dir, name)).catch(() => undefined);
  let list: z.infer<typeof fileSchema>["known"] = [];
  try {
    if (raw) list = fileSchema.parse(JSON.parse(raw)).known;
  } catch {}
  return { dir, name, list };
}
export async function seen(agentId: string, at: string): Promise<Known> {
  const { list } = await open(agentId);
  return list.find((item) => item.at === hash(at))?.parts ?? {};
}
export async function remember(agentId: string, at: string, change: (known: Known) => Known) {
  await serialize("seen", agentId, async () => {
    const { dir, name, list } = await open(agentId);
    const place = hash(at);
    const parts = change(list.find((item) => item.at === place)?.parts ?? {});
    let kept = [{ at: place, parts }, ...list.filter((item) => item.at !== place)].slice(0, mostArtifacts);
    let json = JSON.stringify({ version: 1, known: kept });
    // `read` takes 2 MB. The artifacts it used longest ago go first.
    while (json.length > 1_900_000 && kept.length > 1) {
      kept = kept.slice(0, Math.ceil(kept.length / 2));
      json = JSON.stringify({ version: 1, known: kept });
    }
    await atomic(dir, name, json);
  });
}
