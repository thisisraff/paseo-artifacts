import "./home";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir, realpath, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadPoster, storePoster } from "../server/posters";
import { sourceRevision } from "../server/files";
// @ts-expect-error Plain JS shared with the QA scripts.
import { launchChrome } from "../scripts/chrome.mjs";

test("a fixed board without viewport units needs only static CSS", async () => {
  const { fitBoard } = await import("../client/fit-board");
  const board = { width: 1440, height: 960, html: "<html><body><h1>Lisbon</h1></body></html>" };
  assert.equal(fitBoard(board, 0), null);
  assert.equal(fitBoard(board, Number.NaN), null);
  for (const width of [360, 390, 1440, 1920]) {
    const fitted = fitBoard(board, width)!;
    assert.equal(fitted.scale, width / 1440);
    assert.equal(fitted.height, Math.ceil((width * 960) / 1440));
    assert.ok(fitted.html.includes("width:1440px"));
    assert.ok(fitted.html.includes("transform:scale(" + fitted.scale + ")"));
    assert.match(fitted.html, /<h1>Lisbon<\/h1>/);
    assert.doesNotMatch(fitted.html, /<script|postMessage|https?:|@import/i);
  }
});

test("the phone returns a validated board or dated fallback without weakening desktop version checks", async (t) => {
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
  const { viewPage } = await import("../shared/board-view");
  const { posterDirectory } = await import("../server/revisions");
  const path = join(
    await posterDirectory(sourceRevision(await realpath(root)), false),
    sourceRevision(JSON.stringify(["travel", "run"])) + ".json",
  );
  const next = live.replace("Error", "TypeError");
  const latest = { ...still, html: html.replace("Lisbon", "Second version") };
  await writeFile(join(dir, "run.html"), next);
  await storePoster(root, "travel", "run", sourceRevision(next), latest);
  const saved = new Date("2026-04-01T10:00:00Z");
  await utimes(path, saved, saved);
  await writeFile(join(dir, "run.html"), live);
  const exact = viewPage.parse(await readBoard(root, "travel", 2));
  assert.deepEqual(exact.capture, still, "prefer a matching historical capture");
  assert.equal(exact.staleSavedAt, undefined);

  const revision = live.replace("Error", "RangeError");
  await writeFile(join(dir, "run.html"), revision);
  const older = viewPage.parse(await readBoard(root, "travel", 2));
  assert.deepEqual(older.capture, latest);
  assert.equal(older.staleSavedAt, saved.getTime());
  assert.equal(older.board, "run");
  assert.doesNotMatch(JSON.stringify(older), /script|must not run/);
  assert.equal(await loadPoster(root, "travel", "run"), null);
  assert.equal(await loadPoster(root, "travel", "run", sourceRevision(revision)), null);

  await writeFile(path, JSON.stringify({ revision: sourceRevision(next), ...latest, html: live }));
  assert.equal((await readBoard(root, "travel", 2)).capture, null);
  await writeFile(path, JSON.stringify(latest)); // No source hash on a legacy cache.
  assert.equal((await readBoard(root, "travel", 2)).capture, null);
  await assert.rejects(readBoard(root, "../travel", 0));
});

test("archived board reader uses the stored snapshot and exact still after the original disappears", async () => {
  const { home } = await import("./home");
  const { initialize, publish } = await import("../server/store");
  const { archive, archived } = await import("../server/revisions");
  const { readArchive } = await import("../server/library");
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
  const js = html.replace("<html>", '<html><head><meta name="viewport" content="width=device-width"></head>').replace("</body>", '<script>throw Error("no")</script></body>');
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
  const { inspectArchive } = await import("../shared/library");
  const page = inspectArchive.output.parse(await readArchive(item, 1));
  assert.deepEqual(page.reader, { page: { deviceWidth: true }, width: 840, height: 540 });
  assert.equal((await readArchive(item, 0)).reader?.page, undefined);
  assert.equal((await readArchive(item, 1, true)).reader, undefined);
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

test("the phone lays out existing stills at device width only when the source requests it", async (t) => {
  const { readBoard } = await import("../server/read-board");
  const { viewPage } = await import("../shared/board-view");
  const { fitBoard } = await import("../client/fit-board");
  const root = await mkdtemp(join(tmpdir(), "phone-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "artifacts/designs/coast");
  await mkdir(dir, { recursive: true });
  const board = { id: "map", file: "map.html", width: 1200, height: 1900 };
  const meta = '<META content="initial-scale=1, WIDTH = device-width" name=Viewport>';
  const breakpoint = '<style>@media screen and (max-width: 600px){main{width:100%}}</style>';
  const content = '<main data-art-id="guide" style="height:3052px">Last line</main>';
  const still = { width: 817, height: 860, html: "<html><body>" + content + "</body></html>" };
  const source = '<html><head>' + meta + breakpoint + '</head><body><script>build()</script></body></html>';
  await writeFile(join(dir, board.file), source);
  await writeFile(join(dir, "design.json"), JSON.stringify({
    title: "Coast", boards: [{ ...board, mode: "interactive" }],
  }));
  await storePoster(root, "coast", board.id, sourceRevision(source), still);
  const page = viewPage.parse(await readBoard(root, "coast", 0));
  assert.equal(page.page?.deviceWidth, true);
  for (const width of [390, 844]) {
    const fit: ReturnType<typeof fitBoard> = fitBoard(page.capture!, width, undefined, page.page)!;
    assert.equal(fit.scale, 1);
    assert.doesNotMatch(fit.html, /width:817px|height:860px|build\(\)/);
    assert.equal(fit.html.match(/<script/g)?.length, 1);
    assert.match(fit.html, /Last line/);
  }
  const fixed = source.replace(breakpoint, '<style>main{width:1200px}</style>');
  await writeFile(join(dir, board.file), fixed);
  await storePoster(root, "coast", board.id, sourceRevision(fixed), still);
  const dashboard = viewPage.parse(await readBoard(root, "coast", 0));
  assert.equal(dashboard.page?.deviceWidth, true);
  assert.equal(dashboard.capture?.width, still.width);
  const scrollShell = "<style>.app{height:100vh;display:flex;flex-direction:column}main{overflow:auto}</style>";
  await writeFile(join(dir, "design.json"), JSON.stringify({
    title: "Coast", kind: "deck",
    boards: [{ ...board, width: 1920, height: 1080, mode: "interactive" }],
  }));
  const slide = viewPage.parse(await readBoard(root, "coast", 0));
  assert.equal(slide.page, undefined);
  assert.equal(slide.capture!.width / slide.capture!.height, 16 / 9);
  for (const [head, deck, expected] of [
    [meta + scrollShell, false, true],
    [meta + scrollShell.replace("height:", "width:1200px;height:"), false, true],
    [meta + breakpoint, false, true], [meta + breakpoint, true, false],
    [meta + "<style>main{max-width:720px}</style>", false, true],
    [meta + "<style>@media(min-width:768px){main{width:1100px}}</style>", false, true],
    [meta + "<style>main{width:100%;min-width:45rem}</style>", false, true],
    [meta + "<style>main{width:1200px}" + "@media(max-width:500px){b{color:red}}</style>", false, true],
    [meta + '<div style="width:1200px"></div>', false, true],
    [meta, false, true], [breakpoint, false, false],
    ["<!--" + meta + "-->" + breakpoint, false, false],
    [meta.replace("WIDTH", "min-width"), false, false],
  ] as const) {
    await writeFile(join(dir, board.file), still.html.replace("<body>", head + "<body>"));
    await writeFile(join(dir, "design.json"), JSON.stringify({
      title: "Coast", kind: deck ? "deck" : undefined,
      boards: [{ ...board, width: 1920, height: 1080 }],
    }));
    const result = viewPage.parse(await readBoard(root, "coast", 0));
    assert.equal(!!result.page, expected);
    assert.equal(fitBoard(result.capture!, 390, undefined, result.page)!.scale,
      expected ? 1 : 390 / 1920);
  }
});

test("phone stills allow swipes on nested scroll areas while controls stay inert", async () => {
  const { fitBoard } = await import("../client/fit-board");
  const html = '<main style="height:100vh;overflow:auto"><input><a href="#">Next</a></main>';
  const fitted = fitBoard({ html, width: 817, height: 860 }, 390, undefined, { deviceWidth: true })!;
  assert.doesNotMatch(fitted.html, /body\{pointer-events:none/);
  assert.match(fitted.html, /input[^{}]*\{[^}]*interactivity:inert/);
});

async function chrome(t: TestContext) {
  const browser = await launchChrome().catch((error: Error) => {
    if (/is not found/.test(error.message)) return null;
    throw error;
  });
  if (browser) t.after(() => browser.close());
  else t.skip("needs Google Chrome");
  return browser;
}

test("a phone page wider than the pane zooms out once without shrinking clipped or scrolling children", async (t) => {
  const { fitBoard } = await import("../client/fit-board");
  const browser = await chrome(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, isMobile: true });
  const table = '<table style="border-spacing:0"><tr><td style="padding:0;width:600px;min-width:600px">End</td></tr></table>';
  const row = '<div style="display:flex"><span style="flex:none;width:261px">A</span>' +
    '<span style="flex:none;width:261px">B</span></div>';
  const cases = [
    ["row", row, 522],
    ["word", "<span>" + "W".repeat(50) + "</span>", 0],
    ["table", table, 600],
    ["own scroller", '<div style="overflow:auto">' + table + "</div>", 360],
    ["clip", '<div style="overflow:hidden">' + row + "</div>", 360],
    ["fluid", '<main style="max-width:720px">End</main>', 360],
    ["rounding", '<div style="width:362px">End</div>', 360],
    ["fixed", '<div style="width:1360px">End</div>', 1360],
  ] as const;
  for (const [name, content, expected] of cases) {
    const html = '<html><body style="margin:0;font:16px monospace">' + content + "</body></html>";
    const result = fitBoard({ width: 1200, height: 900, html }, 360, undefined, { deviceWidth: true })!;
    await page.setContent('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>html{-webkit-text-size-adjust:100%}</style>' + result.html);
    await page.evaluate("document.fonts.ready");
    // The page zooms itself out once. Only its own sideways scroll would be left.
    const scale = await page.evaluate<number>("parseFloat(getComputedStyle(document.documentElement).zoom)");
    const width = await page.evaluate<number>("document.scrollingElement.scrollWidth");
    assert.ok(width <= 362, name + " still overflows at " + width);
    if (expected) assert.ok(Math.abs(scale - 360 / expected) < 0.001, name + " scale " + scale);
    else assert.ok(scale < 1 && scale > 0.6, "fit the unbroken word");
  }
});

test("slides resolve viewport units against the slide, not the frame", async (t) => {
  const { fitBoard } = await import("../client/fit-board");
  const browser = await chrome(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 360, height: 80 } });
  const slide = fitBoard({
    width: 1200, height: 675,
    html: '<style>@media screen{main{width:100vw;height:100vh}}</style>' +
      '<main><div style="height:10vmin"></div><div style="height:10vmax"></div><div style="height:10vb"></div></main>',
  }, 360)!;
  await page.setContent('<!doctype html><style>html{-webkit-text-size-adjust:100%}</style>' + slide.html);
  assert.deepEqual(await page.evaluate("Array.from(document.querySelectorAll('main,div'), e => e.offsetHeight)"),
    [675, 68, 120, 68]);
  assert.equal(await page.evaluate("document.querySelector('main').offsetWidth"), 1200);
});

test("phone scales fixed boards and slide text together under the SDK text-size-adjust style", async () => {
  const { fitBoard } = await import("../client/fit-board");
  const slide = fitBoard({ width: 1200, height: 675, html: "<h1>Title</h1>" }, 360)!;
  assert.match(slide.html, /body\{[^}]*transform:scale\(0\.3\)/);
  assert.doesNotMatch(slide.html, /html:root\{[^}]*transform:/, "WebKit also scales the viewport background");
  assert.doesNotMatch(slide.html, /zoom:0\.3/);
});

test("a new still of the same board opens at the reported reading place before its first paint", async (t) => {
  const { fitBoard, readPlace } = await import("../client/fit-board");
  const browser = await chrome(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 360, height: 600 }, isMobile: true });
  const html = '<html><head><meta name="viewport" content="width=device-width"></head><body style="margin:0">' +
    '<p style="height:100px;margin:0">Row</p>'.repeat(40) + "</body></html>";
  // The first rAF runs before the first paint and records where the page shows.
  const open = (doc: string) => page.setContent('<!doctype html><script>window.got=[];addEventListener("message",e=>got.push(e.data));window.painted=undefined;' +
    "requestAnimationFrame(()=>window.painted=scrollY)</script>" + doc);
  await open(fitBoard({ html, width: 817, height: 860 }, 360, undefined, { deviceWidth: true, frame: 3 })!.html);
  await page.waitForFunction("window.painted !== undefined");
  assert.equal(await page.evaluate("window.painted"), 0, "a first open starts at the top");
  await page.evaluate("scrollTo(0, 1500)");
  await page.waitForFunction("window.got.length > 0");
  const message = (await page.evaluate("window.got.at(-1)")) as object;
  assert.deepEqual(message, { type: "artifacts-place", frame: 3, top: 1500, inner: [] });
  assert.deepEqual(readPlace(message, 3), { top: 1500, inner: [] });
  assert.equal(readPlace(message, 4), undefined, "only the current frame counts");
  for (const top of [Infinity, Number.NaN, -1, "1500", null]) assert.equal(readPlace({ ...message, top }, 3), undefined);
  for (const inner of [[[1, -2, 5]], [["1", 5]], [[]], [[1.5, 5]], "x", Array(9).fill([1, 5]), [Array(66).fill(0)]])
    assert.equal(readPlace({ ...message, inner }, 3), undefined, JSON.stringify(inner).slice(0, 40));
  for (const [deviceWidth, top] of [[true, 1500], [false, 800]] as const) {
    await open(fitBoard({ html, width: 817, height: 860 }, 360, undefined, { deviceWidth, top, frame: 4 })!.html);
    await page.waitForFunction("window.painted !== undefined");
    assert.equal(await page.evaluate("window.painted"), top, "deviceWidth " + deviceWidth);
  }
  // An app shell scrolls its own list. Its place comes back too.
  const shell = '<html><head><meta name="viewport" content="width=device-width"></head><body style="margin:0">' +
    '<div style="position:fixed;inset:0;display:flex;flex-direction:column"><header>Top</header>' +
    '<main style="flex:1;overflow:auto">' + '<p style="height:100px;margin:0">Row</p>'.repeat(40) + "</main></div></body></html>";
  await open(fitBoard({ html: shell, width: 817, height: 860 }, 360, undefined, { deviceWidth: true, frame: 6 })!.html);
  await page.evaluate("document.querySelector('main').scrollTop = 700");
  await page.waitForFunction("window.got.at(-1)?.frame === 6");
  const listed = readPlace(await page.evaluate("window.got.at(-1)"), 6)!;
  assert.deepEqual(listed, { top: 0, inner: [[1, 0, 1, 700]] });
  await open(fitBoard({ html: shell, width: 817, height: 860 }, 360, undefined, { deviceWidth: true, ...listed, frame: 7 })!.html
    .replace("</main>", '</main><script>requestAnimationFrame(()=>window.listed=document.querySelector("main").scrollTop)</script>'));
  await page.waitForFunction("window.listed !== undefined");
  assert.equal(await page.evaluate("window.listed"), 700, "the list resumes before the first paint");
  // Named images replace document properties, but not the page's own fit and place.
  const named = html.replace('margin:0">', 'margin:0"><img name="documentElement" alt=""><img name="addEventListener" alt="">' +
    '<img name="fonts" alt=""><div style="width:720px">Wide</div>');
  await open(fitBoard({ html: named, width: 817, height: 860 }, 360, undefined, { deviceWidth: true, top: 900, frame: 5 })!.html);
  await page.waitForFunction("window.painted !== undefined");
  assert.equal(await page.evaluate("getComputedStyle(document.querySelector('html')).zoom"), "0.5");
  await page.waitForFunction("scrollY === 900");
});
