import "./home.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateDemo, seedDemo } from "../scripts/demo.mjs";
import { manifestSchema } from "../shared/design.ts";
import { validateBoard } from "../server/board.ts";
import { readSpreadsheet } from "../server/spreadsheet.ts";

test("demo captures refuse machine names and login names without exposing them in diagnostics", async () => {
  const { privateText } = await import("../scripts/demo.mjs");
  const unsafe = text => privateText(text, "Atlas-7.example.org", "Harbor.User");
  for (const text of ["On Atlas-7.example.org", "Connected to ATLAS-7", "by harbor.user", "MacBook", "/Users/"])
    assert.equal(unsafe(text), true);
  assert.equal(unsafe("Harbor user guide · Northwind"), false);
});

test("video playback rejects private copy before typing or sending it without echoing it", async (t) => {
  const { forRecording } = await import("../scripts/demo.mjs");
  const safe = "Apply the pin and keep the illustration.";
  assert.equal(forRecording(safe), safe);
  const reason = { message: "Possible private text in the demo. Recording stopped." };
  for (const unsafe of ["/Users/example/input", "preview.local", "127.0.0.1"]) {
    assert.throws(() => forRecording(unsafe), reason);
  }
  const root = await mkdtemp(join(tmpdir(), "private-video-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const campaign = JSON.parse(await readFile("fixtures/northwind.json", "utf8"));
  campaign.slides[0].notes = "Internal notes from preview.local";
  await assert.rejects(seedDemo(root, campaign, { video: true }), reason);
  await assert.rejects(readFile(join(root, "artifacts/documents/opening.md")), { code: "ENOENT" });
});

test("Northwind uses one pin and keeps all scenery trees above the bridge", async () => {
  const { pinText } = await import("../scripts/demo.mjs");
  const fixture = JSON.parse(await readFile("fixtures/northwind.json", "utf8"));
  assert.match(pinText, /54-minute journey/);
  assert.equal(pinText, fixture.pin);
  assert.ok(fixture.trees.length > 0);
  for (const [, baseline] of fixture.trees) assert.ok(baseline < 375);
});

test("the release demo seeds a static pinnable board, five slides, Markdown and a working forecast", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "northwind-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  await seedDemo(root);
  const content = (...path) => readFile(join(root, "artifacts", ...path), "utf8");
  for (const key of ["coast", "launch"]) {
    const read = (name) => content("designs", key, name);
    const manifest = manifestSchema.parse(JSON.parse(await read("design.json")));
    assert.equal(manifest.boards.length, key === "launch" ? 5 : 1);
    assert.equal(manifest.kind, key === "launch" ? "deck" : undefined);
    for (const board of manifest.boards) {
      const ids = new Set();
      validateBoard(await read(board.file), ids);
      if (key === "coast") assert.ok(ids.has("headline"));
    }
  }
  assert.match(await content("documents", "opening.md"), /^# Crew guide\n/);
  const { rows } = await readSpreadsheet(root, "forecast");
  assert.equal(rows.length, 18);
  assert.equal(rows.at(-1).cells.F, "=SUM(F2:F17)");
  const booked = rows.slice(1, -1).reduce((sum, row) => sum + Number(row.cells.E), 0);
  assert.equal(rows.at(-1).values.F, "$" + (booked * 28).toLocaleString("en-US"));
});

test("demo generation runs Codex with its apps turned off", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "northwind-codex-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  const log = join(root, "argv");
  // Drains stdin so the prompt write cannot hit a closed pipe.
  await writeFile(join(root, "codex"), '#!/bin/sh\n/bin/cat >/dev/null\nprintf "%s\\n" "$@" >"$ARGV_LOG"\nexit 1\n', { mode: 0o755 });
  await assert.rejects(generateDemo(root, { PATH: root, ARGV_LOG: log }), /Demo generation failed/);
  assert.match(await readFile(log, "utf8"), /^--disable\napps$/m);
});

test("the video starts without a design so New artifact creates the only board", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "northwind-video-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  await seedDemo(root, undefined, { video: true });
  await assert.rejects(readFile(join(root, "artifacts/designs/coast/design.json")), { code: "ENOENT" });
  const deck = await readFile(join(root, "artifacts/designs/launch/design.json"), "utf8");
  assert.equal(JSON.parse(deck).boards.length, 5);
});

test("the recorded creation wait is capped without shortening other scenes", async () => {
  const { trimWait } = await import("../scripts/demo-film.mjs");
  assert.deepEqual([1, 2, 4, 6, 8].map(time => trimWait(time, 2, 6)), [1, 2, 2.5, 3, 5]);
  assert.equal(trimWait(5, 2, 2.5), 5);
});

test("the screencast preserves reading pauses and holds the last frame", async () => {
  const { frameList } = await import("../scripts/demo-film.mjs");
  // CDP sends changes only. The last frame needs an explicit hold until Stop.
  const list = frameList([500, 501, 504], 505);
  assert.deepEqual([...list.matchAll(/^duration (.*)$/gm)].map((m) => Number(m[1])), [1, 3, 1]);
  assert.equal(list.match(/file [^\n]+/g).length, 4);
});
