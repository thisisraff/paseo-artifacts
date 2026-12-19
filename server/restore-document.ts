import { documentName } from "../shared/document";
import { documentRoot } from "./documents";
import { ChangedDesign, serialize } from "./files";
import { commit, documentIds, recover, type ArchiveItem, type Files } from "./revisions";

export function documentSnapshot(files: Files) {
  const [key] = Object.keys(files);
  if (
    Object.keys(files).length !== 1 ||
    !documentName.safeParse(key).success ||
    typeof files[key] !== "string"
  )
    throw new ChangedDesign();
  return { key, markdown: files[key] };
}

export async function copyDocument(
  root: string,
  project: string,
  id: string,
  files: Files,
  copiedFrom?: string,
) {
  const { key: original, markdown } = documentSnapshot(files);
  const dir = await documentRoot(root, true);
  const known = await documentIds(project, root);
  const stem = Array.from(original.slice(0, -3));
  while (Buffer.byteLength(stem.join("")) > 230) stem.pop();
  for (let i = 1; i <= 1000; i++) {
    const key = i === 1 ? original : stem.join("") + " (" + i + ").md";
    if (known.has(key) && known.get(key) !== id) continue;
    try {
      await serialize(root, key, () =>
        commit(dir, project, root, id, "restore", {}, { [key]: markdown }, undefined, {
          copiedFrom,
        }),
      );
      return { key, renamed: key !== original };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw Error("No free document name.");
}

export async function restoreDocument(root: string, project: string, item: ArchiveItem) {
  return copyDocument(root, project, item.artifactId, await recover(project, item));
}
