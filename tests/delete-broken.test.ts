import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { initialize } from "../server/store";
import { exportSpreadsheet, initializeSpreadsheet } from "../server/spreadsheet";
import { documentRoot, writeDocument } from "../server/documents";
import { gallery } from "../server/gallery";
import { formatSchema } from "../shared/library";
import { confirmDelete, prepareBrokenDelete } from "../server/delete";

const project = "broken";
const workspace = () => mkdtemp(join(home, "broken-"));
const refuses = (file: string) => new RegExp(`Move “${file.replace(/[.()]/g, "\\$&")}” out of this artifact’s folder`);
async function isBroken(root: string, key: string) {
  assert.equal((await gallery(root, project)).find((item) => item.key === key)?.broken, true);
}

test("a design with a broken design.json deletes exactly its own files, and refuses a stray file", async () => {
  const root = await workspace();
  const key = await initialize(root, "Harbour walk", project);
  const dir = join(root, "artifacts/designs", key);
  await writeFile(join(dir, "design.json"), "{");
  await isBroken(root, key);
  await writeFile(join(dir, "notes.txt"), "mine");
  await assert.rejects(prepareBrokenDelete({ root, project, type: formatSchema.enum.design, key }), refuses("notes.txt"));
  await unlink(join(dir, "notes.txt"));
  const previews = join(root, "artifacts/.previews");
  await mkdir(previews);
  for (const name of [createHash("sha256").update(JSON.stringify([key])).digest("hex").slice(0, 6), "other"])
    await writeFile(join(previews, name + "-000000.png"), "");
  const { ticket, files } = await prepareBrokenDelete({ root, project, type: formatSchema.enum.design, key });
  assert.deepEqual(files, ["design.json", "first.html"]);
  await confirmDelete(ticket, true, async () => false);
  await assert.rejects(readdir(dir), { code: "ENOENT" });
  assert.deepEqual(await readdir(previews), ["other-000000.png"]);
  assert.deepEqual(await gallery(root, project), []);
});

test("a sheet with a broken spreadsheet.json takes its sheets and recorded export, and refuses the user's workbook", async () => {
  const root = await workspace();
  const key = await initializeSpreadsheet(root, "Ferry costs");
  const exported = basename(await exportSpreadsheet(root, key));
  const dir = join(root, "artifacts/spreadsheets", key);
  await writeFile(join(dir, "spreadsheet.json"), "{ not json");
  await isBroken(root, key);
  await writeFile(join(dir, "My budget (from Excel).xlsx"), "mine");
  await assert.rejects(
    prepareBrokenDelete({ root, project, type: "spreadsheet", key }),
    refuses("My budget (from Excel).xlsx"),
  );
  assert.equal(await readFile(join(dir, "My budget (from Excel).xlsx"), "utf8"), "mine");
  await unlink(join(dir, "My budget (from Excel).xlsx"));
  const { ticket, files } = await prepareBrokenDelete({ root, project, type: "spreadsheet", key });
  assert.deepEqual(files, [exported, "sheet1.jsonl", "spreadsheet.json"].sort());
  await confirmDelete(ticket, true, async () => false);
  await assert.rejects(readdir(dir), { code: "ENOENT" });
});

test("a broken sheet's Delete takes the <key>.xlsx an earlier build wrote unrecorded", async () => {
  const root = await workspace();
  const key = await initializeSpreadsheet(root, "Ferry costs");
  const dir = join(root, "artifacts/spreadsheets", key);
  await writeFile(join(dir, key + ".xlsx"), "written by the earlier build");
  await writeFile(join(dir, "spreadsheet.json"), "{ not json");
  await isBroken(root, key);
  const { ticket, files } = await prepareBrokenDelete({ root, project, type: "spreadsheet", key });
  assert.deepEqual(files, [key + ".xlsx", "sheet1.jsonl", "spreadsheet.json"].sort());
  await confirmDelete(ticket, true, async () => false);
  await assert.rejects(readdir(dir), { code: "ENOENT" });
});

test("a broken document deletes only its own file", async () => {
  const root = await workspace();
  await documentRoot(root, true);
  const { key: kept } = await writeDocument(root, "pending-0a1b2c3d.md", "# Keep me", project, "test");
  const docs = join(root, "artifacts/documents");
  // Not UTF-8: the reader refuses it, so the Library shows it as broken.
  await writeFile(join(docs, "garbled.md"), Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]));
  await isBroken(root, "garbled.md");
  const { ticket, files } = await prepareBrokenDelete({ root, project, type: "document", key: "garbled.md" });
  assert.deepEqual(files, ["garbled.md"]);
  await confirmDelete(ticket, true, async () => false);
  assert.deepEqual((await readdir(docs)).sort(), [kept]);
});

test("a broken delete never follows a link, refuses a live artifact and stops if files changed", async () => {
  const root = await workspace();
  const key = await initialize(root, "Linked", project);
  const dir = join(root, "artifacts/designs", key);
  const outside = join(root, "outside.html");
  await writeFile(outside, "keep");
  await assert.rejects(prepareBrokenDelete({ root, project, type: formatSchema.enum.design, key }), "a working design isn't broken");
  const manifest = await readFile(join(dir, "design.json"), "utf8");
  await writeFile(join(dir, "design.json"), JSON.stringify({ ...JSON.parse(manifest), version: 999 }));
  assert.equal((await gallery(root, project))[0]?.newer, true);
  await assert.rejects(prepareBrokenDelete({ root, project, type: formatSchema.enum.design, key }), "a newer Artifacts' data is left alone");
  await writeFile(join(dir, "design.json"), "{");
  await symlink(outside, join(dir, "trips.html"));
  await assert.rejects(prepareBrokenDelete({ root, project, type: formatSchema.enum.design, key }), refuses("trips.html"));
  await unlink(join(dir, "trips.html"));
  assert.equal(await readFile(outside, "utf8"), "keep");
  const { ticket } = await prepareBrokenDelete({ root, project, type: formatSchema.enum.design, key });
  await writeFile(join(dir, "first.html"), "changed after the dialog opened");
  await assert.rejects(confirmDelete(ticket, true, async () => false));
  assert.equal(await readFile(join(dir, "first.html"), "utf8"), "changed after the dialog opened");
});
