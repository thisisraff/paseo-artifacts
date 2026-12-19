import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { archive, archived } from "../server/revisions";
import { archiveCards, browse, markOpen } from "../server/gallery-marks";
import { continueIn, readArchive } from "../server/library";
import { moveBoard, preview, sourceRevision } from "../server/store";
import { readSpreadsheet, editSpreadsheet } from "../server/spreadsheet";
import { inspectDocument } from "../server/documents";
import { formatSchema } from "../shared/library";

// Read committed bytes, never regenerate expected data with the code under test.
const fixture = join("fixtures", "v0.1.0");
const project = "coast";
const store = join(home, "plugin-data/paseo-artifacts");
const oldRoot = "/synthetic/coast";
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));

test("v0.1.0 stored history, stars and an archived deck survive upgrade, Continue and another write", async () => {
  await cp(join(fixture, "store"), store, { recursive: true });
  const root = await mkdtemp(join(home, "continued-"));
  const [item] = await archiveCards(await archived(project));
  assert.equal(item.kind, "deck");
  assert.equal(item.starred, true);
  assert.equal(item.name, "Harbor");
  assert.match((await readArchive(item, 0)).capture?.html ?? "", /Harbor lights/);
  const dir = join(store, sourceRevision(project), item.artifactId);
  const logPath = join(dir, "log.json");
  const marker = join(store, sourceRevision(project), "archived", sourceRevision(oldRoot));
  const original = (await json(logPath)).entries[0];
  assert.equal(item.snapshot, original.after);
  const objects = join(dir, "objects");
  const names = await readdir(objects);
  // Also support installations from before explicit version stamps.
  for (const file of [marker, logPath]) {
    const { version, ...legacy } = await json(file);
    assert.equal(version, 1);
    await writeFile(file, JSON.stringify(legacy));
  }
  const prefs = join(store, "personal.json");
  const { records } = await json(prefs);
  await writeFile(prefs, JSON.stringify(records));
  const [legacy] = await archiveCards(await archived(project));
  assert.equal(legacy.starred, true);
  assert.equal(legacy.snapshot, item.snapshot);
  const { key } = await continueIn({ archive: legacy }, { root, project }, async () => false);
  const view = await preview(root, key, project);
  assert.equal(view.boards[0].notes, "Watch the tide");
  await markOpen(root, project, formatSchema.enum.design, key);
  await archive(project, oldRoot, "Harbor");
  for (const file of [logPath, marker, prefs]) assert.equal((await json(file)).version, 1);
  assert.deepEqual((await json(logPath)).entries[0], original);
  assert.equal((await json(prefs)).records[item.artifactId].starred, true);
  for (const name of names) assert.equal(sourceRevision(await readFile(join(objects, name), "utf8")), name);
  assert.match((await readArchive(item, 0)).capture?.html ?? "", /Harbor lights/);
});

test("legacy workspace files are read unchanged and stamped only on a manifest write", async () => {
  const root = await mkdtemp(join(home, "legacy-"));
  await cp(join(fixture, "workspace"), root, { recursive: true });
  const files = join(root, "artifacts");
  const design = join(files, "designs/map/design.json");
  const sheet = join(files, "spreadsheets/fares/spreadsheet.json");
  const md = join(files, "documents/packing.md");
  const before = await Promise.all([design, sheet, md].map((file) => readFile(file)));
  assert.equal((await browse(root, root)).length, 3);
  const board = await preview(root, "map");
  const book = await readSpreadsheet(root, "fares");
  assert.equal((await inspectDocument(root, root, "packing.md")).title, "Packing");
  assert.deepEqual(await Promise.all([design, sheet, md].map((file) => readFile(file))), before);
  await moveBoard(root, "map", "port", board.revision, { x: 20, y: 10 });
  await editSpreadsheet(root, root, "fares", book.revision, [
    { op: "insertRows", sheet: "Fares", before: 2, rows: [["Bus", "3"]] },
  ]);
  assert.equal((await json(design)).version, 1);
  assert.equal((await json(design)).boards[0].x, 20);
  assert.equal((await json(sheet)).version, 1);
  assert.equal((await json(sheet)).sheets[0].cellFormats.B3, "0.00");
  assert.deepEqual(await readFile(md), before[2]);
});
