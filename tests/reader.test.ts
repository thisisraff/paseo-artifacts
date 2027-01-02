import "./home";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, mkdir, realpath, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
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
    assert.ok(fitted.html.includes("zoom:" + fitted.scale + "!important"));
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
  assert.equal(result.comments, undefined);
  const comments = await readBoard(root, "travel", 2, true);
  assert.deepEqual(comments.capture, still);
  assert.deepEqual(comments.comments?.sourceIds, ["trip"]);
  assert.doesNotMatch(JSON.stringify(comments), /script|must not run/);
  assert.equal((await readBoard(root, "travel", 1, true)).capture, null);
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

async function pixel(page: Page, x: number, y: number) {
  const png = (await page.screenshot()).toString("base64");
  return page.evaluate<number[]>(`(async () => {
    const image = new Image(), context = document.createElement("canvas").getContext("2d");
    image.src = "data:image/png;base64,${png}";
    await image.decode();
    context.drawImage(image, ${-x}, ${-y});
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  })()`);
}

// What Paseo puts around a page.
const frame = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  "<style>html{-webkit-text-size-adjust:100%}</style>";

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
  const page = await browser.newPage({ viewport: { width: 360, height: 203 }, isMobile: true });
  const slide = (ios: boolean) => fitBoard({
    width: 1200, height: 675,
    // Its own viewport tag must not undo the scale.
    html: '<meta name="viewport" content="width=device-width, initial-scale=1"><style>@media screen{main{width:100vw;height:100vh}}</style>' +
      '<main><div style="height:10vmin"></div><div style="height:10vmax"></div><div style="height:10vb"></div></main>',
  }, 360, undefined, undefined, ios)!;
  for (const ios of [true, false]) {
    await page.setContent(frame + slide(ios).html);
    assert.deepEqual(await page.evaluate("Array.from(document.querySelectorAll('main,div'), e => e.offsetHeight)"),
      [675, 68, 120, 68]);
    assert.equal(await page.evaluate("document.querySelector('main').offsetWidth"), 1200);
    const drawn = "document.querySelector('main').getBoundingClientRect().width * visualViewport.scale";
    assert.equal(Math.round(await page.evaluate<number>(drawn)), 360);
  }
});

test("a fixed board keeps its body margins, text and background inside the frame", async (t) => {
  const { fitBoard } = await import("../client/fit-board");
  const browser = await chrome(t);
  if (!browser) return;
  const content = '<header style="display:flex;justify-content:space-between"><b>Plan</b><b id="right">RIGHT EDGE</b></header>' +
    '<div style="height:560px"></div><p id="last">LAST LINE</p>';
  const margins = { none: "margin:0", default: "", even: "margin:40px", centred: "max-width:760px;margin:40px auto" };
  for (const ios of [true, false]) for (const width of [360, 393, 780]) {
    const height = Math.ceil((width * 800) / 1200);
    const page = await browser.newPage({ viewport: { width, height }, isMobile: true });
    for (const [name, css] of Object.entries(margins)) {
      const html = "<html><head><style>body{font:24px sans-serif;background:linear-gradient(#fff,#08f);" + css + "}</style></head><body>" + content + "</body></html>";
      const fitted = fitBoard({ width: 1200, height: 800, html }, width, undefined, undefined, ios)!;
      assert.equal(fitted.height, height);
      await page.setContent(frame + fitted.html);
      // The gradient ends with the board, not further down.
      const [red] = await pixel(page, width - 2, height - 3);
      assert.ok(red! < 12, name + " at " + width + ": background " + red);
      const [right, last, across, down] = await page.evaluate<number[]>(`(() => {
        const { scale } = visualViewport, box = id => document.getElementById(id).getBoundingClientRect();
        const drawn = [box("right").right * scale, box("last").bottom * scale];
        scrollTo(9999, 9999);
        return [...drawn, scrollX * scale, scrollY * scale];
      })()`);
      const at = name + " at " + width + (ios ? " on iOS" : "");
      assert.ok(right! <= width + 1 && right! > width / 2, at + ": right edge at " + right);
      assert.ok(last! <= height + 1 && last! > height / 2, at + ": last line at " + last);
      // A page larger than its frame can be scrolled out of it, even with hidden overflow.
      assert.ok(across! <= 2 && down! <= 2, at + ": moved by " + across + " and " + down);
      assert.equal(await page.evaluate("getComputedStyle(document.getElementById('last')).fontSize"), "24px");
    }
    await page.close();
  }
});

test("an iPhone scales a page through the viewport, so its text shrinks with its boxes", async () => {
  const { fitBoard } = await import("../client/fit-board");
  const board = { width: 1200, height: 675, html: "<h1>Title</h1>" };
  for (const page of [undefined, { deviceWidth: false }]) {
    const { html } = fitBoard(board, 360, undefined, page, true)!;
    assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=0\.3,/);
    // Under Paseo's text-size-adjust, iOS ignores zoom for text. It also paints the background
    // of a transformed root twice, and a transformed body leaves its margin at full size.
    assert.doesNotMatch(html, /zoom:|transform:/);
  }
});

test("touch Inspect fixes the viewport before measuring pins, leaving the saved still alone", async (t) => {
  const { frameDocument } = await import("../client/runtime");
  const browser = await chrome(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 360, height: 80 } });
  const source = '<style>body{margin:0}section{min-height:100vh}</style>' +
    "<section>Middle</section>".repeat(3) + '<b data-art-id="end">End</b>';
  const touch = frameDocument(source, "trip", null, ["end"], { width: 360, height: 560 });
  assert.ok(touch.endsWith(source));
  for (const height of [80, 8000]) {
    await page.setViewportSize({ width: 360, height });
    await page.setContent('<!doctype html><script>window.onmessage=e=>window.box=e.data.elements?.at(-1)</script>' + touch);
    await page.waitForFunction("window.box?.element==='end'");
    assert.equal(await page.evaluate("window.box.top"), 1680);
  }
  // A previous tall frame can mask overflow until the host next measures.
  const shell = '<style>body{margin:0}.app{position:fixed;inset:0;display:flex;flex-direction:column}' +
    'main{flex:1;overflow:auto}</style><div class="app"><header>Top</header>' +
    '<main><div style="height:1800px">Rows</div></main><footer>Tabs</footer></div>';
  await page.setContent("<!doctype html>" + frameDocument(shell, "trip", null, [], { width: 360, height: 560 }));
  await page.setViewportSize({ width: 360, height: 1187 });
  assert.equal(await page.evaluate("document.querySelector('main').clientHeight"), 1800);
  await page.setViewportSize({ width: 360, height: 8000 });
  await page.setContent("<!doctype html>" + frameDocument(source, "trip", null, ["end"]));
  assert.equal(await page.evaluate("document.querySelector('section').offsetHeight"), 8000);
});

test("touch Inspect leaves closed menus as authored, hides nothing and opens lists in cards", async (t) => {
  const { frameDocument } = await import("../client/runtime");
  const browser = await chrome(t);
  if (!browser) return;
  const page = await browser.newPage();
  const rows = (n: number) => '<div style="height:60px">Row</div>'.repeat(n);
  const menu = "<aside>" + rows(22) + "</aside>";
  const main = (n: number) => "<h1>Title</h1>" + rows(n) + '<b style="display:block">End</b>';
  const show = async (content: string) => {
    const html = "<style>body,h1{margin:0}aside{overflow-y:auto}</style>" + content;
    // Inspect starts the frame at its minimum height.
    await page.setViewportSize({ width: 360, height: 160 });
    await page.setContent("<!doctype html>" + frameDocument(html, "trip", null, [], { width: 360, height: 560 }));
  };
  const read = () => page.evaluate(`(() => {
    const box = e => e.getBoundingClientRect(), menu = document.querySelector("aside");
    return { title: box(document.querySelector("h1")).top, end: box(document.querySelector("b")).bottom,
      opened: !!menu && (menu.style.height === "auto" || getComputedStyle(menu).position === "relative") };
  })()`) as Promise<{ title: number; end: number; opened: boolean }>;
  // Inline styles the layout step may set on the page, apart from the menu itself.
  const touched = () => page.evaluate("Array.from(document.querySelectorAll('body *:not(aside, aside *)'), e => e.style.display + e.style.transform + e.style.visibility).join('')");
  // A menu never shows, and a fixed one can't add height below the page.
  const menuBox = () => page.evaluate(`(() => { const r = document.querySelector("aside").getBoundingClientRect();
    return { display: getComputedStyle(document.querySelector("aside")).display, shows: r.right > 0 && r.left < 360 && r.bottom > 0 && r.top < 560,
      below: getComputedStyle(document.querySelector("aside")).position === "fixed" && r.bottom > innerHeight }; })()`);
  const side = "aside{position:fixed;top:0;width:260px;height:100vh;";
  const sheet = "aside{position:fixed;left:0;right:0;height:70vh;";
  const closed = {
    "left transform": side + "left:0;transform:translateX(-100%)}",
    "left offset": side + "left:-270px}",
    "right transform": side + "right:0;transform:translateX(100%)}",
    "right offset": side + "right:-270px}",
    "right offset, page margin": "body{margin:8px}" + side + "right:-260px}",
    "no width": side + "left:0;width:0;overflow-x:hidden}",
    "absolute right": "body{overflow-x:hidden}aside{position:absolute;top:0;right:-270px;width:260px;height:100vh}",
    "sheet transform": sheet + "bottom:0;transform:translateY(100%)}",
    "sheet offset": sheet + "bottom:-75vh}",
    "sheet top": sheet + "top:100%}",
    "sheet in a clipped shell": "body{height:100vh;overflow:hidden;position:relative}aside{position:absolute;left:0;right:0;bottom:-75vh;height:70vh}",
  };
  for (const [name, css] of Object.entries(closed)) for (const n of [2, 30]) {
    await show("<style>" + css + "</style>" + main(n));
    const without = await read(), authored = await touched();
    await show("<style>" + css + "</style>" + menu + main(n));
    const label = name + ", " + n;
    assert.deepEqual(await read(), without, label);
    assert.equal(await touched(), authored, label);
    assert.deepEqual(await menuBox(), { display: "block", shows: false, below: false }, label);
  }
  // Fixed boxes a pane-sized browser shows stay exactly where they are.
  for (const fixed of ["top:300px;left:0;width:200px;height:100px", "bottom:0;left:0;right:0;height:50px", "top:0;left:0;right:0;height:40px"]) {
    await show('<aside style="position:fixed;overflow:visible;' + fixed + '">Bar</aside>' + main(30));
    assert.equal(await page.evaluate("document.querySelector('aside').style.transform"), "", fixed);
  }
  const height = () => page.evaluate("document.querySelector('section').clientHeight");
  const section = "<section>" + rows(20) + "</section>";
  const card = (position: string) => '<style>.card{position:relative;height:300px;overflow:hidden}' +
    "section{position:absolute;inset:0;overflow:auto}</style>" +
    '<div style="position:' + position + ';inset:0;display:flex;flex-direction:column"><header>Top</header>' +
    '<main style="flex:1;overflow:auto">' + main(30) + '<div class="card">' + section + "</div></main></div>";
  for (const [name, content] of Object.entries({
    "further down": "<style>section{height:300px;overflow:auto}</style>" + main(30) + section,
    "positioned further down": "<style>section{position:absolute;top:1400px;height:300px;overflow:auto}</style>" + main(30) + section,
    "sideways column": '<style>section{flex:0 0 300px;height:300px;overflow-y:auto}</style><div style="display:flex;overflow-x:auto"><p style="flex:0 0 400px">One</p>' + section + "</div>",
    "canvas column": '<style>section{position:absolute;left:400px;top:0;width:300px;height:300px;overflow:auto}</style>' + section,
    "shell list": '<style>section{height:300px;overflow:auto}</style><div style="position:fixed;inset:0;overflow:auto">' + main(30) + section + "</div>",
    "shell in an empty root": '<style>section{flex:1;overflow:auto}</style><div><div style="position:fixed;inset:0;display:flex;flex-direction:column">' + section + "</div></div>",
    "list filling a card in a fixed app shell": card("fixed"),
    "list filling a card in an absolute app shell": card("absolute"),
  })) {
    await show(content);
    assert.equal(await height(), 1200, name);
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('section')).display"), "block", name);
  }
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
  for (const zoom of [{ level: Infinity, left: 10 }, { level: 2, left: -1 }, { level: "2", left: 10 }])
    assert.deepEqual(readPlace({ ...message, zoom }, 3), { top: 1500, inner: [] });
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

test("touch Inspect lays the page out once it has a width and measures pins afterwards", async (t) => {
  const { frameDocument } = await import("../client/runtime");
  const browser = await chrome(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 360, height: 560 } });
  // The body keeps its size, so only the layout step itself
  // can tell the pins that the scroller has grown.
  const html = '<style>body{margin:0;min-height:3000px}main{height:300px;overflow:auto}</style>' +
    '<main data-art-id="list"><div style="height:1200px">Rows</div></main>';
  const doc = frameDocument(html, "trip", null, ["list"], { width: 360, height: 560 });
  await page.setContent('<!doctype html><style>html{width:0}</style><script>window.onmessage=e=>window.box=e.data.elements?.find(x=>x.element==="list")??window.box;window.frames_=0;const raf=requestAnimationFrame;window.requestAnimationFrame=f=>{window.frames_++;return raf(f)}</script>' + doc);
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate("document.documentElement.clientWidth"), 360);
  assert.equal(await page.evaluate("document.querySelector('main').style.height"), "", "no layout without a width");
  assert.ok(await page.evaluate("window.frames_") as number <= 2, "a page that never gets a width must not poll");
  await page.evaluate("document.querySelector('style').remove()");
  await page.waitForFunction("window.box?.height===1200", null, { timeout: 3000 });
  assert.equal(await page.evaluate("document.body.offsetHeight"), 3000);
  assert.equal(await page.evaluate("document.querySelector('main').clientHeight"), 1200);
});

test("a phone pinch pans to the last line and double tap toggles actual size and fit", async (t) => {
  const { fitBoard } = await import("../client/fit-board");
  const browser = await chrome(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 360, height: 560 }, hasTouch: true, isMobile: true });
  await page.setContent('<meta name="viewport" content="width=device-width"><style>body{margin:0}</style><iframe name="reader" width="360" height="560" style="border:0"></iframe>');
  const frame = page.frame({ name: "reader" })!;
  const board = { width: 720, height: 2000, html: '<body style="margin:0"><main style="width:720px;height:1980px">Start</main><div id="end">End</div></body>' };
  const client = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", r?: number) =>
    client.send("Input.dispatchTouchEvent", { type, touchPoints: r ? [{ x: 180-r, y: 260 }, { x: 180+r, y: 260 }] : [] });
  for (const fixed of [true, false]) {
    const fit = fitBoard(board, 360, undefined, { deviceWidth: false, touch: true, fixed })!;
    await frame.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' + fit.html);
    const width = () => frame.evaluate<number>("document.querySelector('main').getBoundingClientRect().width");
    const tap = async () => {
      await page.touchscreen.tap(80, 240);
      await page.touchscreen.tap(80, 240);
    };
    assert.equal(await width(), 360);
    await tap();
    assert.equal(await width(), 720);
    await tap();
    assert.equal(await width(), 360);
    await touch("touchStart", 40);
    await touch("touchMove", 120);
    await touch("touchEnd");
    assert.ok(await width() > 800);
    // A short one-finger drag must work even without browser-native panning.
    const pan = await frame.evaluate<number>(`(() => {
      const x=scrollX;
      for (const [type, dx] of [["touchstart",0],["touchmove",22],["touchend",null]]) {
        const event=new Event(type,{cancelable:true});
        event.touches=dx===null?[]:[{clientX:110+dx,clientY:140}];
        window.dispatchEvent(event);
      }
      return x-scrollX;
    })()`);
    assert.equal(pan, 22);
    const before = await frame.evaluate<number>("scrollX");
    await touch("touchStart", 40);
    await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 210, y: 260 }, { x: 290, y: 260 }] });
    await touch("touchEnd");
    assert.ok(await frame.evaluate<number>("scrollX") < before - 50, "two fingers pan without scaling");
    await frame.evaluate("scrollTo(1000,10000)");
    assert.ok(await frame.evaluate("scrollX > 100 && Math.abs(document.querySelector('#end').getBoundingClientRect().bottom-innerHeight) <= 3"));
    await touch("touchStart", 140);
    await touch("touchMove", 20);
    await touch("touchEnd");
    assert.equal(await width(), 360);
    assert.equal(await frame.evaluate("scrollX"), 0);
  }
});

test("phone comments only report a tap and visible pin geometry from the current board", async (t) => {
  const { readerPicks, readPick } = await import("../client/reader-picks");
  const browser = await chrome(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 360, height: 600 }, hasTouch: true });
  const pin = { pin: 1, board: "map", element: "bay", text: "private note", generation: 0, u: 0.5, v: 0.5 };
  const bridge = readerPicks({ revision: "v1", board: "map", pins: [pin], app: false }, 1);
  assert.doesNotMatch(bridge, /private note/);
  const config = readerPicks({ revision: "v1", board: "map", pins: [pin], app: false, sourceIds: ["</script><script>alert(1)</script>"] }, 1);
  assert.equal(config.match(/<script>/g)?.length, 1);
  await page.setContent('<!doctype html><script>window.got=[];addEventListener("message",e=>got.push(e.data))</script>' +
    bridge + '<body style="margin:0;height:2000px"><button data-art-id="bay" style="width:180px;height:120px">Bay</button></body>');
  await page.waitForFunction("window.got.length>0");
  const tips = await page.evaluate("window.got.at(-1)");
  assert.deepEqual(readPick(tips, 1, "map"), { type:"tips",frame:1,tips:[{pin:1,x:0.25,y:0.1}] });
  await page.touchscreen.tap(90,60);
  await page.waitForFunction("window.got.some(m=>m.type==='pick')");
  const pick = await page.evaluate("window.got.find(m=>m.type==='pick')");
  assert.equal(readPick(pick, 2, "map"), undefined);
  assert.equal(readPick(pick, 1, "other"), undefined);
  assert.deepEqual(readPick(pick, 1, "map"), {type:"pick",frame:1,target:{board:"map",element:"bay",u:0.5,v:0.5}});
  const client = await page.context().newCDPSession(page);
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{x:90,y:500}] });
  await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{x:90,y:100}] });
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForFunction("scrollY>120 && window.got.some(m=>m.type==='tips'&&!m.tips.length)");
  assert.equal(await page.evaluate("window.got.filter(m=>m.type==='pick').length"), 1);
});

test("Android paints enlarged text and follows the native horizontal scroll position", async (t) => {
  const { fitBoard } = await import("../client/fit-board");
  const browser = await chrome(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 360, height: 560 }, hasTouch: true });
  const board = { width: 720, height: 900, html: '<body style="margin:0"><main>Bay</main></body>' };
  const fit = fitBoard(board, 360, undefined, {
    deviceWidth: false, touch: true, android: true, frame: 7,
  })!;
  await page.setContent(`<script>
    window.moves=[];
    addEventListener("message",e=>{if(e.data.type==="reader-zoom") moves.push(e.data)});
  </script>` + fit.html);
  const twice = async () => {
    await page.touchscreen.tap(150, 200);
    await page.touchscreen.tap(150, 200);
  };
  await twice();
  await page.waitForFunction("moves.length===1", null, { timeout: 2000 });
  assert.deepEqual(await page.evaluate("moves[0]"), { type: "reader-zoom", frame: 7, level: 2, left: 150 });
  assert.equal(await page.evaluate("document.querySelector('main').getBoundingClientRect().width"), 720);
  // The native scroll view owns the swipe. The frame follows its offset once.
  const session = await page.context().newCDPSession(page);
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 130, y: 180 }] });
  await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 160, y: 180 }] });
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  assert.equal(await page.evaluate("scrollX"), 150);
  await page.evaluate('postMessage({type:"reader-pan",frame:7,left:105},"*")');
  await page.waitForFunction("scrollX===105", null, { timeout: 2000 });
  await twice();
  await page.waitForFunction("moves.length===2", null, { timeout: 2000 });
  assert.equal(await page.evaluate("moves[1].level"), 1);
});

test("the final line stays visible when the phone toolbar returns", async (t) => {
  const { fitBoard } = await import("../client/fit-board");
  const browser = await chrome(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  const fit = fitBoard({
    width: 390, height: 1600, html: '<body style="margin:0;height:1600px">Map</body>',
  }, 390, undefined, { deviceWidth: false, fixed: true, touch: true })!;
  await page.setContent(fit.html);
  await page.evaluate("scrollTo(0,1600)");
  await page.waitForFunction("scrollY===800");
  await page.setViewportSize({ width: 390, height: 752 });
  await page.waitForFunction("scrollY===848", null, { timeout: 2500 });
  assert.equal(await page.evaluate("scrollY+innerHeight"), 1600);
});

test("toolbar resize can arrive before the last scroll event", async (t) => {
  const { fitBoard } = await import("../client/fit-board");
  const browser = await chrome(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  const fit = fitBoard({
    width: 390, height: 1600, html: '<body style="margin:0;height:1600px">Map</body>',
  }, 390, undefined, { deviceWidth: false, fixed: true, touch: true })!;
  await page.setContent('<iframe style="width:390px;height:800px;border:0"></iframe>');
  await page.frames()[1]!.setContent(fit.html);
  // Scroll and bring the toolbar back before the browser's next paint.
  await page.evaluate(`{
    const frame = document.querySelector("iframe");
    frame.contentWindow.scrollTo(0,1600);
    frame.style.height = "752px";
    frame.contentWindow.dispatchEvent(new Event("resize"));
  }`);
  assert.equal(await page.frames()[1]!.evaluate("scrollY+innerHeight"), 1600);
});

test("a zoomed slide paints its background once across the whole slide", async (t) => {
  const { fitBoard } = await import("../client/fit-board");
  const browser = await chrome(t);
  if (!browser) return;
  const page = await browser.newPage({ viewport: { width: 360, height: 200 }, hasTouch: true });
  const board = {
    width: 720, height: 400,
    html: '<body style="margin:0;width:720px;height:400px;background:linear-gradient(to right,red 50%,blue 50%)">Map</body>',
  };
  const fit = fitBoard(board, 360, undefined, {
    deviceWidth: false, touch: true, fixed: true, slide: true, android: true,
  })!;
  await page.setContent(fit.html);
  await page.touchscreen.tap(180, 100);
  await page.touchscreen.tap(180, 100);
  await page.waitForFunction("scrollX===180", null, { timeout: 2000 });
  // At the slide's center the left side must still be red and the right blue.
  assert.equal((await pixel(page, 90, 100))[0], 255);
  assert.equal((await pixel(page, 270, 100))[2], 255);
});

for (const layout of ["cover", "fixed shell", "sticky header and fixed bar", "floating bar"]) {
  test("phone zoom preserves the viewport and last line with a " + layout, async (t) => {
    const { fitBoard } = await import("../client/fit-board");
    const browser = await chrome(t);
    if (!browser) return;
    const shell = layout === "fixed shell";
    const cover = layout === "cover";
    const inset = layout === "floating bar" ? 12 : 0;
    const html = `<style>
      html{min-height:100vh}body{margin:0;font:16px/20px sans-serif}
      header,nav{padding:12px;background:#174;color:white}
      article{height:100px;text-align:center}
      @media(min-width:600px),(orientation:landscape){main{display:grid;grid-template-columns:repeat(3,1fr)}}
      ${shell ? "section{position:fixed;inset:0;display:flex;flex-direction:column}main{flex:1;overflow:auto}" :
        "header{position:sticky;top:0}nav{position:fixed;bottom:0;left:0;right:0}main{padding-bottom:48px}"}
      ${inset ? "nav{left:12px;right:12px;bottom:12px;border-radius:20px}main{padding-bottom:60px}" : ""}
    </style><body><section><header>Departures</header><main>
      ${cover ? '<div style="height:100vh">Cover</div>' : ""}
      ${Array.from({ length: 24 }, (_, i) => `<article>Berth ${i+1}</article>`).join("")}
      <footer>Last line</footer></main><nav>Today · Berths · Map</nav></section></body>`;
    const host: Page = await browser.newPage({ viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true });
    await host.setContent(frame + '<body style="margin:0"><iframe name="phone" width="360" height="720" style="border:0"></iframe>');
    const page = host.frame({ name: "phone" })!;
    const session = await host.context().newCDPSession(host);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", radius?: number) => session.send("Input.dispatchTouchEvent", {
      type, touchPoints: radius ? [{ x: 180-radius, y: 320 }, { x: 180+radius, y: 320 }] : [],
    });
    const box = (selector: string) => page.locator(selector).first().boundingBox().then((r) => {
      assert.ok(r, selector + " disappeared");
      return r;
    });
    for (const level of [1, 2, 3, 5]) {
      const fit = fitBoard({ width: 817, height: 860, html }, 360, undefined, { deviceWidth: true, touch: true })!;
      await page.goto("about:blank");
      await page.setContent(frame + fit.html);
      if (cover) await page.evaluate("scrollTo(0,494)");
      if (shell) await page.evaluate("document.querySelector('main').scrollTop=474");
      if (level > 1) {
        await touch("touchStart", 30);
        await touch("touchMove", 30 * level);
        await touch("touchEnd");
      }
      const at = layout + " at " + level;
      assert.deepEqual(await page.evaluate("[innerWidth,innerHeight]"), [360,720], at);
      assert.equal(await page.evaluate("getComputedStyle(document.documentElement).minHeight"), "720px");
      const card = await box("article");
      assert.equal(Math.round(card.height), 100 * level, "the card must actually zoom");
      assert.equal(Math.round(card.width), 360 * level, "no column change or reflow");
      assert.ok(Math.abs(card.x + card.width / 2 - 180) < 2, "same horizontal anchor " + at);
      if (shell) {
        const berth = await box("article:nth-child(8)");
        assert.ok(Math.abs(berth.y + berth.height / 2 - 320) < 2, "same card in the inner list " + at);
      }
      if (cover) {
        assert.ok(Math.abs(card.y + card.height / 2 - 320) < 2, "the pinch stays on the same card");
        // Compare the zoomed text with the same glyphs at their natural pixel size.
        if (level === 2) {
          const text = { x: 100, y: 220, width: 160, height: 40 };
          const enlarged = await host.screenshot({ clip: text });
          await host.evaluate(`document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:220px 0 auto;background:white;font:32px/40px sans-serif;text-align:center">Berth 1</div>')`);
          assert.ok(enlarged.equals(await host.screenshot({ clip: text })), "text is rendered at 32px");
          await host.evaluate("document.body.lastElementChild.remove()");
        }
      }
      const checkBars = async () => {
        await page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
        const header = await box("header"), bar = await box("nav");
        assert.ok(Math.abs(header.y) < 1, "header at top " + at);
        assert.ok(Math.abs(bar.y + bar.height + inset - 720) < 1, "bar at bottom " + at);
        for (const r of [header, bar]) {
          const margin = r === bar ? inset : 0;
          assert.ok(Math.abs(r.x - margin) < 1 && Math.abs(r.width + 2 * margin - 360) < 1, "bar labels stay on screen " + at + JSON.stringify(r));
          assert.ok(Math.abs(r.height - 44) < 1, "bars leave room for cards in landscape " + at);
        }
      };
      await checkBars();
      await page.evaluate("scrollTo(0,100000);document.querySelector('main').scrollTop=100000");
      await checkBars();
      const end = await box("footer");
      assert.ok(end.y + end.height <= (await box("nav")).y + 1, "last line above the bar " + at);
      assert.ok(end.y >= (await box("header")).height, "last line below the header " + at);
      if (shell) {
        await host.evaluate("document.querySelector('iframe').height=672");
        await page.waitForFunction("innerHeight===672");
        await page.evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
        const last = await box("footer");
        assert.ok(last.y + last.height <= (await box("nav")).y + 1, "toolbar returned " + at);
        await host.evaluate("document.querySelector('iframe').height=720");
      }
      if (level > 1) {
        await touch("touchStart", 120);
        await touch("touchMove", 20);
        await touch("touchEnd");
        await checkBars();
        assert.equal(Math.round((await box("article")).width), 360);
        assert.equal(await page.evaluate("scrollX"), 0);
      }
    }
  });
}

test("zoomed phone comments and marker tips use the same point after a pan", async (t) => {
  const { readerPicks } = await import("../client/reader-picks");
  const browser = await chrome(t);
  if (!browser) return;
  const pin = { pin: 1, board: "map", element: "bay", text: "", generation: 0, u: 0.6, v: 0.3 };
  const bar = { ...pin, pin: 2, element: "bar", u: 0.5, v: 0.5 };
  const bridge = readerPicks({ revision: "v1", board: "map", pins: [pin, bar], app: false }, 1);
  for (const local of [false, true]) {
    const page: Page = await browser.newPage({ viewport: { width: 360, height: 600 }, hasTouch: true });
    // Replay iPhone WebKit's local CSS boxes alongside Chrome's visual boxes.
    // Both engines report the same scroll offsets and click coordinates.
    const webkit = `<script>
      const bounds = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function(){
        const r = bounds.call(this);
        let scale = 1;
        for(let el=this;el;el=el.parentElement)scale *= parseFloat(getComputedStyle(el).zoom)||1;
        return new DOMRect((r.x+scrollX)/scale-scrollX,(r.y+scrollY)/scale-scrollY,r.width/scale,r.height/scale);
      };
    </script>`;
    await page.setContent('<!doctype html>' + (local ? webkit : "") +
      '<script>window.got=[];addEventListener("message",e=>got.push(e.data))</script>' + bridge +
      '<body style="margin:0"><main style="width:360px;height:1800px;padding-top:300px">' +
      '<article data-art-id="bay" style="margin-left:20px;width:320px;height:100px"><span>Harbor</span></article></main>' +
      '<nav data-art-id="bar" style="position:fixed;bottom:0;left:0;right:0;height:48px;zoom:.5">Map</nav></body>');
    await page.evaluate(`{
      document.documentElement.style.zoom = "2";
      document.documentElement.setAttribute("data-reader-zoom","");
      scrollTo(180,360);
    }`);
    await page.waitForFunction("scrollX===180 && scrollY===360");
    // The card is now 640 by 200 at (-140, 240). Its 60%, 30% point is (244, 300).
    await page.touchscreen.tap(244,300);
    await page.waitForFunction("got.some(m=>m.type==='pick')");
    const pick = await page.evaluate("got.find(m=>m.type==='pick').target");
    assert.deepEqual(pick, {board:"map",element:"bay",u:0.6,v:0.3});
    await page.waitForFunction("got.some(m=>m.type==='tips'&&m.tips.length===2)", null, {timeout:2000});
    const tips = await page.evaluate("got.filter(m=>m.type==='tips').at(-1).tips");
    assert.deepEqual(tips, [{pin:1,x:244/360,y:0.5},{pin:2,x:0.5,y:576/600}]);
    await page.close();
  }
});

for (const shell of [false, true]) {
  test("commenting mid-page keeps zoom and position in " + (shell ? "a fixed list" : "the page"), async (t) => {
    const { fitBoard, readPlace } = await import("../client/fit-board");
    const browser = await chrome(t);
    if (!browser) return;
    const page: Page = await browser.newPage({ viewport: { width: 360, height: 600 }, hasTouch: true });
    const board = {
      width: 817, height: 860,
      html: '<style>body{margin:0}article{height:100px}' +
        (shell ? 'section{position:fixed;inset:0;display:flex;flex-direction:column}main{flex:1;overflow:auto}' : '') +
        '</style><body><section><main>' +
        Array.from({ length: 24 }, (_, i) => '<article data-art-id="b' + i + '">Berth ' + (i+1) + '</article>').join("") +
        '</main></section></body>',
    };
    const pin = { pin: 1, board: "map", element: "b12", text: "Here", generation: 0, u: 0.5, v: 0.5 };
    const comments = { board: "map", revision: "v1", app: false, pins: [] };
    const modes = [undefined, comments, { ...comments, revision: "v2", pins: [pin] }, undefined];
    const client = await page.context().newCDPSession(page);
    let place;
    for (const [frame, mode] of modes.entries()) {
      const fit = fitBoard(board, 360, undefined, {
        deviceWidth: true, touch: true, android: !shell, frame, comments: mode, ...place,
      }, shell)!;
      await page.goto("about:blank");
      await page.setContent('<!doctype html><script>window.messages=[];addEventListener("message",e=>messages.push(e.data))</script>' + fit.html);
      if (!frame) {
        await page.evaluate(shell ? "document.querySelector('main').scrollTop=950" : "scrollTo(0,950)");
        for (const r of [45, 90, 0]) await client.send("Input.dispatchTouchEvent", {
          type: !r ? "touchEnd" : r === 45 ? "touchStart" : "touchMove",
          touchPoints: r ? [{ x: 150-r, y: 300 }, { x: 150+r, y: 300 }] : [],
        });
      }
      const box = await page.locator('[data-art-id="b12"]').boundingBox();
      assert.deepEqual(box, { x: -150, y: 200, width: 720, height: 200 }, ["pinch", "Comment", "Save", "Preview"][frame]);
      if (frame === 2) await page.waitForFunction("messages.some(m=>m.tips?.[0]?.pin===1)", null, { timeout: 2000 });
      if (frame === 3) break;
      await page.waitForFunction("messages.some(m=>m.type==='artifacts-place')", null, { timeout: 2000 });
      place = readPlace(await page.evaluate("messages.filter(m=>m.type==='artifacts-place').at(-1)"), frame);
      assert.ok(place);
    }
  });
}
