import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { initialize, publish, sourceRevision, moveBoard } from "../server/store";
import { documentRoot, inspectDocument, saveDocument } from "../server/documents";
import { archive, archived } from "../server/revisions";
import { continueIn } from "../server/library";
import { forgetIfLast } from "../server/personal";
import { browse, archiveCards, markOpen, setStar } from "../server/gallery-marks";
import { formatSchema } from "../shared/library";

const workspace = () => mkdtemp(join(home, "stars-"));
const html = '<html><body><main data-art-id="time">Morning</main></body></html>';
const data = join(home, "plugin-data/paseo-artifacts");
test("stars and unread revisions survive cache loss, archive and Continue, forks start unstarred, only final deletion clears personal state", async () => {
  const root = await workspace(),
    project = "river";
  const key = await initialize(root, "Travel", project);
  const card = async () => (await browse(root, project))[0];
  const first = await card();
  assert.equal(first.updated, false);
  const id = first.artifactId;
  await publish(root, key, html, undefined, undefined, undefined, project);
  assert.equal((await card()).updated, true);
  await markOpen(root, project, formatSchema.enum.design, key);
  assert.equal((await card()).updated, false);
  const path = join(root, "artifacts/designs", key, "design.json");
  const before = await readFile(path, "utf8");
  await setStar(id, true);
  assert.equal(await readFile(path, "utf8"), before);
  await rm(join(data, "gallery"), { recursive: true });
  assert.equal((await card()).starred, true);
  await publish(
    root,
    key,
    html.replace("Morning", "Evening"),
    undefined,
    undefined,
    sourceRevision(html),
    project,
    undefined,
    "revise",
  );
  assert.equal((await card()).updated, true);
  await archive(project, root, "River");
  await rm(root, { recursive: true });
  const [item] = await archiveCards(await archived(project));
  assert.ok(item.starred && item.updated);
  const dest = { root: await workspace(), project };
  const restored = await continueIn({ archive: item }, dest, async () => false);
  assert.equal(restored.artifactId, id);
  const live = { ...dest, type: formatSchema.enum.design, key: restored.key, artifactId: id } as const;
  await markOpen(dest.root, project, formatSchema.enum.design, restored.key);
  assert.equal((await archiveCards(await archived(project)))[0].updated, true);
  const copy = await continueIn(live, dest, async () => true);
  const cards = await browse(dest.root, project);
  assert.ok(cards.find((c) => c.artifactId === id)?.starred);
  assert.equal(cards.find((c) => c.artifactId === copy.artifactId)?.starred, false);
  await forgetIfLast(id, async () => true);
  assert.equal((await browse(dest.root, project)).find((c) => c.artifactId === id)?.starred, true);
  await forgetIfLast(id, async () => false);
  assert.equal((await readFile(join(data, "personal.json"), "utf8")).includes(id), false);
});

test("outside edits and agent revisions mark a document, own saves advance seen, first open adopts a starred Markdown file", async () => {
  const root = await workspace(),
    project = "walk",
    key = "walk.md";
  const path = join(await documentRoot(root, true), key);
  const card = async () => (await browse(root, project))[0];
  await writeFile(path, "# First");
  const initial = await card();
  assert.equal(initial.updated, false);
  await setStar(initial.artifactId, true);
  await writeFile(path, "# Draft");
  assert.equal((await card()).updated, true);
  await markOpen(root, project, "document", key);
  const opened = await inspectDocument(root, project, key);
  assert.equal((await card()).starred, true);
  assert.equal((await card()).updated, false);
  const manual = await saveDocument(root, project, key, opened.revision, "# Own edit");
  assert.equal((await card()).updated, false);
  await saveDocument(root, project, key, manual, "# Revised", "revision");
  assert.equal((await card()).updated, true);
  await markOpen(root, project, "document", key);
  assert.equal((await card()).updated, false);
  await setStar((await card()).artifactId, false);
  assert.equal((await card()).starred, false);
});

test("manual design layout stays read, external HTML change marks it even with an unchanged manifest", async () => {
  const root = await workspace(),
    project = "canvas";
  const key = await initialize(root, "Schedule", project);
  await publish(root, key, html, undefined, undefined, undefined, project);
  const card = async () => (await browse(root, project))[0];
  assert.equal((await card()).updated, false);
  const dir = join(root, "artifacts/designs", key);
  const { version } = await import("../server/revisions");
  const rev = version({
    "design.json": await readFile(join(dir, "design.json"), "utf8"),
    "first.html": html,
  });
  await moveBoard(root, key, "first", rev, { x: 25, y: 25 }, project);
  assert.equal((await card()).updated, false);
  await writeFile(join(dir, "first.html"), html.replace("Morning", "Evening"));
  assert.equal((await card()).updated, true);
  await markOpen(root, project, formatSchema.enum.design, key);
  assert.equal((await card()).updated, false);
});

test("same-ID workspaces share stars but open, editor save and archive track each copy independently", async () => {
  const a = await workspace(),
    b = await workspace(),
    project = "twins";
  const key = await initialize(a, "Twins", project);
  await publish(a, key, html, undefined, undefined, undefined, project);
  await cp(join(a, "artifacts"), join(b, "artifacts"), { recursive: true });
  const card = async (root: string) => (await browse(root, project))[0];
  const id = (await card(a)).artifactId;
  await setStar(id, true);
  const evening = html.replace("Morning", "Evening");
  await writeFile(join(b, "artifacts/designs", key, "first.html"), evening);
  const sibling = await card(b);
  assert.equal(sibling.artifactId, id);
  assert.equal(sibling.starred, true);
  assert.equal(sibling.updated, false);
  await markOpen(b, project, formatSchema.enum.design, key);
  assert.equal((await card(a)).updated, false);
  const { version } = await import("../server/revisions");
  const rev = version({
    "design.json": await readFile(join(b, "artifacts/designs", key, "design.json"), "utf8"),
    "first.html": evening,
  });
  await moveBoard(b, key, "first", rev, { x: 40, y: 20 }, project);
  assert.equal((await card(b)).updated, false);
  assert.equal((await card(a)).updated, false);
  await publish(
    a,
    key,
    evening,
    undefined,
    undefined,
    sourceRevision(html),
    project,
    undefined,
    "revise",
  );
  assert.equal((await card(a)).updated, true);
  await cp(join(a, "artifacts"), join(b, "artifacts"), { recursive: true });
  await markOpen(b, project, formatSchema.enum.design, key);
  assert.equal((await card(a)).updated, true);
  await archive(project, a, "First");
  const [snapshot] = await archiveCards(await archived(project));
  assert.equal(snapshot.updated, true);
  assert.equal(snapshot.starred, true);
});

test("a legacy shared marker does not create a false update on a new copy or lose the star", async () => {
  const root = await workspace(),
    project = "legacy";
  await initialize(root, "Shelf", project);
  const id = (await browse(root, project))[0].artifactId;
  const path = join(data, "personal.json");
  const { records } = JSON.parse(await readFile(path, "utf8"));
  records[id] = { starred: true, seen: sourceRevision("sibling") };
  await writeFile(path, JSON.stringify(records));
  const [card] = await browse(root, project);
  assert.equal(card.starred, true);
  assert.equal(card.updated, false);
});

test("the chooser orders live artifacts by workspace visits, independent of edits and sibling copies", async () => {
  const { chooserRows } = await import("../client/workspace");
  const { listGallery } = await import("../shared/gallery");
  const a = await workspace();
  const b = await workspace();
  const project = "chooser";
  const first = await initialize(a, "First", project);
  const second = await initialize(a, "Second", project);
  await cp(join(a, "artifacts"), join(b, "artifacts"), { recursive: true });
  const { listDesigns } = await import("../server/designs");
  const rows = async (root: string) =>
    chooserRows(await listDesigns(root), listGallery.output.parse(await browse(root, project)));
  assert.ok((await rows(a)).every((item) => !item.openedAt));
  await markOpen(a, project, formatSchema.enum.design, second);
  await markOpen(a, project, formatSchema.enum.design, first);
  await markOpen(b, project, formatSchema.enum.design, second);
  await publish(a, second, html, undefined, undefined, undefined, project);
  const latest = await rows(a);
  assert.deepEqual(
    latest.map((item) => item.key),
    [first, second],
  );
  assert.ok(latest[0].openedAt! > latest[1].openedAt!);
  assert.equal((await rows(b))[0].key, second);
  assert.equal((await rows(b))[1].openedAt, undefined);
  const { records } = JSON.parse(await readFile(join(data, "personal.json"), "utf8"));
  const opened = (await browse(a, project)).find((item) => item.key === first)!;
  assert.equal(records[opened.artifactId].openedByWorkspace[sourceRevision(a)], latest[0].openedAt);
  await rm(join(a, "artifacts/designs", first), { recursive: true });
  assert.deepEqual(
    (await rows(a)).map((item) => item.key),
    [second],
  );
});
