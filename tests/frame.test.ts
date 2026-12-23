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
  const prelude = html.slice(0, -source.length).match(/^<script>([\s\S]+)<\/script>$/)![1];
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
  const document = {
    body: {},
    fonts: { ready: Promise.resolve() },
    querySelectorAll: () => [],
    addEventListener: (_name: string, fn: () => void) => fn(),
    getAnimations: () => animations,
  };
  runInNewContext(script, {
    document,
    window: { parent: { postMessage() {} }, addEventListener() {} },
    ResizeObserver: class {
      observe() {}
    },
  });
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
  assert.doesNotMatch(interactiveDocument("<main>test</main>", "poster"), /keydown/);
});

test("a live board reruns the restored source even when that revision has a still", async () => {
  const { playbackPhase } = await import("../client/frame");
  assert.equal(playbackPhase(false, false, true), "starting");
  assert.equal(playbackPhase(false, false, false), "checking");
  assert.equal(playbackPhase(false, true, true), "stopped");
});
