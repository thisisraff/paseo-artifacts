import { home } from "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { chmod, link, mkdtemp, readFile, readdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { archive, archived, recover } from "../server/revisions";
import { initialize, publish, sourceRevision } from "../server/store";
import { confirmDelete, prepareDelete } from "../server/delete";
import { continueIn, readArchive } from "../server/library";
import { listArchived } from "../shared/library";
import { gallery } from "../server/gallery";
import { searchArchives } from "../server/gallery-search";
import { recent } from "../shared/gallery";

const html = '<html><body><h1 data-art-id="title">Northwind</h1></body></html>';
const workspace = () => mkdtemp(join(home, "damaged-"));
async function fixture() {
  const root = await workspace();
  const project = sourceRevision(root);
  const key = await initialize(root, "Coast", project);
  await publish(root, key, html, undefined, undefined, undefined, project);
  await archive(project, root, "Studio");
  await rm(root, { recursive: true });
  const list = async () => listArchived.output.parse(await archived(project));
  const current = async () => {
    const result = await list();
    assert.ok(Array.isArray(result) && result.length > 0);
    return result[0];
  };
  const item = await current();
  const base = join(home, "plugin-data/paseo-artifacts", sourceRevision(project));
  const dir = join(base, item.artifactId);
  const objects = join(dir, "objects");
  const file = join(objects, sourceRevision(html));
  return { current, item, project, dir, objects, file, log: join(dir, "log.json"),
    marker: join(base, "archived", item.workspace) };
}
const gone = async () => false;

for (const problem of ["log", "index", "board"]) {
  test("a damaged " + problem + " stays visible, with size and identity, until confirmed deletion", async () => {
    const f = await fixture();
    if (problem === "log") await writeFile(f.log, "{");
    else await unlink(problem === "index" ? join(f.objects, f.item.snapshot) : f.file);
    const card = await f.current();
    assert.equal(card.name, "Studio");
    assert.equal(card.title, "Coast");
    assert.match(card.damage!.reason, problem === "log" ? /history/i : /missing/i);
    assert.ok(card.damage!.bytes! > 0);
    assert.ok(!card.damage!.blocked);
    await assert.rejects(recover(f.project, card));
    const ticket = await prepareDelete({ archive: card });
    assert.ok((await readdir(f.dir)).length);
    await confirmDelete(ticket, true, gone);
    assert.deepEqual(await archived(f.project), []);
    await assert.rejects(readdir(f.dir), { code: "ENOENT" });
  });
}

for (const action of ["open", "continue", "delete"]) {
  test(action + " notices corrupt content on demand and the next listing reports the damage", async () => {
    const f = await fixture();
    await writeFile(f.file, "Modified");
    assert.equal((await f.current()).damage, undefined, "listing never verifies board bytes");
    const dest = { project: f.project, root: await workspace() };
    const source = { archive: f.item };
    await assert.rejects(action === "open" ? readArchive(f.item, 0)
      : action === "continue" ? continueIn(source, dest, gone) : prepareDelete(source));
    const bad = await f.current();
    assert.match(bad.damage!.reason, /integrity/i);
    assert.deepEqual(await readdir(dest.root), []);
    const ticket = await prepareDelete({ archive: bad });
    await writeFile(f.file, html);
    await assert.rejects(confirmDelete(ticket, true, gone));
    assert.equal((await f.current()).damage, undefined);
  });
}

test("a damaged copy coexists with a live sibling and Delete preserves shared history", async () => {
  const f = await fixture();
  const root = await workspace();
  const { key } = await continueIn({ archive: f.item }, { root, project: f.project }, gone);
  const other = html.replace("Northwind", "Workshop");
  await publish(root, key, other, undefined, undefined, sourceRevision(html), f.project);
  await unlink(f.file);
  const bad = await f.current();
  assert.ok(bad.damage);
  assert.equal(bad.name, "Studio");
  const live = { ...(await gallery(root))[0], key };
  assert.equal(live.artifactId, bad.artifactId);
  assert.equal(recent([{ id: "live", label: "Live", items: [live] }], [bad]).length, 2);
  await confirmDelete(await prepareDelete({ archive: bad }), true, async () => true);
  await archive(f.project, root, "Workshop");
  const good = await f.current();
  assert.equal((await readArchive(good, 0)).capture!.html, other);
  assert.equal((await archived(f.project)).length, 1);
});

test("a damaged copy cannot authorize removal of unknown files, links or changed history", async () => {
  const f = await fixture();
  await unlink(f.file);
  const card = await f.current();
  const prepare = () => prepareDelete({ archive: card });
  const keep = join(home, "keep.txt");
  await writeFile(keep, "Personal");
  for (const put of [
    (path: string) => writeFile(path, "Personal"),
    (path: string) => symlink(keep, path),
    (path: string) => link(keep, path),
  ]) {
    const ticket = await prepare();
    const extra = join(f.objects, "extra");
    await put(extra);
    await assert.rejects(confirmDelete(ticket, true, gone));
    assert.equal(await readFile(extra, "utf8"), "Personal");
    await unlink(extra);
  }
  const ticket = await prepare();
  await writeFile(f.log, (await readFile(f.log, "utf8")) + " ");
  await assert.rejects(confirmDelete(ticket, true, gone));
  await assert.rejects(prepareDelete({ archive: { ...card, workspace: "0".repeat(64) } }));
  assert.equal(await readFile(keep, "utf8"), "Personal");
});

test("newer versions and unprovable ownership remain protected even with a forged card", async () => {
  const f = await fixture();
  const marker = JSON.parse(await readFile(f.marker, "utf8"));
  delete marker.copies;
  await writeFile(f.marker, JSON.stringify(marker));
  for (const raw of ["{", '{"version":99}']) {
    await writeFile(f.log, raw);
    const card = await f.current();
    assert.ok(card.damage!.blocked);
    await assert.rejects(prepareDelete({ archive: { ...card, damage: { reason: "missing" } } }));
    assert.equal(await readFile(f.log, "utf8"), raw);
  }
});

test("a digest-shaped extra file cannot be swept when deleting damaged history", async () => {
  const f = await fixture();
  await unlink(f.file);
  const extra = join(f.objects, sourceRevision("my data"));
  await writeFile(extra, "my data");
  const card = await f.current();
  await assert.rejects(prepareDelete({ archive: card }));
  assert.equal(await readFile(extra, "utf8"), "my data");
});

test("a corrupt log cannot authorize a purge with another live or archived owner", async () => {
  const f = await fixture();
  const next = await workspace();
  await continueIn({ archive: f.item }, { root: next, project: f.project }, gone);
  await writeFile(f.log, "{");
  const card = await f.current();
  const ticket = await prepareDelete({ archive: card });
  await assert.rejects(confirmDelete(ticket, true, async () => true));
  assert.equal(await readFile(f.file, "utf8"), html);
});

test("archived sheets reuse their thumbnail without reading sheet rows until opened", async () => {
  const { initializeSpreadsheet, editSpreadsheet, readSpreadsheet } = await import("../server/spreadsheet");
  const { archiveCards, browse } = await import("../server/gallery-marks");
  const root = await workspace();
  const key = await initializeSpreadsheet(root, "Forecast");
  await editSpreadsheet(root, root, key, (await readSpreadsheet(root, key)).revision,
    [{ op: "insertRows", sheet: "Sheet1", before: 1, rows: [["Pier", "Tickets"]] }]);
  const [live] = await browse(root, root);
  const rows = await readFile(join(root, "artifacts/spreadsheets", key, "sheet1.jsonl"), "utf8");
  await archive(root, root, "Budget");
  await writeFile(join(home, "plugin-data/paseo-artifacts", sourceRevision(root), live.artifactId,
    "objects", sourceRevision(rows)), "corrupt");
  const [item] = await archiveCards(await archived(root));
  assert.equal(item.damage, undefined);
  assert.ok(item.still?.length);
  assert.deepEqual(item.still, live.still);
  await assert.rejects(readArchive(item, 0));
  assert.match((await archived(root))[0].damage!.reason, /integrity/);
});

test("a missing Markdown object falls back to the saved filename", async () => {
  const { inspectDocument, documentRoot } = await import("../server/documents");
  const root = await workspace();
  const name = "notes.md";
  await writeFile(join(await documentRoot(root, true), name), "# Draft");
  await inspectDocument(root, root, name);
  await archive(root, root, "Writing");
  const [item] = await archived(root);
  await unlink(join(home, "plugin-data/paseo-artifacts", sourceRevision(root), item.artifactId,
    "objects", sourceRevision("# Draft")));
  const [damaged] = await archived(root);
  assert.equal(damaged.title, name);
  assert.match(damaged.damage!.reason, /missing/);
});

test("a Markdown card reads only its heading and excerpt until the snapshot is requested", async () => {
  const { inspectDocument, documentRoot } = await import("../server/documents");
  const root = await workspace();
  const raw = "# Heading\n\n" + "schedule ".repeat(20000);
  await writeFile(join(await documentRoot(root, true), "guide.md"), raw);
  await inspectDocument(root, root, "guide.md");
  await archive(root, root, "Drafts");
  const [item] = await archived(root);
  await writeFile(join(home, "plugin-data/paseo-artifacts", sourceRevision(root), item.artifactId,
    "objects", sourceRevision(raw)), raw + "changed");
  const [listed] = await archived(root);
  assert.equal(listed.damage, undefined);
  assert.equal(listed.title, "Heading");
  await assert.rejects(readArchive(listed, 0));
  assert.match((await archived(root))[0].damage!.reason, /integrity/);
});

for (const problem of ["failed save", "missing older revision"])
  for (const shared of [false, true])
    test(`a healthy copy with a ${problem} can be deleted${shared ? " without touching another workspace" : ""}`, async () => {
      const root = await workspace();
      const project = sourceRevision(root);
      const key = await initialize(root, "Coast", project);
      await publish(root, key, html, undefined, undefined, undefined, project);
      const next = html.replace("Northwind", "Southwind");
      const save = () => publish(root, key, next, undefined, undefined, sourceRevision(html), project);
      const [{ artifactId }] = await gallery(root);
      const dir = join(home, "plugin-data/paseo-artifacts", sourceRevision(project), artifactId!);
      const objects = join(dir, "objects");
      if (problem === "failed save") {
        const folder = join(root, "artifacts/designs", key);
        await chmod(folder, 0o555);
        await assert.rejects(save());
        await chmod(folder, 0o755);
        assert.ok((await readdir(objects)).includes(sourceRevision(next)), "the save left an unused object");
      } else {
        await save();
        const { entries } = JSON.parse(await readFile(join(dir, "log.json"), "utf8"));
        await unlink(join(objects, entries[0].after));
      }
      await archive(project, root, "Studio");
      const [item] = await archived(project);
      assert.equal(item.damage, undefined);
      const other = await workspace();
      if (shared) await continueIn({ archive: item }, { root: other, project }, gone);
      const text = (await readArchive(item, 0)).capture!.html;
      await confirmDelete(await prepareDelete({ archive: item }), true, async () => shared);
      if (shared) {
        await archive(project, other, "Workshop");
        const [kept] = await archived(project);
        assert.equal(kept.name, "Workshop");
        assert.equal((await readArchive(kept, 0)).capture!.html, text);
        await confirmDelete(await prepareDelete({ archive: kept }), true, gone);
      }
      await assert.rejects(readdir(dir), { code: "ENOENT" });
    });

test("search and cards use the newest archived copy, and deleting it reveals the next, damaged or not", async () => {
  const project = await workspace();
  const board = (word: string) => html.replace("Northwind", word);
  const words = ["oldestferry", "middleferry", "newestferry"];
  let item;
  for (const [i, word] of words.entries()) {
    const root = await workspace();
    let key;
    if (item) ({ key } = await continueIn({ archive: item }, { root, project }, gone));
    else key = await initialize(root, "Coast", project);
    await publish(root, key, board(word), undefined, undefined,
      i ? sourceRevision(board(words[i - 1])) : undefined, project);
    await archive(project, root, word);
    [item] = await archived(project);
  }
  const objects = join(home, "plugin-data/paseo-artifacts", sourceRevision(project), item!.artifactId, "objects");
  const shown = async () => {
    const list = await archived(project);
    const cards = recent([], list);
    assert.equal(list.length, cards.length, "every listed copy has its own card");
    return cards.map(card => card.archive!.name + (card.archive!.damage ? " damaged" : ""));
  };
  assert.deepEqual(await shown(), ["newestferry"]);
  assert.deepEqual(await searchArchives("oldestferry"), []);
  assert.match((await searchArchives("newestferry"))[0].snippet, /newestferry/);
  await unlink(join(objects, sourceRevision(board("middleferry"))));
  const remove = async () => {
    const [copy] = await archived(project);
    await confirmDelete(await prepareDelete({ archive: copy }), true, gone);
  };
  await remove();
  assert.deepEqual(await shown(), ["middleferry damaged"]);
  await remove();
  assert.deepEqual(await shown(), ["oldestferry"]);
  assert.match((await searchArchives("oldestferry"))[0].snippet, /oldestferry/);
  await remove();
  assert.deepEqual(await shown(), []);
});
