import type { PluginServerContext } from "@getpaseo/plugin/server";
import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { initialize, preview, publish, sourceRevision } from "../server/store";
import { archive, archived } from "../server/revisions";
import { browse, archiveCards, setStar } from "../server/gallery-marks";
import { initializeSpreadsheet, readSpreadsheet, editSpreadsheet } from "../server/spreadsheet";
import { listGallery } from "../shared/gallery";
import { newerMessage } from "../shared/storage";

const data = join(home, "plugin-data/paseo-artifacts");
const personal = join(data, "personal.json");
const newer = /Made with a newer Artifacts/;
const json = async (path: string) => JSON.parse(await readFile(path, "utf8"));
const page = '<html><body><h1 data-art-id="name">Hello</h1></body></html>';

async function fixture() {
  const root = await mkdtemp(join(home, "versions-"));
  const key = await initialize(root, "Travel");
  const design = join(root, "artifacts/designs", key, "design.json");
  const id = (await json(design)).artifactId;
  const sheet = await initializeSpreadsheet(root, "Budget");
  const spreadsheet = join(root, "artifacts/spreadsheets", sheet, "spreadsheet.json");
  const project = join(data, sourceRevision(root));
  const log = join(project, id, "log.json");
  const marker = join(project, "archived", sourceRevision(root));
  return { root, key, design, sheet, spreadsheet, log, marker, id };
}

test("each persistent JSON format stamps its version, including the archive marker and personal wrapper", async () => {
  const { root, id, design, spreadsheet, log, marker } = await fixture();
  await setStar(id, true);
  await archive(root, root, "Studio");
  for (const path of [design, spreadsheet, log, marker, personal])
    assert.equal((await json(path)).version, 1, path);
  assert.equal((await json(personal)).records[id].starred, true);
});

test("newer manifests are identified, excluded from edits, and leave adjacent files usable", async () => {
  const { root, key, design, sheet, spreadsheet } = await fixture();
  const base = (await readSpreadsheet(root, sheet)).revision;
  await initialize(root, "Still works");
  const bytes = '{"version":2,"experimental":true}';
  await writeFile(design, bytes);
  await writeFile(spreadsheet, bytes);
  const items = listGallery.output.parse(await browse(root, root));
  assert.equal(items.filter((i) => i.broken && i.newer).length, 2);
  assert.ok(items.some((i) => i.title === "Still works" && !i.broken));
  await assert.rejects(preview(root, key), newer);
  await assert.rejects(publish(root, key, page), newer);
  await assert.rejects(editSpreadsheet(root, root, sheet, base, []), newer);
  for (const path of [design, spreadsheet]) assert.equal(await readFile(path, "utf8"), bytes);
});

test("a newer log blocks publication before any file changes, and a newer archive marker survives re-archive", async () => {
  const { root, key, log, marker, design } = await fixture();
  await archive(root, root, "Studio");
  const bytes = JSON.stringify({ ...await json(log), version: 2 });
  const before = await readFile(design);
  await writeFile(log, bytes);
  await assert.rejects(publish(root, key, page), newer);
  assert.deepEqual(await readFile(design), before);
  assert.equal(await readFile(log, "utf8"), bytes);
  const future = JSON.stringify({ ...await json(marker), version: 40 });
  await writeFile(marker, future);
  await assert.rejects(archive(root, root, "Changed"), newer);
  assert.equal(await readFile(marker, "utf8"), future);
});

test("newer or corrupt preferences never hide live or archived work or get reset by a scan or star", async () => {
  const { root, key, id } = await fixture();
  await archive(root, root, "Studio");
  for (const bytes of ['{"version":9}', "{", '{"version":1}', '{"version":1,"records":null}']) {
    await writeFile(personal, bytes);
    const items = await browse(root, root);
    assert.equal(items.find((i) => i.key === key)?.starred, false);
    assert.equal((await archiveCards(await archived(root)))[0].starred, false);
    await assert.rejects(setStar(id, true), bytes.includes(":9") ? newer : /personal.json/);
    assert.equal(await readFile(personal, "utf8"), bytes);
  }
  await unlink(personal);
});

test("a newer log without a name identifies the skipped artifact by its archived title", async () => {
  const { root, log, design, id } = await fixture();
  await archive(root, root, "Studio");
  const title = (await json(design)).title;
  const bytes = JSON.stringify({ ...await json(log), version: 2 });
  await writeFile(log, bytes);
  await unlink(design);
  const messages: string[] = [];
  const protectedCard = (await archived(root, message => messages.push(message))).find((card) => card.artifactId === id)!;
  assert.equal(protectedCard.damage?.blocked, newerMessage);
  assert.equal(protectedCard.title, title);
  assert.deepEqual(messages, [`Skipped artifact ${title} · ${newerMessage}`]);
  assert.equal(await readFile(log, "utf8"), bytes);
});

test("Library RPC reports unsupported storage without dropping readable archives", async () => {
  const { default: register } = await import("../index.server");
  const { listArchived } = await import("../shared/library");
  const first = await fixture();
  const second = await fixture();
  await archive(first.root, first.root, "One");
  await archive(second.root, second.root, "Two");
  await writeFile(first.marker, JSON.stringify({ ...await json(first.marker), version: 2 }));
  let list!: () => Promise<unknown>;
  register({
    registerSettings: () => ({ read: async () => ({ status: "ready", values: { automatic: true } }) }),
    addHook: () => () => {},
    handle(contract: { name: string }, handler: (args: unknown) => Promise<unknown>) {
      if (contract.name === listArchived.name) list = () => handler({ includeWarnings: true });
    },
  } as unknown as PluginServerContext);
  const response = listArchived.output.parse(await list());
  assert.ok(!Array.isArray(response));
  assert.match(response.warnings.join(" "), newer);
  assert.match(response.warnings.join(" "), /One/);
  const third = await fixture();
  await archive(third.root, third.root, "Three");
  const snapshot = (await json(third.log)).entries.at(-1).after;
  await writeFile(third.log, '{"version":2}');
  const messages: string[] = [];
  await archived(third.root, (message) => messages.push(message));
  assert.ok(messages.some((message) => message.includes("Skipped artifact Travel")));
  const objects = join(third.log, "..", "objects");
  await unlink(join(objects, snapshot));
  messages.length = 0;
  await archived(third.root, (message) => messages.push(message));
  assert.ok(messages.some((message) => message.includes("Skipped artifact Travel")));
  // The marker retains the workspace key even after every object is gone.
  for (const name of await readdir(objects)) await writeFile(join(objects, name), "broken");
  messages.length = 0;
  await archived(third.root, (message) => messages.push(message));
  assert.ok(messages.some((message) => message.includes(third.key)));
  const legacy = await json(third.marker);
  delete legacy.copies;
  await writeFile(third.marker, JSON.stringify(legacy));
  messages.length = 0;
  await archived(third.root, (message) => messages.push(message));
  assert.ok(messages.some((message) => message.includes(third.id)));
  assert.ok(response.items.some((item) => item.artifactId === second.id));
  await writeFile(personal, "{");
  const corrupt = listArchived.output.parse(await list());
  assert.ok(!Array.isArray(corrupt));
  assert.match(corrupt.warnings.join(" "), /personal.json/);
  assert.ok(corrupt.items.some((item) => item.artifactId === second.id && !item.starred));
});

test("a newer sibling log cannot hide an existing Markdown history or fork a newer one", async () => {
  const { commit, documentHistory } = await import("../server/revisions");
  const { documentRoot } = await import("../server/documents");
  const root = await mkdtemp(join(home, "documents-"));
  const dir = await documentRoot(root, true);
  const ids = ["11111111-0000-4000-8000-000000000000", "22222222-0000-4000-8000-000000000000"];
  for (const id of ids)
    await commit(dir, root, root, id, "create", {}, { [id + ".md"]: "# Text" });
  const project = join(data, sourceRevision(root));
  const [first, second] = await readdir(project);
  await writeFile(join(project, first, "log.json"), '{"version":2}');
  assert.equal((await documentHistory(root, root, second + ".md")).id, second);
  await assert.rejects(documentHistory(root, root, first + ".md"), newer);
});
