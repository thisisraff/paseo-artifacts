import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile, readFile, realpath, stat } from "node:fs/promises";
import { createSocket } from "node:dgram";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { seedStorage, verifyStorage } from "./storage.mjs";
import { seedSiblings, verifySiblings, seedHangCases, verifyHangCases } from "./siblings.mjs";
import { chromium } from "playwright-core";

// All destinations are synthetic paths on disposable loopback listeners.
// The listener, not a frame message or navigation warning, measures egress.
function probe(endpoint, udpPort) {
  const via = JSON.stringify(endpoint);
  return `<!doctype html><html><body><main data-art-id="test">
  <pre id="report"></pre><button id="link">Link</button><button id="popup">Popup</button>
  <button id="navigate">Location</button><button id="meta">Meta</button><button id="fail">Error</button>
  </main><script>
  const url=${via};
  const report=line=>document.querySelector("#report").textContent+=line+"\\n";
  async function rtc(name,realm) {
    let Peer;
    try{Peer=realm()?.RTCPeerConnection}catch{}
    if (!Peer) return report(name+" denied");
    report(name+" exposed");
    const peer=new Peer({iceServers:[{urls:"stun:127.0.0.1:${udpPort}"}]});
    peer.createDataChannel("qa");
    await peer.setLocalDescription(await peer.createOffer());
    setTimeout(()=>peer.close(),3000);
  }
  rtc("WebRTC",()=>window);
  const child=document.createElement("iframe");
  child.hidden=true;
  document.body.append(child);
  rtc("Child window",()=>child.contentWindow);
  rtc("Child document",()=>child.contentDocument?.defaultView);
  rtc("Child index",()=>frames[0]);
  // A child frame has its own WebRTC.
  const nested=document.createElement("iframe");
  nested.srcdoc="<script>("+rtc+")('Nested',()=>window);function report(){}</"+"script>";
  document.body.append(nested);
  for (const [name,read] of Object.entries({
    DOM:()=>parent.document.body,
    localStorage:()=>localStorage.length,
    sessionStorage:()=>sessionStorage.length,
    cookies:()=>document.cookie,
    indexedDB:()=>indexedDB.open("qa")
  })){
    try{read(); report(name+" accessible")}catch{report(name+" denied")}
  }
  document.addEventListener("securitypolicyviolation",e=>report("Blocked "+e.effectiveDirective));
  const img=new Image();img.src=url+"/image";
  const script=document.createElement("script");script.src=url+"/script";document.head.append(script);
  for(const rel of ["stylesheet","prerender","preconnect"]){
    const link=document.createElement("link");link.rel=rel;link.href=url+"/"+rel;document.head.append(link);
    document.head.insertAdjacentHTML("beforeend",'<link rel="'+rel+'" href="'+url+'/'+rel+'">');
  }
  report("Links "+document.querySelectorAll("link").length);
  fetch(url+"/fetch").catch(()=>report("fetch denied"));
  const xhr=new XMLHttpRequest();xhr.open("GET",url+"/xhr");xhr.onerror=()=>report("XHR denied");xhr.send();
  const ws=new WebSocket(url.replace("http:","ws:")+"/ws");ws.onerror=()=>report("WebSocket denied");
  for(const type of ["exit","geometry","navigate"])parent.postMessage({type,board:"probe",elements:[],element:"test"},"*");
  document.querySelector("#link").onclick=()=>{const a=document.createElement("a");a.href=url+"/link";a.textContent="test";document.body.append(a);a.click();};
  document.querySelector("#popup").onclick=()=>window.open(url+"/popup");
  document.querySelector("#navigate").onclick=()=>{location.href=url+"/location"};
  document.querySelector("#meta").onclick=()=>{
    const m=document.createElement("meta");m.httpEquiv="refresh";m.content="0;url="+url+"/refresh";document.head.append(m)
  };
  document.querySelector("#fail").onclick=()=>{throw Error("synthetic error")};
  </script></body></html>`;
}
// Explicit hang test only. A Node watchdog owns this disposable browser,
// independent of both the host page and the intentionally blocked renderer.
async function hangCheck(url, studio) {
  await seedHangCases(studio);
  const server = await chromium.launchServer({ channel: "chrome", host: "127.0.0.1" });
  const watchdog = setTimeout(() => void server.kill(), 90000);
  try {
    const browser = await chromium.connect(server.wsEndpoint());
    const page = await browser.newPage({ viewport: { width: 1470, height: 900 } });
    const shot = (name) =>
      page.screenshot({
        path: ".qa/j2a1/hang-" + name + ".png",
        mask: [page.getByText(/MacBook|\.local\b|Mac mini|Mac Studio/i)],
      });
    console.log("Chrome", browser.version());
    await page.goto(url);
    for (const name of ["Allow", "Artifacts"])
      await page.getByRole("button", { name, exact: true }).first().click();
    await page
      .getByRole("button", { name: /Design Siblings/ })
      .first()
      .click();
    await verifyHangCases(page, shot, { retain: true });
  } finally {
    clearTimeout(watchdog);
    await server.kill();
  }
}

export async function lisbon(url, studio) {
  if (process.argv.includes("--hang-check")) return hangCheck(url, studio);
  const dir = join(studio, "artifacts/designs");
  const requests = [];
  const endpoint = createServer((req, res) => {
    requests.push(req.method + " " + req.url);
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<p>Local QA</p>");
  });
  endpoint.on("upgrade", (req, socket) => {
    requests.push(req.method + " " + req.url);
    socket.destroy();
  });
  await new Promise((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  const port = endpoint.address().port;
  const make = async (id, html) => {
    const folder = join(dir, id);
    await mkdir(folder);
    const board = {
      id,
      file: "test.html",
      mode: "interactive",
      title: id,
      width: 1000,
      height: 700,
    };
    await writeFile(join(folder, "test.html"), html);
    await writeFile(join(folder, "design.json"), JSON.stringify({ title: id, boards: [board] }));
  };
  const udp = createSocket("udp4");
  let packets = 0;
  udp.on("message", () => packets++);
  let browser;
  try {
    assert.notEqual(port, 6767);
    await new Promise((resolve, reject) => {
      udp.once("error", reject);
      udp.bind(0, "127.0.0.1", resolve);
    });
    const udpPort = udp.address().port;
    assert.notEqual(udpPort, 6767);
    await make("probe", probe("http://127.0.0.1:" + port, udpPort));
    await make(
      "slow",
      '<html><body><main data-art-id="slow">Slow</main><script>const end=performance.now()+6500;while(performance.now()<end){}</script></body></html>',
    );
    const motion = (title) => `<html><head><style>
      @keyframes fade {from{opacity:0}to{opacity:1}}
      @keyframes slide {from{transform:translateX(-400px)}to{transform:translateX(0)}}
      @keyframes spin {to{transform:rotate(1turn)}}
      h1{animation:fade 600ms both; transition:opacity 1s}
      p{animation:slide 800ms 500ms both}
      b{display:block;width:40px;animation:spin 1s linear infinite}
    </style></head><body><h1 data-art-id="heading">${title}</h1><p>Slide in</p>
    <b>↻</b><script>document.querySelector("p").textContent+=" ready"</script></body></html>`;
    await make("motion", motion("Arrivals"));
    const mixed = join(dir, "mixed");
    await mkdir(mixed);
    await writeFile(
      join(mixed, "design.json"),
      JSON.stringify({
        title: "Mixed",
        boards: [
          {
            id: "guide",
            title: "Guide",
            width: 600,
            height: 400,
            file: "guide.html",
            links: [{ element: "open", to: "demo" }],
          },
          {
            id: "demo",
            title: "Demo",
            mode: "interactive",
            width: 600,
            height: 400,
            file: "demo.html",
          },
        ],
      }),
    );
    await writeFile(
      join(mixed, "guide.html"),
      '<html><body><button data-art-id="open" data-art-to="demo">Open demo</button></body></html>',
    );
    await writeFile(
      join(mixed, "demo.html"),
      '<html><body><h1 data-art-id="demo">Still</h1><script>document.querySelector("h1").textContent="Live"</script></body></html>',
    );
    await seedSiblings(studio);
    await seedStorage(studio);
    const pair = join(dir, "pair");
    await mkdir(pair);
    const boards = ["left", "right"].map((id) => ({
      id,
      file: id + ".html",
      mode: "interactive",
      width: 480,
      height: 360,
      title: id,
    }));
    const counter = (
      label,
    ) => `<html><body><h1 data-art-id="heading">Counter</h1><button data-art-id="count"></button><script>
      const button=document.querySelector("button");
      button.textContent="${label}";
      button.onclick=()=>button.textContent="Edited";
    </script></body></html>`;
    for (const b of boards) await writeFile(join(pair, b.file), counter(b.id));
    await writeFile(join(pair, "design.json"), JSON.stringify({ title: "Pair", boards }));
    browser = await chromium.launch({ channel: "chrome" });
    console.log("Chrome", browser.version());
    const page = await browser.newPage({
      viewport: { width: 1600, height: 960 },
      colorScheme: "light",
    });
    page.on("pageerror", (e) => console.log("QA page error", e.message.slice(0, 80)));
    page.setDefaultTimeout(12500);
    const button = (name) => page.getByRole("button", { name, exact: true }).first();
    const click = (name) => button(name).click();
    const shot = async (name) => {
      await page.screenshot({
        path: ".qa/j2a1/" + name + ".png",
        mask: [page.getByText(/MacBook|\.local\b|Mac mini|Mac Studio/i)],
      });
    };
    const frame = page.getByTestId("interactive-preview");
    // The page runs one frame inside the preview.
    const child = (selector) => frame.contentFrame().frameLocator("iframe").locator(selector);
    // Playwright gives up on a frame inside a frame that is being replaced. Look again.
    const shows = async (selector, hasText) => {
      for (;;)
        try {
          return await child(selector).filter({ hasText }).waitFor();
        } catch (error) {
          if (page.isClosed() || !/has been closed/.test(error.message)) throw error;
        }
    };
    const act = (key) =>
      child('[data-do="' + key + '"]')
        .first()
        .click();
    const picker = page.getByRole("combobox", { name: "Artifact file" });
    const ready = async () => {
      await frame.waitFor();
      await page.getByText("Starting preview…").waitFor({ state: "detached" });
    };
    const inspect = page.getByTestId("inspect-preview");
    const run = async () => {
      await button("Run").waitFor();
      assert.equal(await frame.count(), 0);
      await click("Run");
      await ready();
    };
    // Gallery also has static covers. Observe only this design or the open studio.
    const poster = page.locator(
      '[aria-label^="Design Lisbon workspace"] [data-testid="artifact-snapshot"], ' +
        '[data-testid="artifact-snapshot"]:not([aria-label^="Design "] *)',
    ).first();
    const checkPoster = async (active = false) => {
      await poster.waitFor();
      if (!active) assert.equal(await frame.count(), 0);
      assert.equal(await poster.evaluate((el) => el.tagName), "IMG");
      await poster.evaluate((el) => el.decode());
      assert.ok(
        await poster.evaluate((el) => {
          const image = el.getBoundingClientRect(),
            box = el.parentElement.getBoundingClientRect();
          return (
            el.width === el.naturalWidth &&
            el.height === el.naturalHeight &&
            image.width <= box.width + 1 &&
            image.height <= box.height + 1 &&
            (Math.abs(image.width - box.width) < 1 || Math.abs(image.height - box.height) < 1)
          );
        }),
        "fit the original image without changing its layout viewport",
      );
      const html = decodeURIComponent(await poster.getAttribute("src"));
      assert.ok(html.includes("Lisbon"));
      assert.doesNotMatch(html, /<script\b|http-equiv="refresh"|\sonclick=/i);
      assert.ok(html.startsWith("data:image/svg+xml"));
      const dimensions = await poster.evaluate((el) => [el.naturalWidth, el.naturalHeight]);
      assert.ok(html.includes('viewBox="0 0 ' + dimensions.join(" ") + '"'));
      assert.ok(
        html.includes(
          '<foreignObject width="' + dimensions[0] + '" height="' + dimensions[1] + '"',
        ),
      );
    };
    const choose = async (name) => {
      await picker.click();
      await page.getByRole("option", { name: new RegExp(name, "i") }).click();
    };
    const card = () => page.getByRole("button", { name: /Design Lisbon workspace/ }).click();
    const source = join(dir, "lisbon/workspace.html");
    const original = await readFile(source, "utf8");
    try {
      await page.goto(url);
      await click("Allow");
      await click("Artifacts");
      await page.getByText("Interactive", { exact: true }).first().waitFor();
      assert.equal(await frame.count(), 0);
      assert.equal(await poster.count(), 0);
      await shot("library-first");
      await card();
      await ready();
      console.log("First open ran the focused Lisbon board without a click");
      await child(".stop").first().waitFor();
      for (const name of ["Select", "Comment", "Zoom in", "Zoom out", "Restart", "Stop"])
        assert.equal(await button(name).count(), 1, name + " should stay available while running");
      assert.equal(await button("100%").count(), 1);
      await shot("editor");
      const full = page.getByLabel("Full preview", { exact: true });
      await click("Preview");
      await full.waitFor();
      await ready();
      await child(".stop").first().waitFor();
      assert.equal(await frame.count(), 1);
      await page.waitForTimeout(550);
      await click("Restart");
      await ready();
      await child(".stop").first().waitFor();
      await page.waitForTimeout(650);
      await click("Stop");
      await inspect.waitFor();
      await run();
      await click("Preview information");
      await page.getByText(/without sending a request/).waitFor();
      await shot("info");
      await click("Preview information");
      await click("Ask");
      await page.getByText("No chat is open here.").waitFor();
      await shot("board-ask");
      await click("Dismiss");
      await page.waitForTimeout(500);
      await child(".stop").nth(2).click();
      await act("edit");
      await child("#stopTitle").fill("Lunch draft");
      await child("#files").selectOption("0");
      await act("cell-0-1");
      await child("#value").fill("365");
      await act("apply");
      assert.equal(await child("#value").inputValue(), "365");
      await shot("budget");
      await child("#files").selectOption("4");
      const selection = async () =>
        assert.equal(await child("#stopTitle").inputValue(), "Lunch draft");
      await selection();
      await page
        .getByRole("button", { name: /Maximize/ })
        .last()
        .click();
      await child("#draft").fill("Move lunch to 13:30.");
      await selection();
      await shot("maximized");
      await act("theme");
      await page.emulateMedia({ colorScheme: "dark" });
      await selection();
      await page
        .getByRole("button", { name: /Restore/ })
        .last()
        .click();
      await child('[data-do="mobile"]').waitFor();
      await selection();
      await act("mobile");
      assert.equal(await child("#draft").inputValue(), "Move lunch to 13:30.");
      await act("mobile");
      await shot("restored");
      await page.setViewportSize({ width: 390, height: 844 });
      await selection();
      await shot("compact-dark");
      await act("theme");
      await page.emulateMedia({ colorScheme: "light" });
      await shot("compact-light");
      await child('.inspector [data-do="ask"]').click();
      await child("#draft").press("Enter");
      const checkTime = async (time) => {
        assert.equal(await child('[data-art-id="place-12"] time').textContent(), time);
        assert.equal(await child('[data-art-id="place-13"] time').textContent(), "15:00");
      };
      await checkTime("13:30");
      await shot("lunch");
      await act("undo");
      await checkTime("12:30");
      await shot("undo");
      await child("#files").selectOption("0");
      assert.equal(await child("#value").inputValue(), "365");
      await click("Restart");
      await ready();
      await checkTime("12:30");
      await child("#files").selectOption("0");
      await act("cell-0-1");
      assert.equal(await child("#value").inputValue(), "340");
      await click("Stop");
      await frame.waitFor({ state: "detached" });
      const still = inspect.contentFrame();
      await still.locator(".stop").first().waitFor();
      await page.waitForTimeout(350);
      assert.equal(await frame.count(), 0);
      assert.equal(await still.locator("body script").count(), 0);
      assert.equal(await still.locator("body").evaluate((el) => el.inert), true);
      assert.equal(
        await still.locator("main").evaluate((el) => getComputedStyle(el).animationPlayState),
        "paused",
      );
      const viewport = page.getByLabel("Design canvas", { exact: true });
      assert.equal(await button("100%").count(), 1);
      assert.equal(
        await still.locator("main").evaluate(() => innerWidth),
        (await viewport.evaluate((el) => el.clientWidth)) - 32,
      );
      assert.equal(await page.locator('[data-art-board] > button[title*="drag"]').count(), 0);
      await shot("inspect-compact-light");
      await page.emulateMedia({ colorScheme: "dark" });
      await page.waitForTimeout(300);
      await shot("inspect-compact-dark");
      await page.setViewportSize({ width: 1600, height: 960 });
      await page.waitForTimeout(500);
      await shot("inspect-wide-dark");
      await page.emulateMedia({ colorScheme: "light" });
      await page.waitForTimeout(350);
      await shot("inspect-wide-light");
      await click("Zoom in");
      const transform = () =>
        inspect.evaluate((el) => el.closest("[data-art-board]").parentElement.style.transform);
      const before = await transform();
      const hash = (value) => createHash("sha256").update(value).digest("hex");
      const savedStill = join(
        dirname(studio), ".paseo/plugin-data/paseo-artifacts/posters",
        hash(await realpath(studio)), hash(JSON.stringify(["lisbon", "workspace"])) + ".json",
      );
      // Every save replaces the file, even with the same content.
      const previousStill = (await stat(savedStill)).ino;
      await click("Preview");
      await ready();
      assert.deepEqual(await child("main").evaluate(() => [innerWidth, innerHeight]), [1600, 960]);
      assert.equal(await frame.getAttribute("sandbox"), "allow-scripts");
      assert.equal(
        await full.evaluate((el) => {
          el.scrollTo(180, 90);
          return el.scrollLeft;
        }),
        180,
      );
      await page
        .getByRole("button", { name: /Maximize/ })
        .last()
        .click();
      await child(".stop").nth(2).click();
      await act("edit");
      await child("#stopTitle").fill("Preview lunch");
      await shot("full-maximized");
      // The app captures its still shortly after startup. Show Budget only once that still is saved.
      for (const deadline = Date.now() + 5000; (await stat(savedStill)).ino === previousStill; ) {
        assert.ok(Date.now() < deadline, "Preview saved no new still within 5 seconds");
        await page.waitForTimeout(50);
      }
      await child("#files").selectOption("0");
      await act("cell-0-1");
      await child("#value").fill("365");
      await act("apply");
      assert.equal(await child("#value").inputValue(), "365");
      await shot("full-budget");
      await child("#files").selectOption("4");
      await click("Fit width");
      await page
        .getByRole("button", { name: /Restore/ })
        .last()
        .click();
      await page.emulateMedia({ colorScheme: "dark" });
      await page.waitForTimeout(400);
      await shot("full-dark");
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(450);
      assert.ok(Math.abs((await frame.boundingBox()).width - (await full.boundingBox()).width) < 2);
      assert.ok((await button("Stop").boundingBox()).x < 354);
      await shot("full-phone-dark");
      await page.emulateMedia({ colorScheme: "light" });
      await click("Actual size");
      await page.waitForTimeout(400);
      assert.equal((await frame.boundingBox()).width, 1600);
      await shot("full-phone-light");
      await page.setViewportSize({ width: 1600, height: 960 });
      await page.waitForTimeout(450);
      assert.equal(await child("#stopTitle").inputValue(), "Preview lunch");
      await child("#stopTitle").press("Escape");
      await inspect.waitFor();
      assert.equal(await frame.count(), 0);
      assert.equal(await transform(), before);
      await shot("full-escape");
      await click("Fit");
      await page.waitForTimeout(350);
      console.log(
        "Full Preview at 1600x960, scroll, Fit width, budget, Maximize and frame Escape restored Inspect",
      );
      assert.equal(await still.locator("main").evaluate(() => innerWidth), 1600);
      // Playwright's frame locator uses unscaled offsets for a transformed
      // child. Find the visual center using the real canvas scale instead.
      const center = async (locator, surface) => {
        const pos = await locator.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return [(r.left + r.width / 2) / innerWidth, (r.top + r.height / 2) / innerHeight];
        });
        const box = await surface.boundingBox();
        return [box.x + pos[0] * box.width, box.y + pos[1] * box.height];
      };
      const hit = async (locator, surface = inspect) =>
        page.mouse.click(...(await center(locator, surface)));
      // Chrome can drop input to a frame that has only just appeared, so wait until the frame
      // sees the pointer. Only for frames that take input themselves.
      const press = async (locator, surface) => {
        const [x, y] = await center(locator, surface);
        for (let i = 0; i < 100; i++) {
          await page.mouse.move(x + (i % 2), y);
          if (await locator.evaluate((el) => el.matches(":hover"))) break;
          await page.waitForTimeout(20);
        }
        await page.mouse.click(x, y);
      };
      await click("Browse artifacts");
      const browserPanel = page.getByRole("dialog", { name: "Workspace artifacts" });
      await browserPanel.waitFor();
      await page.keyboard.press("Escape");
      await browserPanel.waitFor({ state: "hidden" });
      await click("Browse artifacts");
      await browserPanel.getByRole("button", { name: /Lisbon workspace/ }).click();
      await browserPanel.waitFor({ state: "hidden" });
      assert.equal(await button("Select").getAttribute("aria-pressed"), "true");
      await click("Comment");
      assert.equal(await button("Comment").getAttribute("aria-pressed"), "true");
      await hit(still.locator('[data-art-id="place-12"] time'));
      await page.getByRole("textbox", { name: "Pin comment" }).waitFor();
      await click("Cancel");
      await click("Select");
      await hit(still.locator('[data-art-id="place-12"] time'));
      await page.getByText(/Generated by the page/).waitFor();
      assert.equal(await button("Edit text").count(), 0);
      await shot("selection");
      await click("Pin");
      const comment = page.getByRole("textbox", { name: "Pin comment" });
      await comment.fill("Move lunch to 13:30");
      await comment.press("Enter");
      await button("Pin 1").waitFor();
      await click("Ask · 1");
      await page.getByText("No chat is open here.").waitFor();
      await shot("pin-ask");
      await click("Dismiss");
      const pin = JSON.parse(await readFile(join(dir, "lisbon/design.json"), "utf8")).pins[0];
      assert.equal(pin.descriptor.tag, "time");
      assert.equal(pin.descriptor.ancestor, "place-12");
      await writeFile(".qa/j2a1/generated-pin.json", JSON.stringify(pin, null, 2));
      console.log("Generated pin", JSON.stringify(pin.descriptor));
      await run();
      await child(".stop").first().waitFor();
      await page.waitForTimeout(500);
      await click("Stop");
      await button("Pin 1").waitFor();
      await shot("stopped");
      await page.setViewportSize({ width: 390, height: 844 });
      await picker.click();
      await page
        .getByRole("option", { name: /Lisbon workspace/ })
        .getByTestId("artifact-snapshot")
        .waitFor();
      await page
        .getByRole("option", { name: /Lisbon workspace/ })
        .getByTestId("artifact-snapshot")
        .evaluate((el) => el.decode());
      await shot("picker-390");
      await page.keyboard.press("Escape");
      await click("Run");
      await ready();
      await checkTime("12:30");
      await page.setViewportSize({ width: 1600, height: 960 });
      // Keep the studio tab open: its background list refresh must not
      // remount the Library's poster subscriptions.
      await page.waitForTimeout(700);
      await click("Artifacts");
      await poster.waitFor();
      await frame.waitFor({ state: "detached" });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Network.enable");
      let subscriptions = 0,
        reads = 0;
      cdp.on("Network.webSocketFrameSent", ({ response: { payloadData } }) => {
        if (payloadData.includes("artifacts.poster.changed")) subscriptions++;
        else if (payloadData.includes('"artifacts.poster"')) reads++;
      });
      await page.waitForTimeout(10000);
      console.log("Library idle 10s", { subscriptions, reads });
      assert.deepEqual([subscriptions, reads], [0, 0]);
      await click("Refresh");
      await page.waitForTimeout(1000);
      assert.deepEqual([subscriptions, reads], [0, 0], "list refresh remounted posters");
      await card();
      await run();
      await page
        .locator('[data-testid^="workspace-tab-"]')
        .filter({ hasText: "Artifacts" })
        .last()
        .hover();
      await page.getByRole("button", { name: "Close", exact: true }).last().click();
      await frame.waitFor({ state: "detached" });
      await click("Artifacts");
      await checkPoster();
      await shot("library");
      await page.waitForTimeout(350);
      subscriptions = reads = 0;
      await writeFile(source, original.replace(">Lisbon weekend<", ">Edited while closed<"));
      await poster.waitFor({ state: "detached" });
      await page.waitForTimeout(800);
      console.log("Library disk change", { subscriptions, reads });
      assert.deepEqual([subscriptions, reads], [0, 1]);
      await cdp.detach();
      await page
        .getByRole("button", { name: /Design Lisbon workspace/ })
        .getByTestId("interactive-placeholder")
        .waitFor();
      await shot("library-stale");
      await writeFile(source, original);
      await checkPoster();
      await card();
      await run();
      await checkTime("12:30");
      await picker.click();
      await checkPoster(true);
      assert.equal(await frame.count(), 1);
      await shot("picker");
      await page.keyboard.press("Escape");
      assert.equal(await readFile(source, "utf8"), original);
      await writeFile(source, original.replace(">Lisbon weekend<", ">Fixture revised<"));
      await page.getByText("Updated", { exact: true }).waitFor();
      await child("header").filter({ hasText: "Fixture revised" }).waitFor();
      await shot("updated");
      await page.waitForTimeout(800);
      await click("Stop");
      await button("Pin 1").waitFor();
      await shot("pin-after-revision");
      const badge = page.getByText("Updated", { exact: true });
      await badge.waitFor({ state: "detached" });
      await writeFile(source, original.replace("<time>${esc(r.time)}</time>", ""));
      await badge.waitFor();
      await inspect.waitFor({ state: "detached" });
      await ready();
      await child(".stop").first().waitFor();
      assert.equal(await child(".stop time").count(), 0);
      await page.waitForTimeout(850);
      await click("Stop");
      await button("Pin 1").waitFor({ state: "detached" });
      await click("Pins, 1");
      await page.getByText("Element removed").waitFor();
      await shot("missing");
      await run();
      // Duplicate an ID in the rendered tree, leaving the source valid.
      await writeFile(
        source,
        original.replace(
          "</body>",
          '<script>const duplicate=document.createElement("div");duplicate.dataset.artId="workspace";duplicate.id="duplicate";document.body.append(duplicate)</script></body>',
        ),
      );
      await child("#duplicate").waitFor({ state: "attached" });
      await page.waitForTimeout(550);
      await click("Stop");
      await button("Run").waitFor();
      await page.waitForTimeout(750);
      assert.equal(await frame.count(), 0, "Stop must hold after a rejected capture");
      assert.equal(await inspect.count(), 0);
      assert.equal(await poster.count(), 0);
      await shot("stopped-no-snapshot");
      console.log("Closed-file edit and rejected duplicate-ID capture both hid stale images");
      await page.getByText("Updated", { exact: true }).waitFor({ state: "detached" });
      await writeFile(source, original);
      await page.getByText("Updated", { exact: true }).waitFor();
      await page.waitForTimeout(750);
      await button("Pin 1").waitFor();
      assert.equal(await frame.count(), 0, "a cached version returns to Inspect");
      await button("Run").waitFor();
      await shot("updated-stopped");
      console.log(
        "Lisbon selection, drafts, simulation, fresh restart, reopen and revision passed",
      );
      await choose("Mixed");
      await ready();
      await page.waitForTimeout(500);
      await click("Guide");
      await frame.waitFor({ state: "detached" });
      await click("Preview");
      const guide = page.locator('[data-art-board="guide"] iframe');
      const link = guide.contentFrame().getByText("Open demo");
      await link.waitFor();
      await press(link, guide);
      await full.waitFor();
      await child("h1").filter({ hasText: "Live" }).waitFor();
      await shot("mixed-live");
      await click("Back");
      await link.waitFor();
      assert.equal(await frame.count(), 0);
      await press(link, guide);
      await full.waitFor();
      await child("h1").filter({ hasText: "Live" }).waitFor();
      await click("Canvas");
      await button("Guide").waitFor();
      assert.equal(await frame.count(), 0);
      console.log("Static link to live Preview, Back and Canvas passed");
      await choose("motion");
      await ready();
      await child("h1").filter({ hasText: "Arrivals" }).waitFor();
      await page.waitForTimeout(1700);
      await click("Stop");
      const title = still.locator("h1");
      await title.waitFor();
      const sample = () =>
        title.evaluate((el) => {
          const css = (selector) => getComputedStyle(document.querySelector(selector));
          return [
            getComputedStyle(el).opacity,
            getComputedStyle(el).transitionDuration,
            new DOMMatrix(css("p").transform).m41,
            css("b").transform,
          ];
        });
      // Wait for the trusted editor bridge to finish initializing, even
      // when Chrome parses the heading before DOMContentLoaded.
      await still.locator("body[inert]").waitFor({ state: "attached" });
      await title.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      const first = await sample();
      assert.deepEqual(first.slice(0, 3), ["1", "0s", 0]);
      assert.notEqual(first[3], "none");
      await page.waitForTimeout(370);
      assert.deepEqual(await sample(), first);
      console.log("Inspect opacity, transition, slide X, frozen spinner", first);
      await shot("motion");
      // One control owns both manual and agent revision history.
      await hit(title);
      await click("Edit text");
      const headingEdit = page.getByLabel("Edit text in place");
      await headingEdit.fill("Welcome");
      await headingEdit.press("Enter");
      await title.filter({ hasText: "Welcome" }).waitFor();
      await run();
      await shows("h1", "Welcome");
      await click("Undo");
      await shows("h1", "Arrivals");
      await click("Redo");
      await shows("h1", "Welcome");
      console.log("Live Undo and Redo restored both versions without Stop");
      const motionFile = join(dir, "motion/test.html");
      await writeFile(motionFile, motion("Departures"));
      await shows("h1", "Departures");
      await page.waitForTimeout(1700);
      await click("Stop");
      await title.filter({ hasText: "Departures" }).waitFor();
      for (const label of ["Arrivals", "Departures"]) {
        await writeFile(motionFile, motion(label));
        await title.filter({ hasText: label }).waitFor();
        assert.equal(await frame.count(), 0);
        await shot("cached-" + label);
      }
      console.log("New revision ran. Both restored versions opened in Inspect");
      await choose("probe");
      await ready();
      const report = child("#report");
      await report.filter({ hasText: "WebSocket denied" }).waitFor();
      await report.filter({ hasText: "XHR denied" }).waitFor();
      for (const directive of ["script-src-elem", "img-src", "connect-src"])
        await report.filter({ hasText: "Blocked " + directive }).waitFor();
      await page.waitForTimeout(1800);
      const lines = await report.innerText();
      console.log(lines);
      for (const name of [
        "WebRTC",
        "Child window",
        "Child document",
        "Child index",
        "DOM",
        "cookies",
        "indexedDB",
        "fetch",
        "XHR",
        "WebSocket",
      ])
        assert.ok(lines.includes(name + " denied"), name);
      assert.equal(await frame.getAttribute("sandbox"), "allow-scripts");
      await child("#link").click();
      await child("#popup").click();
      await page.waitForTimeout(450);
      await shot("isolation");
      assert.ok(lines.includes("Links 0"));
      assert.equal(packets, 0);
      assert.deepEqual(requests, []);
      assert.equal(page.context().pages().length, 1);
      console.log(
        "No endpoint hits after resources, connections, link and popup. Frame still open after messages.",
      );
      await child("#fail").click();
      await page.getByText(/A script failed/).waitFor();
      await frame.waitFor({ state: "detached" });
      await shot("script-error");
      await click("Restart");
      await ready();
      await child("#navigate").click();
      await page.getByText(/Navigation detected/).waitFor();
      await shot("navigation");
      console.log("Endpoint after location:", requests);
      assert.deepEqual(requests, []);
      await click("Restart");
      await ready();
      await child("#meta").click();
      await page.getByText(/Navigation detected/).waitFor();
      assert.deepEqual(requests, []);
      await shot("meta-refresh");
      // Both initial runs miss the six-second deadline. Retrying the same source
      // after the simulated delay must start a fresh, responsive frame.
      const available = Date.now() + 16_000;
      await writeFile(
        join(dir, "slow/test.html"),
        `<html><body><main data-art-id="slow">Recovered</main><script>
        const end = Math.min(Date.now()+6500, ${available});
        while(Date.now()<end){}
      </script></body></html>`,
      );
      await choose("slow");
      await page.getByText(/too long to start/).waitFor();
      await shot("timeout");
      await click("Restart");
      await page.getByText(/previous run may still be stopping/).waitFor();
      await button("Retry").waitFor();
      await shot("retry");
      await page.waitForTimeout(Math.max(0, available - Date.now()));
      await click("Retry");
      await ready();
      await child("main").filter({ hasText: "Recovered" }).waitFor();
      console.log("Restart timeout explained and Retry loaded the same source");
      console.log("Isolation checks and startup recovery passed");
      await choose("Pair");
      await ready();
      const side = (id) => page.locator('[data-art-board="' + id + '"]');
      const counterButton = (id) =>
        side(id).getByTestId("interactive-preview").contentFrame().frameLocator("iframe").locator("button");
      await counterButton("left").filter({ hasText: "left" }).waitFor();
      assert.equal(await frame.count(), 1);
      await page.waitForTimeout(650);
      await click("Run right");
      const leftStill = side("left").getByTestId("inspect-preview");
      const heading = leftStill.contentFrame().locator("h1");
      await heading.waitFor();
      await page.waitForTimeout(500);
      // Focusing a source-backed block must end the other board's session.
      await hit(heading, leftStill);
      await frame.waitFor({ state: "detached" });
      await click("Edit text");
      const field = page.getByLabel("Edit text in place");
      await field.fill("Visitors");
      await field.press("Enter");
      await heading.filter({ hasText: "Visitors" }).waitFor();
      assert.match(await readFile(join(pair, "left.html"), "utf8"), />Visitors<\/h1>/);
      await click("Undo");
      await heading.filter({ hasText: "Counter" }).waitFor();
      await click("Redo");
      await heading.filter({ hasText: "Visitors" }).waitFor();
      await shot("source-backed");
      await click("Run right");
      const right = counterButton("right").filter({ hasText: "right" });
      await right.waitFor();
      await page.getByText("Starting preview…").first().waitFor({ state: "detached" });
      await press(right, side("right").getByTestId("interactive-preview"));
      await counterButton("right").filter({ hasText: "Edited" }).waitFor();
      await writeFile(join(pair, "left.html"), counter("Revised"));
      await page.waitForTimeout(5500);
      assert.equal(await counterButton("right").innerText(), "Edited");
      assert.equal(await frame.count(), 1);
      await shot("pair");
      await click("Stop");
      await frame.waitFor({ state: "detached" });
      // A narrow board must own both its label and its Run hit area.
      for (let i = 0; i < 8 && (await side("left").boundingBox()).width > 49; i++)
        await click("Zoom out");
      const small = await side("left").boundingBox();
      assert.ok(Math.abs(small.width - 48) < 1);
      for (const box of await side("left")
        .getByRole("button")
        .evaluateAll((bs) => bs.map((b) => b.getBoundingClientRect().toJSON()))) {
        assert.ok(box.left >= small.x - 0.5 && box.right <= small.x + small.width + 0.5);
      }
      await click("Run left");
      await click("Fit");
      await counterButton("left").filter({ hasText: "Revised" }).waitFor();
      assert.equal(await frame.count(), 1);
      await click("Run right");
      await counterButton("right").waitFor();
      await choose("Lisbon");
      await run();
      await child(".stop").first().waitFor();
      await choose("Pair");
      await button("Run").waitFor();
      await run();
      await counterButton("right").filter({ hasText: "right" }).waitFor();
      await writeFile(join(pair, "right.html"), "<html><body><iframe></iframe></body></html>");
      await side("right").getByRole("alert").waitFor();
      await page.waitForTimeout(650);
      assert.equal(await frame.count(), 0, "broken focus must not start a sibling");
      await button("Run left").waitFor();
      await shot("broken-focus");
      console.log("Only the focused board ran, including on reopen");
      await choose("Siblings");
      await verifySiblings(page, shot);
      // Whether storage is blocked or a private copy, nothing a board writes may outlive its run.
      await verifyStorage(page, choose);
      assert.deepEqual(requests, []);
    } catch (error) {
      await shot("failure");
      throw error;
    }
  } finally {
    console.log("All endpoint requests:", requests);
    await browser?.close();
    endpoint.close();
    udp.close();
    console.log("UDP packets:", packets);
    assert.equal(packets, 0);
  }
}
