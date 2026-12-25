import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { checkAdditions, checkBaseline, changes, checkRebuilt, searchVersion, searchChecks, checkWorkbook, exportedFile } from "../scripts/upgrade.mjs";

test("the upgrade report names every changed or removed baseline file on the first line", () => {
  const files = ["Northwind/artifacts/documents/opening.md", "plugin-data/paseo-artifacts/personal.json"];
  const before = Object.fromEntries(files.map(file => [file, "old"]));
  const after = Object.fromEntries(files.map(file => [file, "new"]));
  for (const [state, snapshot] of [["changed", after], ["removed", {}]]) {
    assert.throws(() => checkBaseline(changes(before, snapshot)), error =>
      error.message.split("\n")[0] === "Baseline files " + state + ": " + files.join(", "));
  }
  checkBaseline(changes(before, after), files);
});

test("upgrade comparison exempts only rebuilt gallery and search files and never exempts deletions", () => {
  const gallery = "plugin-data/paseo-artifacts/gallery/";
  const key = "a".repeat(64);
  const cache = gallery + key + ".json";
  const search = gallery + "search-" + key + ".txt";
  const before = {
    [cache]: "old", [search]: "old", [gallery + "other.json"]: "old",
    "workspace/artifacts/gallery/index.json": "old", "plugin-data/paseo-artifacts/personal.json": "old",
    "workspace/artifacts/documents/guide.md": "same",
  };
  const after = { ...before, [cache]: "new", [search]: "new", [gallery + "other.json"]: "new",
    "workspace/artifacts/gallery/index.json": "new", "plugin-data/paseo-artifacts/exports.json": "new" };
  delete after["plugin-data/paseo-artifacts/personal.json"];
  assert.deepEqual(changes(before, after), {
    added: ["plugin-data/paseo-artifacts/exports.json"],
    removed: ["plugin-data/paseo-artifacts/personal.json"],
    changed: [gallery + "other.json", "workspace/artifacts/gallery/index.json"],
    caches: [cache, search],
  });
  delete after[cache];
  assert.ok(changes(before, after).removed.includes(cache));
});

test("each search cache version is recognised for its own artifact type", () => {
  const header = version => createHash("sha256").update(version + ":stamp").digest("hex");
  for (const version of ["text-v1", "text-v2", "text-v3"]) {
    assert.equal(searchVersion(header(version), "stamp"), version);
    assert.equal(searchVersion(header(version), "stamp", true), version); // Decks before deck-v4.
  }
  assert.equal(searchVersion(header("text-v4"), "stamp"), "text-v4");
  assert.equal(searchVersion(header("text-v4"), "stamp", true), undefined); // Decks moved to deck-v4 first.
  assert.equal(searchVersion(header("deck-v4"), "stamp", true), "deck-v4");
  assert.equal(searchVersion(header("deck-v4"), "stamp"), undefined);
  assert.equal(searchVersion("stale", "stamp", true), undefined);
});

test("upgrade search checks label speaker notes as the deck's index does", () => {
  const notes = version => searchChecks(version).find(([, phrase]) => phrase === "busiest midday services")?.[2];
  assert.equal(notes("text-v1"), undefined);
  assert.equal(notes("text-v2"), undefined);
  assert.equal(notes("text-v3"), "Text");
  assert.equal(notes("deck-v4"), "Notes");
  for (const version of ["text-v1", "deck-v4"]) {
    const queries = searchChecks(version);
    assert.ok(queries.some(([title, phrase, label]) => title === "Crew guide" && phrase === "record the delay" && label === "Text"));
    assert.ok(queries.some(([title, phrase, label]) => title === "Ticket sales" && phrase === "Pine Bay" && label === "Text"));
  }
});

test("reload must rebuild exactly the caches whose own version or gallery schema changed", () => {
  const info = (deck, sheetSchema = "v7", text = "text-v3") => ({
    name: "gallery.json",
    indexes: {
      "deck.txt": { title: "Launch plan", version: deck, schema: "v5" },
      "sheet.txt": { title: "Ticket sales", version: text, schema: sheetSchema },
      "archive.txt": { title: "Winter service", version: text },
    },
  });
  const now = info("deck-v4");
  assert.deepEqual(checkRebuilt(["deck.txt"], info("text-v3"), now), ["Launch plan search text-v3 → deck-v4"]);
  assert.deepEqual(checkRebuilt([], now, now), []);
  assert.deepEqual(checkRebuilt(["archive.txt", "sheet.txt"], now, info("deck-v4", "v7", "text-v4")), [
    "Ticket sales search text-v3 → text-v4", "Winter service search text-v3 → text-v4",
  ]);
  assert.equal(checkRebuilt(["archive.txt", "deck.txt", "gallery.json", "sheet.txt"], info("text-v1", "v5", "text-v1"), now).length, 4);
  // A gallery schema is part of the live fingerprint, so that index is rebuilt too.
  assert.equal(checkRebuilt(["gallery.json", "sheet.txt"], info("deck-v4", "v5"), now).length, 2);
  for (const [actual, before, message] of [
    [["deck.txt", "sheet.txt"], info("text-v3"), "Unexpected cache changes during reload: rebuilt sheet.txt"],
    [["deck.txt", "gallery.json"], info("text-v3"), "Unexpected cache changes during reload: rebuilt gallery.json"],
    [["archive.txt"], now, "Unexpected cache changes during reload: rebuilt archive.txt"],
    [[], info("text-v3"), "Unexpected cache changes during reload: not rebuilt deck.txt"],
  ]) assert.throws(() => checkRebuilt(actual, before, now), { message });
});

test("upgrade requires the old workbook to survive regardless of export records", () => {
  const workbook = { hash: "original", ino: 42n, mtimeNs: 123n };
  assert.doesNotThrow(() => checkWorkbook(workbook, { ...workbook }));
  for (const change of [{ hash: "different" }, { ino: 44n }, { mtimeNs: 999n }])
    assert.throws(() => checkWorkbook(workbook, { ...workbook, ...change }));
});

test("reload refuses unexpected new files, including unrecognised gallery files", () => {
  const gallery = "plugin-data/paseo-artifacts/gallery/";
  const key = "b".repeat(64);
  const cache = gallery + key + ".json";
  const search = gallery + "search-" + key + ".txt";
  const expected = [cache, search];
  checkAdditions([cache, search], expected);
  for (const file of ["Northwind/artifacts/notes.txt", "plugin-data/paseo-artifacts/exports.json",
    gallery + "unexpected.json", gallery + "c".repeat(64) + ".json"]) {
    assert.throws(() => checkAdditions([cache, file], expected), /Unexpected new files/);
  }
});

test("each export message names its own new file, and any other new file still fails", () => {
  const files = {
    docx: "artifacts/documents/crew-guide.docx",
    xlsx: "artifacts/spreadsheets/forecast/ticket-sales.xlsx",
    pptx: "artifacts/designs/launch/launch-plan.pptx",
  };
  const written = Object.entries(files).map(([extension, file]) => exportedFile("Saved " + file, extension));
  const added = Object.values(files).map(file => "Northwind/" + file);
  checkAdditions(added, written);
  assert.throws(() => checkAdditions([...added, "Northwind/artifacts/documents/other.docx"], written), {
    message: "Unexpected new files: Northwind/artifacts/documents/other.docx",
  });
});
