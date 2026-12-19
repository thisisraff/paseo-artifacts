import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { archive, archived, documentHistory } from "../server/revisions";
import { documentRoot, writeDocument, saveDocument } from "../server/documents";
import { continueIn, readArchive, type Source } from "../server/library";
import { sourceRevision } from "../server/files";
import { browse, setStar, archiveCards } from "../server/gallery-marks";
import { searchArchives, searchWorkspace } from "../server/gallery-search";
import { prepareDelete, confirmDelete } from "../server/delete";

const workspace = () => mkdtemp(join(home, "copies-"));
for (const sameProject of [true, false]) {
  test(
    "Delete only the selected copy, retain stars through the final survivor and rebuild search, same project " +
      sameProject,
    async () => {
      const project = sameProject ? "trains" : "boats",
        root = await workspace();
      const original = "# Travel\n\nOriginal " + project;
      await documentRoot(root, true);
      await writeDocument(root, "pending-abcdee11.md", original, project, "test");
      const [item] = await browse(root, project);
      const id = item.artifactId;
      await setStar(id, true);
      await archive(project, root, "Old");
      await rm(root, { recursive: true });
      const [arch] = await archived(project);
      const first = { root: await workspace(), project };
      const second = { root: await workspace(), project: sameProject ? project : "other" };
      const clone = async (dest: typeof first, text: string) => {
        const { key } = await continueIn({ archive: arch }, dest, async () => false);
        await saveDocument(
          dest.root,
          dest.project,
          key,
          sourceRevision(original),
          "# Travel\n\n" + text,
        );
        return { ...dest, type: "document" as const, key, artifactId: id };
      };
      const unique = "Unique " + project;
      const a = await clone(first, unique),
        b = await clone(second, "Other " + project);
      const remaining = async () =>
        (await browse(first.root, first.project)).length > 0 ||
        (await browse(second.root, second.project)).length > 0;
      const erase = async (source: Source) =>
        confirmDelete(await prepareDelete(source), true, remaining);
      assert.equal((await searchWorkspace(a.root, a.project, unique)).length, 1);
      await erase(a);
      assert.deepEqual(await browse(a.root, a.project), []);
      assert.equal((await documentHistory(b.project, b.root, b.key)).id, id);
      assert.equal((await readArchive(arch, 0)).markdown, original);
      assert.equal((await archiveCards(await archived(project)))[0].starred, true);
      assert.equal((await browse(b.root, b.project))[0].starred, true);
      const store = join(home, "plugin-data/paseo-artifacts");
      await rm(join(store, "gallery"), { recursive: true, force: true });
      assert.deepEqual(await searchWorkspace(a.root, a.project, unique), []);
      assert.deepEqual(await searchWorkspace(b.root, b.project, unique), []);
      assert.deepEqual(await searchArchives(unique), []);
      assert.equal((await searchArchives("Original " + project)).length, 1);
      await erase({ archive: arch });
      assert.deepEqual(await archived(project), []);
      assert.equal((await browse(b.root, b.project))[0].starred, true);
      assert.equal((await documentHistory(b.project, b.root, b.key)).id, id);
      assert.match(await readFile(join(b.root, "artifacts/documents", b.key), "utf8"), /Other/);
      await rm(join(store, "gallery"), { recursive: true, force: true });
      assert.deepEqual(await searchArchives("Original " + project), []);
      await erase(b);
      assert.equal(JSON.parse(await readFile(join(store, "personal.json"), "utf8")).records[id], undefined);
    },
  );
}

test("an open confirmation cannot delete a workspace copy that has since been archived", async () => {
  const root = await workspace(),
    project = "retained";
  await documentRoot(root, true);
  const { key } = await writeDocument(root, "pending-ef119038.md", "# Protected", project, "test");
  const [item] = await browse(root, project);
  const source = {
    root,
    project,
    type: "document" as const,
    key,
    artifactId: item.artifactId,
    workspaceId: "travel",
  };
  const ticket = await prepareDelete(source);
  const { verifyDeleteTarget } = await import("../server/library-rpc");
  const paseo = {
    workspaces: { list: async () => ({ entries: [], pageInfo: { hasMore: false } }) },
  } as unknown as Parameters<typeof verifyDeleteTarget>[0];
  await archive(project, root, "Closed");
  await assert.rejects(
    confirmDelete(
      ticket,
      true,
      async () => false,
      (s) => verifyDeleteTarget(paseo, s),
    ),
  );
  assert.equal(await readFile(join(root, "artifacts/documents", key), "utf8"), "# Protected");
  assert.equal((await archived(project)).length, 1);
});
