import "./home";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { storePoster } from "../server/posters";
import { sourceRevision } from "../server/files";

test("fit uses the measured pane width and adds only static CSS", async () => {
  const { fitBoard } = await import("../client/fit-board");
  const board = { width: 1440, height: 960, html: "<html><body><h1>Lisbon</h1></body></html>" };
  assert.equal(fitBoard(board, 0), null);
  assert.equal(fitBoard(board, Number.NaN), null);
  for (const width of [360, 390, 1440, 1920]) {
    const fitted = fitBoard(board, width)!;
    assert.equal(fitted.scale, width / 1440);
    assert.equal(fitted.height, Math.ceil((width * 960) / 1440));
    assert.ok(fitted.html.includes("width:1440px"));
    assert.ok(fitted.html.includes("zoom:" + fitted.scale));
    assert.match(fitted.html, /<h1>Lisbon<\/h1>/);
    assert.doesNotMatch(fitted.html, /<script|postMessage|https?:|@import/i);
  }
});

test("the phone RPC returns only one validated board or the matching inert still, never interactive source", async (t) => {
  const { readBoard } = await import("../server/read-board");
  const root = await mkdtemp(join(tmpdir(), "ph1-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "artifacts/designs/travel");
  await mkdir(dir, { recursive: true });
  const live =
    '<html><body data-art-id="trip"><script>throw Error("must not run")</script></body></html>';
  const html = '<html><body data-art-id="trip">Lisbon</body></html>';
  const boards = ["cover", "bad", "run"].map((id, i) => ({
    id,
    title: id,
    file: id + ".html",
    mode: i === 2 ? "interactive" : "static",
    width: 900,
    height: 600,
  }));
  await writeFile(join(dir, "design.json"), JSON.stringify({ title: "Trip", boards }));
  for (const board of boards)
    await writeFile(join(dir, board.file), board.id === "cover" ? html : live);
  const first = await readBoard(root, "travel", 0);
  assert.deepEqual(first.labels, ["cover", "bad", "run"]);
  assert.deepEqual(first.capture, { html, width: 900, height: 600 });
  assert.equal((await readBoard(root, "travel", 1)).capture, null);
  assert.equal((await readBoard(root, "travel", 2)).capture, null);
  const still = { html: html.replace("Lisbon", "Frozen"), width: 900, height: 600 };
  await storePoster(root, "travel", "run", sourceRevision(live), still);
  const result = await readBoard(root, "travel", 2);
  assert.deepEqual(result.capture, still);
  assert.doesNotMatch(JSON.stringify(result), /script|must not run/);
  await writeFile(join(dir, "run.html"), live.replace("Error", "TypeError"));
  assert.equal((await readBoard(root, "travel", 2)).capture, null);
  await assert.rejects(readBoard(root, "../travel", 0));
});

test("archived board reader uses the stored snapshot and exact still after the original disappears", async () => {
  const { home } = await import("./home");
  const { initialize, publish } = await import("../server/store");
  const { archive, archived } = await import("../server/revisions");
  const { readArchive } = await import("../server/library");
  const { realpath } = await import("node:fs/promises");
  const root = await realpath(await mkdtemp(join(home, "original-")));
  const project = "Ferries";
  const key = await initialize(root, "Island", project);
  const html = '<html><body><h1 data-art-id="heading">Island ferry</h1></body></html>';
  const controls = { accent: "#3399aa", spacing: 34 };
  const still = { html, width: 840, height: 540 };
  await publish(
    root,
    key,
    html,
    undefined,
    { id: "trip", title: "Trip", width: 840, height: 540 },
    undefined,
    project,
    controls,
  );
  const js = html.replace("</body>", '<script>throw Error("no")</script></body>');
  await publish(
    root,
    key,
    js,
    undefined,
    { id: "time", title: "Time", width: 840, height: 540, mode: "interactive" },
    undefined,
    project,
  );
  await storePoster(root, key, "time", sourceRevision(js), still);
  await rm(root, { recursive: true });
  await archive(project, root, "Trips");
  const [item] = await archived(project);
  assert.deepEqual((await readArchive(item, 0)).controls, controls);
  assert.deepEqual((await readArchive(item, 0)).capture, still);
  assert.deepEqual((await readArchive(item, 1)).capture, still);
  await assert.rejects(readArchive({ ...item, snapshot: "0".repeat(64) }, 0));
});

test("the read-only view applies the design's saved colour and spacing without a script", async () => {
  const { fitBoard } = await import("../client/fit-board");
  const b = {
    width: 900,
    height: 600,
    html: "<html><head><style>:root{--brand:#abc;--gap:8px}</style></head><body>Island</body></html>",
  };
  const result = fitBoard(b, 360, { accent: "#223344", spacing: 17 })!;
  assert.match(result.html, /--brand:#223344!important/);
  assert.match(result.html, /--gap:17px!important/);
  assert.doesNotMatch(result.html, /<script/);
});
