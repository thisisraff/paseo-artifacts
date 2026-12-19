import { home } from "./home";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { brotliCompressSync } from "node:zlib";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerSpreadsheets } from "../server/spreadsheet-tools";
import { undoSheet } from "../shared/spreadsheet";
import { packSheet, unpackSheet } from "../server/sheet-history";
import { sourceRevision as hash } from "../server/files";
import { continueIn } from "../server/library";
import { archive, archived, commit, previewHistory, version } from "../server/revisions";
import { editSpreadsheet, spreadsheetFolder, undoSpreadsheet } from "../server/spreadsheet";

const key = "orders";
const rows = "orders.jsonl";
const read = (path: string) => readFile(path, "utf8");
const large = '{"A":"Delivery","B":"Café"}\n'.repeat(3000);
async function fixture(text: string) {
  const root = await mkdtemp(join(home, "sheet-history-"));
  const dir = await spreadsheetFolder(root, key, true);
  const id = randomUUID();
  const manifest = JSON.stringify({
    artifactId: id,
    title: "Orders",
    sheets: [{ name: "Sales", file: rows }],
    version: 1,
  });
  const files = { "spreadsheet.json": manifest, [rows]: text };
  await commit(dir, root, root, id, "create", {}, files);
  const history = join(home, "plugin-data/paseo-artifacts", hash(root), id);
  const log = join(history, "log.json");
  const objects = join(history, "objects");
  const object = (value: string) => join(objects, hash(value));
  const edit = (base: string, value: string) =>
    editSpreadsheet(root, root, key, base, [
      { op: "set", sheet: "Sales", cell: "A1", values: [[value]] },
    ]);
  return {
    root,
    id,
    dir,
    log,
    objects,
    object,
    files,
    edit,
    base: version(files),
    working: join(dir, rows),
  };
}

test("sheets up to 64 KiB and large rows without net savings keep exact v1 objects", async () => {
  const boundary = '{"A":"Hello!!"}\n'.repeat(4096);
  assert.equal(Buffer.byteLength(boundary), 65536);
  const noisy = Array.from({ length: 4 }, (_, i) => {
    const bytes = createHash("shake256", { outputLength: 20000 }).update(String(i)).digest();
    const text = Array.from(bytes, (b) => String.fromCharCode(35 + (b % 90)))
      .join("")
      .replaceAll("\\", "~");
    return JSON.stringify({ A: text }) + "\n";
  }).join("");
  for (const raw of [boundary, noisy]) {
    const a = await fixture(raw);
    assert.equal(JSON.parse(await read(a.log)).version, 1);
    assert.equal(await read(a.object(raw)), raw);
  }
});

test("the exact 2 MB sheet fits, and a valid digest cannot bypass the decompression bound", async () => {
  const full = '{"A":"Hello!!"}\n'.repeat(125000);
  assert.equal(Buffer.byteLength(full), 2_000_000);
  assert.equal(await unpackSheet(await packSheet(full), hash(full)), full);
  const larger = full + "\n";
  const payload = brotliCompressSync(larger).toString("base64");
  await assert.rejects(
    unpackSheet("br1:" + hash(payload) + ":" + payload, hash(larger)),
    /spreadsheet history/i,
  );
});

test("compression preserves sheet identity and leaves the manifest raw", async () => {
  const b = await fixture(large);
  assert.equal(JSON.parse(await read(b.log)).version, 2);
  assert.ok((await stat(b.object(large))).size < Buffer.byteLength(large));
  const manifest = b.files["spreadsheet.json"];
  assert.equal(await read(b.object(manifest)), manifest);
  assert.equal(await read(b.working), large);
  const history = await previewHistory(b.root, b.id, hash(b.root));
  assert.deepEqual(await history!.files(b.base), b.files);
});

async function legacySheet() {
  const f = await fixture(large);
  // Recreate an old raw snapshot, including the original digest and index.
  const log = JSON.parse(await read(f.log));
  delete log.sheetObjects;
  await writeFile(f.log, JSON.stringify({ ...log, version: 1 }));
  await writeFile(f.object(large), large);
  return f;
}

test("repair keeps a large legacy object raw when the following edit upgrades the log", async () => {
  const f = await legacySheet();
  await writeFile(f.object(large), "damaged");
  await f.edit(f.base, "Shipped");
  assert.equal(await read(f.object(large)), large);
  assert.equal(JSON.parse(await read(f.log)).version, 2);
});

test("a raw v1 sheet upgrades on the first new compressed object, with Undo, Redo and archived Continue", async () => {
  const f = await legacySheet();
  const old = await read(f.log);
  const history = await previewHistory(f.root, f.id, hash(f.root));
  assert.deepEqual(await history!.files(f.base), f.files);
  assert.equal(await read(f.log), old);
  const changed = await f.edit(f.base, "Dispatched");
  const edited = await read(f.working);
  assert.equal(JSON.parse(await read(f.log)).version, 2);
  const objects = await readdir(f.objects);
  const encoded = await read(f.object(edited));
  assert.ok(encoded.length < edited.length);
  const undone = await undoSpreadsheet(f.root, f.root, key, changed.revision, "undo");
  assert.equal(undone.revision, f.base);
  assert.equal(await read(f.working), large);
  const redone = await undoSpreadsheet(f.root, f.root, key, f.base, "redo");
  assert.equal(redone.revision, changed.revision);
  assert.equal(await read(f.working), edited);
  await archive(f.root, f.root, "Depot");
  await rm(f.root, { recursive: true });
  const [item] = await archived(f.root);
  const dest = await mkdtemp(join(home, "continued-"));
  const copy = await continueIn(
    { archive: item },
    { root: dest, project: f.root },
    async () => false,
  );
  assert.equal(copy.artifactId, f.id);
  assert.equal(await read(join(await spreadsheetFolder(dest, copy.key), rows)), edited);
  assert.deepEqual((await readdir(f.objects)).sort(), objects.sort());
  assert.equal(await read(f.object(large)), large);
  assert.equal(await read(f.object(edited)), encoded);
});

for (const [encoding, source] of [["raw", '{"A":"Delivery"}\n'], ["br1", large]] as const) {
  test("an edit and Undo repair the exact current " + encoding + " sheet from disk", async () => {
    const f = await fixture(source);
    const damage = async (text: string) => {
      const object = f.object(text);
      const original = await read(object);
      assert.equal(original.startsWith("br1:"), encoding === "br1");
      // A valid envelope checksum around a broken Brotli stream exercises decompression.
      const body = Buffer.from("broken").toString("base64");
      await writeFile(object, encoding === "br1" ? "br1:" + hash(body) + ":" + body : "damaged");
      return async () => assert.equal(await read(object), original);
    };
    const checkFirst = await damage(source);
    const changed = await f.edit(f.base, "Shipped");
    await checkFirst();
    const edited = await read(f.working);
    const checkEdited = await damage(edited);
    const undo = await undoSpreadsheet(f.root, f.root, key, changed.revision, "undo");
    await checkEdited();
    assert.equal(await read(f.working), source);
    await undoSpreadsheet(f.root, f.root, key, undo.revision, "redo");
    assert.equal(await read(f.working), edited);
    assert.equal(JSON.parse(await read(f.log)).version, encoding === "br1" ? 2 : 1);
  });
}

test("Undo repairs an unchanged sheet shared by the current and target snapshots", async () => {
  const f = await fixture(large);
  const manifest = JSON.parse(f.files["spreadsheet.json"]);
  manifest.sheets.push({ name: "Totals", file: "totals.jsonl" });
  const files = { ...f.files, "spreadsheet.json": JSON.stringify(manifest), "totals.jsonl": '{"A":"1"}\n' };
  await commit(f.dir, f.root, f.root, f.id, "text", f.files, files);
  const changed = await editSpreadsheet(f.root, f.root, key, version(files), [
    { op: "set", sheet: "Totals", cell: "A1", values: [["2"]] },
  ]);
  await writeFile(f.object(large), "damaged");
  await undoSpreadsheet(f.root, f.root, key, changed.revision, "undo");
  assert.equal(await unpackSheet(await read(f.object(large)), hash(large)), large);
  assert.equal(await read(f.working), large);
  assert.equal(await read(join(f.dir, "totals.jsonl")), files["totals.jsonl"]);
});

test("neither a stale snapshot nor proposed content can repair a different disk hash", async () => {
  const f = await fixture(large);
  const changed = await f.edit(f.base, "Shipped");
  const current = await read(f.working);
  const log = await read(f.log);
  await writeFile(f.object(large), "damaged");
  const history = await previewHistory(f.root, f.id, hash(f.root));
  await assert.rejects(history!.files(f.base), (error: Error) => {
    assert.match(error.message, /spreadsheet history/i);
    assert.doesNotMatch(error.message, /intact/i);
    return true;
  });
  await assert.rejects(
    commit(f.dir, f.root, f.root, f.id, "text", f.files, { ...f.files, [rows]: current }),
    /sheet file.*intact/i,
  );
  await assert.rejects(f.edit(changed.revision, "Delivery"), /sheet file.*intact/i);
  assert.equal(await read(f.object(large)), "damaged");
  assert.equal(await read(f.working), current);
  assert.equal(await read(f.log), log);

  const workspace = { root: f.root, project: f.root };
  const copy = await continueIn(
    { ...workspace, type: "spreadsheet", key, artifactId: f.id }, workspace, async () => true,
  );
  assert.notEqual(copy.artifactId, f.id);
  assert.equal(await read(join(await spreadsheetFolder(f.root, copy.key), rows)), current);
});

test("repair compares original bytes even when the decoded sheet text matches", async () => {
  const text = '{"A":"\uFFFD"}\n';
  const f = await fixture(text);
  const changed = Buffer.concat([Buffer.from('{"A":"'), Buffer.from([240, 144, 128]), Buffer.from('"}\n')]);
  assert.equal(changed.toString(), text);
  await writeFile(f.working, changed);
  await writeFile(f.object(text), "damaged");
  await assert.rejects(f.edit(f.base, "Shipped"), /sheet file.*intact/i);
  assert.deepEqual(await readFile(f.working), changed);
  assert.equal(await read(f.object(text)), "damaged");
});

test("corrupt, swapped and oversized sheet objects stop Undo before any workspace or log write", async () => {
  const f = await fixture(large);
  const { revision } = await f.edit(f.base, "Changed");
  const current = await read(f.working);
  const log = await read(f.log);
  const encoded = await read(f.object(large));
  assert.ok(encoded.startsWith("br1:"));
  const oversized = brotliCompressSync(Buffer.alloc(2_100_000)).toString("base64");
  const paseo = {
    workspaces: {
      ref: () => ({ refresh: async () => true, directory: f.root, projectId: f.root }),
    },
  };
  let undo!: () => Promise<unknown>;
  registerSpreadsheets({
    handle(contract: { name: string }, handler: Function) {
      if (contract.name === undoSheet.name)
        undo = () =>
          handler({ workspaceId: "test", key, base: revision, action: "undo" }, { paseo });
    },
  } as unknown as PluginServerContext);
  for (const bad of [
    encoded + "???",
    await read(f.object(current)),
    "br1:" + hash(oversized) + ":" + oversized,
    "X".repeat(2_000_001),
  ]) {
    await writeFile(f.object(large), bad);
    const result = undoSheet.output.parse(await undo());
    assert.equal(result.status, "failed");
    assert.match(result.message, /spreadsheet history/i);
    assert.match(result.message, /sheet file.*intact/i);
    assert.match(result.message, /Continue in…/);
    assert.equal(await read(f.working), current);
    assert.equal(await read(f.log), log);
    assert.equal(await read(f.object(large)), bad);
  }
});

test("newer sheet logs refuse edits before modifying the store or working file", async () => {
  const f = await fixture(large);
  const objects = await readdir(f.objects);
  const newer = JSON.stringify({ ...JSON.parse(await read(f.log)), version: 3 });
  await writeFile(f.log, newer);
  await writeFile(f.object(large), "damaged");
  await assert.rejects(f.edit(f.base, "Updated"), /Made with a newer Artifacts/);
  assert.equal(await read(f.object(large)), "damaged");
  assert.equal(await read(f.log), newer);
  assert.equal(await read(f.working), large);
  assert.deepEqual(await readdir(f.objects), objects);
});

test("pruning drops unreferenced sheet objects and retains the oldest Undo target", async () => {
  const f = await fixture(large);
  let prev = f.files;
  let oldest = "";
  for (let n = 1; n <= 101; n++) {
    const next = { ...prev, [rows]: large.replace("Delivery", "Order " + n) };
    if (n === 1) oldest = next[rows];
    await commit(f.dir, f.root, f.root, f.id, "text", prev, next);
    prev = next;
  }
  await assert.rejects(stat(f.object(large)), { code: "ENOENT" });
  const history = await previewHistory(f.root, f.id, hash(f.root));
  assert.equal(history!.entries.length, 100);
  assert.equal((await history!.files(history!.entries[0].before))[rows], oldest);
  assert.equal((await readdir(f.objects)).length, 203);
});
