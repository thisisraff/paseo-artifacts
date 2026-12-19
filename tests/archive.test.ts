import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import * as store from "../server/store";
import * as history from "../server/revisions";
test("archive restores from snapshots after the source disappears, restricted to its project", async () => {
  const source = await mkdtemp(join(home, "original-"));
  const dest = await mkdtemp(join(home, "restore-"));
  const project = "travel";
  const key = await store.initialize(source, "Lisbon", project);
  const html = '<html><body><h1 data-art-id="day">Sunny</h1></body></html>';
  const controls = { accent: "#118833", spacing: 18 };
  await store.publish(source, key, html, undefined, undefined, undefined, project, controls);
  await store.updatePins(source, key, project, {
    kind: "pin",
    board: "first",
    element: "day",
    text: "A change",
    u: 0,
    v: 1,
  });
  await store.moveBoard(
    source,
    key,
    "first",
    (await store.preview(source, key, project)).revision,
    { x: 91, y: 17 },
    project,
  );
  await store.updatePins(source, key, project, {
    kind: "receive",
    id: "ask",
    pins: [{ pin: 1, generation: 0 }],
  });
  const latest = html.replace("Sunny", "Sunrise");
  await store.publish(
    source,
    key,
    latest,
    undefined,
    undefined,
    store.sourceRevision(html),
    project,
    undefined,
    "turn",
  );
  await store.updatePins(source, key, project, {
    kind: "resolve",
    id: "ask",
    batch: "turn",
    resolutions: [{ pin: 1, note: "Changed the title" }],
  });
  const original = JSON.parse(
    await readFile(join(source, "artifacts/designs", key, "design.json"), "utf8"),
  );
  await rm(source, { recursive: true });
  await history.archive(project, source, "Old trip");
  assert.deepEqual(await history.archived("other"), []);
  const [snapshot] = await history.archived(project);
  assert.equal(snapshot.title, "Lisbon");
  await assert.rejects(store.restoreDesign(dest, "other", snapshot));
  await mkdir(join(dest, "artifacts/designs", key), { recursive: true });
  const restored = await store.restoreDesign(dest, project, snapshot);
  assert.notEqual(restored, key);
  const current = await store.preview(dest, restored, project);
  assert.equal(current.boards[0].html, latest);
  assert.equal(current.boards[0].x, 91);
  assert.deepEqual(current.controls, controls);
  assert.equal(current.pins[0].resolution, "Changed the title");
  assert.equal(current.pins[0].text, "A change");
  assert.equal(
    JSON.parse(await readFile(join(dest, "artifacts/designs", restored, "design.json"), "utf8"))
      .artifactId,
    original.artifactId,
  );
  await assert.rejects(store.restoreDesign(dest, project, snapshot));
});

test("archived documents list their last heading and restore the latest bytes without clobbering names", async () => {
  const { writeFile } = await import("node:fs/promises");
  const { inspectDocument, saveDocument, documentRoot } = await import("../server/documents");
  const root = await mkdtemp(join(home, "notes-"));
  const dest = await mkdtemp(join(home, "destination-"));
  const project = "writing";
  const key = "notes.md";
  await writeFile(join(await documentRoot(root, true), key), "# Before");
  const { revision } = await inspectDocument(root, project, key);
  const latest = "# After\n\nLast paragraph";
  await saveDocument(root, project, key, revision, latest);
  await rm(root, { recursive: true });
  await history.archive(project, root, "Drafts");
  const [item] = await history.archived(project);
  assert.equal(item?.type, "document");
  assert.equal(item.name, "Drafts");
  assert.equal(item.title, "After");
  const dir = await documentRoot(dest, true);
  await writeFile(join(dir, key), "Keep me");
  const { restoreDocument } = await import("../server/restore-document");
  await assert.rejects(restoreDocument(dest, project, { ...item, snapshot: "0".repeat(64) }));
  const result = await restoreDocument(dest, project, item);
  assert.equal(result.renamed, true);
  assert.equal(await readFile(join(dir, key), "utf8"), "Keep me");
  assert.equal(await readFile(join(dir, result.key), "utf8"), latest);
  assert.equal((await history.documentHistory(project, dest, result.key)).id, item.artifactId);
});
