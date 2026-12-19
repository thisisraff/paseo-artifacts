import { randomUUID } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { documentName } from "../shared/document";
import {
  artifactRoot,
  read,
  serialize,
  sourceRevision,
  ChangedDesign,
  documentLimit,
  DocumentError,
} from "./files";
import { commit, documentHistory } from "./revisions";

export const documentRoot = (root: string, create = false) =>
  artifactRoot(root, "documents", create);
export async function initializeDocument(root: string) {
  await documentRoot(root, true);
  return "pending-" + randomUUID().slice(0, 8) + ".md";
}
function heading(markdown: string) {
  return markdown
    .match(/^\uFEFF? {0,3}#[ \t]+(.+)$/m)?.[1]
    .trim()
    .slice(0, 180);
}
function validate(markdown: string) {
  if (Buffer.byteLength(markdown) > documentLimit)
    throw new DocumentError("Document file too large. Reduce it to 2 MB or less.");
  if (markdown.includes("\0") || Buffer.from(markdown).toString("utf8") !== markdown)
    throw new DocumentError("Document must be plain UTF-8 text.");
}
export async function writeDocument(
  root: string,
  pending: string,
  markdown: string,
  project: string,
  owner: string,
) {
  documentName.parse(pending);
  validate(markdown);
  const title = heading(markdown);
  if (!title) throw new DocumentError("Start the document with a # title and retry.");
  const slug =
    title
      .normalize("NFKD")
      .toLowerCase()
      .replace(/\p{M}/gu, "")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .slice(0, 48)
      .replace(/^-|-$/g, "") || "document";
  const key = documentName.parse(pending.replace(/^pending-/, slug + "-"));
  return serialize(root, key, async () => {
    const dir = await documentRoot(root);
    // Neither the provisional reference nor the final name may claim an existing file.
    for (const name of new Set([pending, key])) {
      const exists = await lstat(join(dir, name)).catch((e) => {
        if (e.code === "ENOENT") return null;
        throw e;
      });
      if (exists) throw Error("Document already exists.");
    }
    await commit(dir, project, root, randomUUID(), "agent", {}, { [key]: markdown }, undefined, {
      owner,
    });
    return { key, title };
  });
}
export async function documentContent(root: string, key: string) {
  documentName.parse(key);
  const markdown = await read(join(await documentRoot(root), key));
  const title = heading(markdown) || key.slice(0, -3).trim() || key;
  return { markdown, title, revision: sourceRevision(markdown) };
}
// Only an open document is tracked. Library enumeration stays read-only.
async function observe(root: string, project: string, key: string, markdown: string) {
  const history = await documentHistory(project, root, key);
  if (history.latest === sourceRevision(markdown)) return history;
  const disk = { [key]: markdown };
  const previous = history.previous ? { [key]: await history.previous() } : disk;
  await commit(
    await documentRoot(root),
    project,
    root,
    history.id,
    history.latest ? "disk" : "create",
    disk,
    disk,
    undefined,
    { previous },
  );
  return documentHistory(project, root, key);
}
export function inspectDocument(root: string, project: string, key: string) {
  documentName.parse(key);
  return serialize(root, key, async () => {
    const file = await documentContent(root, key);
    const { undo, redo, changeSource, agentId } = await observe(root, project, key, file.markdown);
    return { ...file, undo, redo, changeSource, agentId };
  });
}
export async function saveDocument(
  root: string,
  project: string,
  key: string,
  base: string,
  markdown: string | undefined,
  action: "text" | "revision" | "undo" | "redo" | "take" | "keep" = "text",
) {
  documentName.parse(key);
  if (markdown !== undefined) validate(markdown);
  return serialize(root, key, async () => {
    const dir = await documentRoot(root);
    const disk = await read(join(dir, key));
    if (sourceRevision(disk) !== base) throw new ChangedDesign();
    const { id } = await observe(root, project, key, disk);
    const current = { [key]: disk };
    if (action === "undo" || action === "redo") {
      await commit(dir, project, root, id, action, current, {});
      return sourceRevision(await read(join(dir, key)));
    }
    if (markdown === undefined) throw new DocumentError("Missing document text.");
    if (markdown === disk) return base;
    if (action === "take") {
      await commit(dir, project, root, id, "take", current, current, undefined, {
        previous: { [key]: markdown },
      });
      return base;
    }
    await commit(dir, project, root, id, action === "revision" ? "revision" : "text", current, {
      [key]: markdown,
    });
    return sourceRevision(markdown);
  });
}
export async function listDocuments(root: string) {
  let names;
  try {
    names = await readdir(await documentRoot(root));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw Error("Check artifacts/documents for links and read access.");
  }
  const items = [];
  for (const key of names.sort()) {
    if (!documentName.safeParse(key).success) continue;
    try {
      const { title } = await documentContent(root, key);
      items.push({ type: "document" as const, key, title });
    } catch {
      items.push({ type: "document" as const, key, title: key, broken: true as const });
    }
  }
  return items;
}
