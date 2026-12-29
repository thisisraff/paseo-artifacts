import { test } from "node:test";
import assert from "node:assert/strict";
import { frameState, initialFrame } from "../client/frame";

test("a silent preview times out, allows a manual retry and ignores old callbacks", () => {
  const failed = frameState(initialFrame, { type: "timeout", attempt: 0 });
  assert.equal(failed.phase, "failed");
  const next = frameState(failed, { type: "retry", attempt: 0 });
  assert.deepEqual(next, { phase: "loading", attempt: 1 });
  assert.equal(frameState(next, { type: "loaded", attempt: 0 }), next);
  const loaded = frameState(next, { type: "loaded", attempt: 1 });
  assert.equal(loaded.phase, "loaded");
  assert.equal(frameState(loaded, { type: "error", attempt: 1 }), loaded);
  assert.equal(frameState(loaded, { type: "timeout", attempt: 1 }), loaded);
});

test("startup errors allow just one automatic retry", () => {
  const waiting = frameState(initialFrame, { type: "startup", attempt: 0 });
  assert.equal(waiting.phase, "retrying");
  const second = frameState(waiting, { type: "retry", attempt: 0 });
  assert.equal(frameState(second, { type: "startup", attempt: 1 }).phase, "failed");
});

test("only the active, loaded run accepts one bounded snapshot, never a command or a stale message", async () => {
  const { takeSnapshot } = await import("../client/frame");
  const receive = takeSnapshot("current");
  const shot = {
    type: "artifact-poster",
    instance: "current",
    seen: 0,
    html: "<html><body>Lisbon</body></html>",
    width: 360,
    height: 700,
  };
  assert.equal(receive(shot, false), undefined);
  for (const bad of [
    null,
    { ...shot, type: "navigate" },
    { ...shot, instance: "old" },
    { ...shot, key: "other" },
    { ...shot, width: -1 },
    { ...shot, seen: 1 },
    { ...shot, html: "x".repeat(256001) },
  ])
    assert.equal(receive(bad, true), undefined);
  assert.equal(receive(shot, true)?.html, shot.html);
  assert.equal(receive(shot, true), undefined);
});

test("interactive run locks WebRTC and child frame access before page code", async () => {
  const { runInNewContext } = await import("node:vm");
  const { interactiveDocument } = await import("../client/frame");
  const source = "<script>firstPageScript()</script>";
  const html = interactiveDocument(source);
  assert.ok(html.endsWith(source));
  const prelude = html.slice(0, -source.length).match(/^<script>([\s\S]+?)<\/script>/)![1];
  const rtc = [
    "RTCPeerConnection",
    "webkitRTCPeerConnection",
    "RTCDataChannel",
    "RTCRtpSender",
    "RTCRtpReceiver",
    "RTCNewFeature",
  ];
  class ChildFrame {
    get contentWindow() {
      return { RTCPeerConnection: class {} };
    }
    get contentDocument() {
      return { defaultView: this.contentWindow };
    }
  }
  const context = {
    HTMLIFrameElement: ChildFrame,
    ...Object.fromEntries(rtc.map((k) => [k, class {}])),
  };
  runInNewContext(prelude, context);
  for (const key of rtc) {
    assert.equal(runInNewContext("typeof " + key, context), "undefined");
    assert.equal(
      runInNewContext('Reflect.defineProperty(globalThis,"' + key + '",{value:1})', context),
      false,
    );
  }
  assert.equal(new ChildFrame().contentWindow, null);
  assert.equal(new ChildFrame().contentDocument, null);
});

test("a restart timeout explains renderer recovery separately from first startup", async () => {
  const { startupMessage } = await import("../client/frame");
  assert.match(startupMessage(0), /too long to start/);
  assert.match(startupMessage(1), /still .*stopping/);
  assert.match(startupMessage(2), /few seconds/);
});

test("focus stays on a broken interactive board instead of starting a sibling", async () => {
  const { focusedBoard } = await import("../client/frame");
  const fixed = { id: "reference", html: "ok", error: null };
  const first = { ...fixed, id: "first", mode: "interactive" as const };
  const next = { ...first, id: "next" };
  const pages = [fixed, { ...first, id: "invalid", error: "invalid" }, first, next];
  assert.equal(focusedBoard(pages)?.id, first.id);
  assert.equal(focusedBoard(pages, "reference")?.id, first.id);
  assert.equal(focusedBoard(pages, "invalid")?.id, "invalid");
  assert.equal(focusedBoard(pages, "next")?.id, next.id);
  assert.equal(focusedBoard([fixed]), undefined);
});

test("a focused board starts once on a confirmed miss, never while checking or after Stop or failure", async () => {
  const { phaseAfterCheck } = await import("../client/frame");
  assert.equal(phaseAfterCheck("checking", undefined), "checking");
  // Stays open to a later miss, when its saved data changes.
  assert.equal(phaseAfterCheck("checking", true), "checking");
  assert.equal(phaseAfterCheck("checking", false), "starting");
  for (const phase of ["running", "stopped", "timeout", "script"] as const)
    assert.equal(phaseAfterCheck(phase, false), phase);
});

test("only a live probe's matching response releases the shared renderer gate", async () => {
  const { probeReply } = await import("../client/frame");
  assert.equal(probeReply("abc", "abc", false), false);
  assert.equal(probeReply("abc", "old", true), false);
  assert.equal(probeReply("abc", { nonce: "abc" }, true), false);
  assert.equal(probeReply("abc", "abc", true), true);
});

test("Inspect follows rendered IDs and disambiguates repeated text without guessing at removed targets", async () => {
  const { resolveTarget } = await import("../shared/runtime-protocol");
  const descriptor = { tag: "button", role: "button", text: "Lunch", ancestor: "root", path: [0] };
  const a = { element: "generated-0", descriptor };
  const moved = { ...a, element: "generated-1", descriptor: { ...descriptor, path: [1] } };
  assert.equal(resolveTarget([moved], a), moved);
  assert.equal(resolveTarget([moved, a], a), a);
  assert.equal(
    resolveTarget([{ ...a, descriptor: { ...descriptor, text: "Museum" } }], a),
    undefined,
  );
  const named = { ...a, descriptor: { ...descriptor, renderedId: "lunch" } };
  const renamed = { ...named, descriptor: { ...named.descriptor, text: "Late lunch" } };
  assert.equal(resolveTarget([renamed], named), renamed);
  assert.equal(resolveTarget([moved], named), undefined);
});

test("Inspect treats even markup-like source IDs as data in the static measurement script", async () => {
  const { frameDocument } = await import("../client/runtime");
  const content = "<html><body><p>Safe</p></body></html>";
  const doc = frameDocument(content, "workspace", null, ["</script><script>unsafe()</script>"]);
  assert.equal(doc.split("</script>").length, 2);
  assert.equal(doc.split("<script>").length, 2);
  assert.ok(doc.endsWith(content));
  assert.match(doc, /animation-play-state:paused/);
  assert.match(doc, /transition:none/);
});

test("Inspect finishes finite entry animations and freezes unbounded ones in place", async () => {
  const { runInNewContext } = await import("node:vm");
  const { frameDocument } = await import("../client/runtime");
  const script = frameDocument("<html><body></body></html>", "workspace", null, ["title"])
    .split("<script>")[1]
    .split("</script>")[0];
  const animations = [600, 1400, Infinity].map((endTime) => ({
    effect: { getComputedTiming: () => ({ endTime }) },
    currentTime: 27,
    paused: false,
    pause() {
      this.paused = true;
    },
  }));
  const sent: unknown[] = [];
  const document = {
    body: {},
    documentElement: { scrollWidth: 1200 },
    fonts: { ready: Promise.resolve() },
    querySelectorAll: () => [],
    addEventListener: (_name: string, fn: () => void) => fn(),
    getAnimations: () => animations,
  };
  runInNewContext(script, {
    document,
    innerWidth: 468,
    window: { parent: { postMessage: (m: unknown) => sent.push(m) }, addEventListener() {} },
    ResizeObserver: class {
      observe() {}
    },
  });
  // The canvas scales a page that is wider than its frame.
  const [{ frame, content }] = sent as { frame: number; content: number }[];
  assert.deepEqual([frame, content], [468, 1200]);
  assert.ok(animations.every((a) => a.paused));
  assert.deepEqual(
    animations.map((a) => a.currentTime),
    [600, 1400, 27],
  );
});

test("full Preview starts fresh, fits by width on demand and exits to Inspect", async () => {
  const { previewScale, playbackPhase } = await import("../client/frame");
  assert.equal(previewScale(1600, 390, false), 1);
  assert.equal(previewScale(1600, 390, true), 390 / 1600);
  assert.equal(previewScale(800, 1200, true), 1.5);
  assert.equal(playbackPhase(true, false), "starting");
  assert.equal(playbackPhase(true, true), "starting");
  assert.equal(playbackPhase(false, true), "stopped");
  assert.equal(playbackPhase(false, false), "checking");
});

test("only full Preview relays a trusted Escape with its own one-run key", async () => {
  const { runInNewContext } = await import("node:vm");
  const { interactiveDocument } = await import("../client/frame");
  const html = interactiveDocument("<main>test</main>", "poster", "exit-token");
  let keydown: (e: { key: string; isTrusted: boolean }) => void = () => {};
  const messages: unknown[] = [];
  const script = html
    .split("<script>")
    .find((s) => s.includes("exit-token"))
    ?.split("</script>")[0];
  assert.ok(script);
  runInNewContext(script, {
    parent: { postMessage: (msg: unknown) => messages.push(msg) },
    document: { currentScript: { remove() {} } },
    addEventListener: (name: string, fn: typeof keydown) => {
      if (name === "keydown") keydown = fn;
    },
  });
  keydown({ key: "Escape", isTrusted: false });
  keydown({ key: "Enter", isTrusted: true });
  assert.deepEqual(messages, []);
  keydown({ key: "Escape", isTrusted: true });
  assert.deepEqual(messages, ["exit-token"]);
  assert.doesNotMatch(interactiveDocument("<main>test</main>", "poster"), /Escape/);
});

test("a live board reruns the restored source even when that revision has a still", async () => {
  const { playbackPhase } = await import("../client/frame");
  assert.equal(playbackPhase(false, false, true), "starting");
  assert.equal(playbackPhase(false, false, false), "checking");
  assert.equal(playbackPhase(false, true, true), "stopped");
});

test("a still waits for a chart to finish, not for a page at rest, and never holds a user's change", async (t) => {
  const { chromium } = await import("playwright-core");
  const { contained, interactiveDocument } = await import("../client/frame");
  const browser = await chromium.launch({ channel: "chrome" }).catch((error) => {
    if (/is not found/.test(error.message)) return null;
    throw error;
  });
  if (!browser) return t.skip("needs Google Chrome");
  t.after(() => browser.close());
  // As chart libraries do: wait 0.4 s, then draw one attribute per frame for 1.5 s.
  const chart = `<svg><rect height="0"/></svg><script>
    const bar=document.querySelector("rect");let start;
    requestAnimationFrame(function step(now){
      const at=now-(start??=now)-400;
      if(at>=0)bar.setAttribute("height",Math.round(Math.min(1,at/1500)*160));
      if(at<1500)requestAnimationFrame(step);
    })</script>`;
  const button = `<button style="position:fixed;inset:0">Before</button><script>
    document.querySelector("button").onpointerdown=e=>{e.target.textContent="After"}</script>`;
  const spinner = "<style>@keyframes r{to{rotate:1turn}}p{animation:r 1s infinite}</style><p>Busy</p>";
  const endless = "<script>(function f(){document.body.dataset.at=performance.now();requestAnimationFrame(f)})()</script>";
  // A busy computer: the browser runs no frame until 350 ms after load.
  const late = `<script>{const frame=requestAnimationFrame.bind(window);let free=false;
    addEventListener("load",()=>setTimeout(()=>{free=true},350));
    window.requestAnimationFrame=run=>frame(function wait(now){free?run(now):frame(wait)})}</script>`;
  const cancelled = "<p>Plain</p><script>cancelAnimationFrame(requestAnimationFrame(()=>{}))</script>";
  async function capture(body: string, press = false, before = "") {
    const page = await browser!.newPage();
    await page.route("http://still.test/", (route) =>
      route.fulfill({ contentType: "text/html", body: "<body style='margin:0'></body>" }));
    await page.goto("http://still.test/");
    const html = contained(before + interactiveDocument(`<html><body>${body}</body></html>`, "one"));
    const shot = page.evaluate<{ ms: number; html: string }>(`new Promise((done) => {
      const frame = document.createElement("iframe");
      let loaded = 0;
      frame.sandbox.add("allow-scripts");
      frame.onload = () => { loaded = performance.now(); document.title = "loaded"; };
      addEventListener("message", ({ data }) => done({ ms: performance.now() - loaded, html: data.html }));
      frame.srcdoc = ${JSON.stringify(html)};
      document.body.append(frame);
    })`);
    if (press) {
      await page.waitForFunction("document.title === 'loaded'");
      await page.waitForTimeout(500);
      await page.mouse.click(50, 50);
    }
    return shot;
  }
  const [finished, rest, busy, never, pressed, starved, unused] = await Promise.all([
    capture(chart), capture("<p>Plain</p>"), capture(spinner), capture(endless), capture(button + chart, true),
    capture(chart, false, late), capture(cancelled),
  ]);
  assert.match(finished.html, /height="160"/);
  // Relative, so a slow machine doesn't fail it.
  assert.ok(rest.ms < finished.ms / 2, `at rest ${rest.ms} ms, chart ${finished.ms} ms`);
  assert.ok(busy.ms < finished.ms / 2, `endless animation ${busy.ms} ms`);
  // The page loads a little before the frame around it, where this is timed.
  assert.ok(never.ms >= 2000, `never settles ${never.ms} ms`);
  assert.match(pressed.html, />Before</);
  assert.match(starved.html, /height="160"/, "frames came late");
  assert.ok(unused.ms < finished.ms / 2, `a cancelled frame ${unused.ms} ms`);
});

test("saved data gets one still per change, once the page has settled", async (t) => {
  const { chromium } = await import("playwright-core");
  const { contained, interactiveDocument } = await import("../client/frame");
  const browser = await chromium.launch({ channel: "chrome" }).catch((error) => {
    if (/is not found/.test(error.message)) return null;
    throw error;
  });
  if (!browser) return t.skip("needs Google Chrome");
  t.after(() => browser.close());
  // The answer to each request grows the bar for 0.6 s.
  const board = `<svg><rect height="0"/></svg><script>
    const bar=document.querySelector("rect");
    addEventListener("message",({data})=>{let start;requestAnimationFrame(function step(now){
      const at=Math.min(1,(now-(start??=now))/600);
      bar.setAttribute("height",Math.round((data.id-1+at)*100));
      if(at<1)requestAnimationFrame(step)})})</script>`;
  const endless = "<script>(function f(){document.body.dataset.at=performance.now();requestAnimationFrame(f)})()</script>";
  async function shots(body: string, answers: number[]) {
    const page = await browser!.newPage();
    // Chrome crashes when about:blank embeds a sandboxed frame.
    await page.route("http://still.test/", (route) =>
      route.fulfill({ contentType: "text/html", body: "<body></body>" }));
    await page.goto("http://still.test/");
    const html = contained(interactiveDocument(`<html><body>${body}</body></html>`, "one"));
    return page.evaluate<{ seen: number; height: string; ms: number }[]>(`new Promise((done) => {
      const frame = document.createElement("iframe"), shots = [];
      let sent = 0;
      frame.sandbox.add("allow-scripts");
      addEventListener("message", ({ data }) => {
        if (data.type !== "artifact-poster") return;
        shots.push({ seen: data.seen, height: /height="(\\d+)"/.exec(data.html)?.[1], ms: performance.now() - sent });
        if (data.seen) return setTimeout(() => done(shots), 700);
        for (const id of ${JSON.stringify(answers)}) frame.contentWindow.postMessage({ type: "artifact-data", id }, "*");
        sent = performance.now();
      });
      frame.srcdoc = ${JSON.stringify(html)};
      document.body.append(frame);
    })`);
  }
  const [one, burst, never] = await Promise.all([shots(board, [1]), shots(board, [1, 2]), shots(endless, [1])]);
  assert.deepEqual(one.map((s) => [s.seen, s.height]), [[0, "0"], [1, "100"]]);
  assert.deepEqual(burst.map((s) => [s.seen, s.height]), [[0, "0"], [2, "200"]]);
  // Stop waits two seconds at most.
  assert.deepEqual(never.map((s) => s.seen), [0, 1]);
  assert.ok(never[1].ms < 1900, `never settles ${never[1].ms} ms`);
});

test("a board that never settles still gets regular stills while its data keeps changing", async (t) => {
  const { chromium } = await import("playwright-core");
  const { contained, interactiveDocument } = await import("../client/frame");
  const browser = await chromium.launch({ channel: "chrome" }).catch((error) => {
    if (/is not found/.test(error.message)) return null;
    throw error;
  });
  if (!browser) return t.skip("needs Google Chrome");
  t.after(() => browser.close());
  // A focus timer: its ring glides for the whole second until the next save.
  const timer = `<style>circle{transition:stroke-dashoffset 1s linear}</style>
    <svg><circle r="40" stroke-dasharray="400"/></svg><script>
    addEventListener("message",({data})=>{
      document.querySelector("circle").style.strokeDashoffset=data.id*20})</script>`;
  const endless = "<script>(function f(){document.body.dataset.at=performance.now();requestAnimationFrame(f)})()</script>";
  async function stills(body: string, every: number) {
    const page = await browser!.newPage();
    await page.route("http://still.test/", (route) =>
      route.fulfill({ contentType: "text/html", body: "<body></body>" }));
    await page.goto("http://still.test/");
    const html = contained(interactiveDocument(`<html><body>${body}</body></html>`, "one"));
    return page.evaluate<number[]>(`new Promise((done) => {
      const frame = document.createElement("iframe"), seen = [];
      frame.sandbox.add("allow-scripts");
      addEventListener("message", ({ data }) => {
        if (data.type !== "artifact-poster") return;
        seen.push(data.seen);
        if (seen.length > 1) return;
        let id = 0;
        const send = () => frame.contentWindow.postMessage({ type: "artifact-data", id: ++id }, "*");
        send();
        setInterval(send, ${every});
        setTimeout(() => done(seen.slice(1)), 6000);
      });
      frame.srcdoc = ${JSON.stringify(html)};
      document.body.append(frame);
    })`);
  }
  for (const [name, seen] of Object.entries(Object.fromEntries(await Promise.all([
    stills(timer, 1000).then((s) => ["timer", s] as const),
    stills(endless, 1000).then((s) => ["endless", s] as const),
    stills(endless, 100).then((s) => ["faster than a still settles", s] as const),
  ])))) assert.ok(seen.length >= 2, `${name}: ${seen.length} stills`);
});

test("a still taken at its deadline shows the reply that came just before it", async (t) => {
  const { chromium } = await import("playwright-core");
  const { contained, interactiveDocument } = await import("../client/frame");
  const browser = await chromium.launch({ channel: "chrome" }).catch((error) => {
    if (/is not found/.test(error.message)) return null;
    throw error;
  });
  if (!browser) return t.skip("needs Google Chrome");
  t.after(() => browser.close());
  // A slider saves every 150 ms, then once more `at` ms after its first save. The page draws
  // each reply 30 ms later. It asks for the last one itself, so timers outside it don't matter.
  async function last(at: number) {
    const page = await browser!.newPage();
    await page.route("http://still.test/", (route) =>
      route.fulfill({ contentType: "text/html", body: "<body></body>" }));
    await page.goto("http://still.test/");
    const html = contained(interactiveDocument(`<html><body><p>0</p><script>
      let first=0;
      addEventListener("message",({data})=>{
        setTimeout(()=>{document.querySelector("p").textContent=data.id},30);
        if(first)return;
        first=performance.now();
        const ask=()=>performance.now()-first<${at}?setTimeout(ask,0):parent.postMessage("again","*");
        setTimeout(ask,1400);
      })</script></body></html>`, "one"));
    return page.evaluate<{ seen: number; shown: number }>(`new Promise((done) => {
      const frame = document.createElement("iframe");
      let id = 0, still;
      const reply = () => frame.contentWindow.postMessage({ type: "artifact-data", id: ++id }, "*");
      frame.sandbox.add("allow-scripts");
      addEventListener("message", ({ data }) => {
        if (data === "again") {
          reply();
          setTimeout(() => done(still), 700);
        }
        if (data.type === "artifact-poster")
          still = { seen: data.seen, shown: +/<p>(\\d+)/.exec(data.html)[1] };
      });
      frame.onload = () => { for (let i = 0; i < 10; i++) setTimeout(reply, 500 + i * 150); };
      frame.srcdoc = ${JSON.stringify(html)};
      document.body.append(frame);
    })`);
  }
  // The deadline is 1500 ms after the first save.
  const times = Array.from({ length: 13 }, (_, i) => 1460 + i * 4);
  const stills = await Promise.all(times.map(last));
  assert.deepEqual(stills.map((s) => s.shown), stills.map((s) => s.seen));
});
