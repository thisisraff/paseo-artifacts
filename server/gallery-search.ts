import { documentText } from "./gallery-text";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { join } from "node:path";
import { z } from "zod";
import type { Source } from "./library";
import { unlink, realpath } from "node:fs/promises";
import { designFile } from "./storage-format";
import type { Hit } from "../shared/gallery-search";
import { atomic, folder, read, sourceRevision } from "./files";
import { documentContent } from "./documents";
import { spreadsheetFolder, spreadsheetText } from "./spreadsheet";
import { scanGallery } from "./gallery";
import { searchMetadata, archived, archivedSnapshot, galleryDirectory } from "./revisions";

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
function match(
  artifactId: string,
  query: string,
  field: Hit["field"],
  value?: string,
): Hit | undefined {
  if (!value) return;
  const text = value.normalize("NFC").replace(/\s+/g, " ");
  const at = fold(text).indexOf(query);
  if (at < 0) return;
  const start = Math.max(0, at - 32);
  const end = at + query.length + 55;
  return {
    artifactId,
    field,
    snippet: (start ? "…" : "") + text.slice(start, end).trim() + (end < text.length ? "…" : ""),
  };
}

// Parse without a browsing context. Never index program source, attributes or CSS.
function boardText(html: string) {
  const stack: DefaultTreeAdapterTypes.Node[] = [parse(html)];
  const parts: string[] = [];
  while (stack.length) {
    const node = stack.pop()!;
    if (
      "tagName" in node &&
      (/^(head|script|style|template|noscript)$/i.test(node.tagName) ||
        node.attrs.some((a) => a.name === "hidden"))
    )
      continue;
    if (node.nodeName === "#text" && "value" in node) parts.push(node.value);
    if ("childNodes" in node)
      for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
  return parts.join(" ");
}

async function designText(file: (name: string) => Promise<string | null>) {
  const manifest = designFile.read((await file("design.json"))!);
  const parts = [];
  const notes = [];
  for (const board of manifest.boards) {
    parts.push(board.title ?? "");
    const html = await file(board.file).catch(() => null);
    if (html && board.mode !== "component") parts.push(boardText(html));
    if (manifest.kind === "deck" && board.notes) notes.push(board.notes);
  }
  const text = parts.join(" ");
  return manifest.kind === "deck" ? { text, notes } : text;
}

const deckContent = z.object({ text: z.string(), notes: z.array(z.string()) });
type Content = string | z.infer<typeof deckContent>;

function matchContent(id: string, query: string, value?: Content) {
  if (typeof value !== "object") return match(id, query, "Text", value);
  const body = match(id, query, "Text", value.text);
  if (body) return body;
  for (const note of value.notes) {
    const hit = match(id, query, "Notes", note);
    if (hit) return hit;
  }
}

const cacheName = (id: string) => "search-" + sourceRevision(id) + ".txt";
export async function forgetSearch(source: Source) {
  try {
    const dir = await galleryDirectory();
    const names = new Set<string>();
    if ("archive" in source) {
      names.add(cacheName(source.archive.artifactId));
      if (/^[a-f0-9]{64}$/.test(source.archive.workspace))
        names.add(source.archive.workspace + ".json");
    } else {
      const root = await realpath(source.root);
      names.add(sourceRevision(source.root) + ".json");
      names.add(cacheName(source.artifactId));
      // A remaining Markdown file reverts to its path-based ID after history deletion.
      names.add(cacheName(sourceRevision(JSON.stringify([root, source.type, source.key]))));
    }
    await Promise.allSettled([...names].map((name) => unlink(join(dir, name))));
  } catch {
    /* A missing or inaccessible cache cannot prevent deletion. */
  }
}

// Cache searchable text including speaker notes. Queries return only short snippets.
async function indexed(
  dir: string | null,
  item: { artifactId: string; kind?: "deck" },
  stamp: string,
  extract: () => Promise<Content>,
) {
  const name = cacheName(item.artifactId);
  const deck = item.kind === "deck";
  const header = sourceRevision((deck ? "deck-v4:" : "text-v4:") + stamp) + "\n";
  const old = dir ? await read(join(dir, name)).catch(() => null) : null;
  if (old?.startsWith(header)) {
    if (!deck) return old.slice(header.length);
    try {
      return deckContent.parse(JSON.parse(old.slice(header.length)));
    } catch {
      // Rebuild a damaged cache from the source.
    }
  }
  const text = await extract();
  const encoded = header + (typeof text === "string" ? text : JSON.stringify(text));
  if (dir && Buffer.byteLength(encoded) <= 2_000_000)
    await atomic(dir, name, encoded).catch(() => {
      /* Search also works without a cache. */
    });
  return text;
}

type TitleLookup = (agent: string, key: string, document: boolean) => Promise<string | undefined>;
async function contextMatch(
  id: string,
  query: string,
  project: string,
  workspace: string,
  root?: string,
  key?: string,
  lookup?: TitleLookup,
) {
  const meta = await searchMetadata(project, id, workspace).catch(() => undefined);
  const brief = match(id, query, "Brief", meta?.brief);
  if (brief) return brief;
  let title = meta?.chatTitle;
  if (lookup && key && root) {
    const owner =
      meta?.agent ??
      (!key.toLowerCase().endsWith(".md")
        ? await folder(root, key)
            .then((dir) => read(join(dir, "design.json")))
            .then((raw) => designFile.read(raw).owner)
            .catch(() => undefined)
        : undefined);
    if (owner) title = (await lookup(owner, key, !!meta?.agent)) ?? title;
  }
  const chat = match(id, query, "Chat", title);
  if (chat) return chat;
  const snippet = meta?.summaries.findLast((summary) =>
    fold(summary.replace(/\s+/g, " ")).includes(query),
  );
  if (snippet) return { artifactId: id, field: "Change" as const, snippet };
}

export async function searchWorkspace(
  root: string,
  project: string,
  raw: string,
  lookup?: TitleLookup,
) {
  const dir = await galleryDirectory().catch(() => null);
  const query = fold(raw.trim());
  const hits: Hit[] = [];
  const workspace = sourceRevision(root);
  for (const { item, fingerprint, completeExcerpt } of await scanGallery(root, project)) {
    const { artifactId: id, key, type } = item;
    let hit = match(id, query, "Title", item.title);
    if (!hit && fingerprint && !item.broken) {
      const text =
        type === "document" && completeExcerpt
          ? item.excerpt
          : await indexed(dir, item, fingerprint, async () => {
              if (type === "document") return documentText((await documentContent(root, key)).markdown);
              if (type === "spreadsheet") {
                const sheets = await spreadsheetFolder(root, key);
                return spreadsheetText((name) => read(join(sheets, name)));
              }
              const dir = await folder(root, key);
              return designText((name) => read(join(dir, name)));
            }).catch(() => undefined);
      hit = matchContent(id, query, text);
    }
    hit ??= await contextMatch(id, query, project, workspace, root, key, lookup);
    if (hit) hits.push(hit);
  }
  return hits;
}

export async function searchArchives(raw: string) {
  const dir = await galleryDirectory().catch(() => null);
  const query = fold(raw.trim());
  const hits: Hit[] = [];
  for (const item of await archived()) {
    const id = item.artifactId;
    let hit = match(id, query, "Title", item.title);
    if (item.damage) {
      if (hit) hits.push(hit);
      continue;
    }
    if (!hit) {
      const text = await indexed(dir, item, item.snapshot, async () => {
        const snapshot = await archivedSnapshot(item.project, item);
        if (item.type === "document")
          return documentText((await snapshot.file(snapshot.names[0])) ?? "");
        if (item.type === "spreadsheet") return spreadsheetText(snapshot.file);
        return designText(snapshot.file);
      }).catch(() => undefined);
      hit = matchContent(id, query, text);
    }
    hit ??= await contextMatch(id, query, item.project, item.workspace);
    if (hit) hits.push(hit);
  }
  return hits;
}
