import assert from "node:assert/strict";
import { test } from "node:test";
import { appScreen, attachFailure } from "../client/app-screen";
import type { AppError } from "../shared/app-error";

const page = { id: "sales", file: "sales.tsx", sourceRevision: "b".repeat(64), error: null, source: "one\ntwo\n  rows.sum()\nfour" };
const crash: AppError = { type: "app-error", kind: "crash", message: "rows.sum is not a function", line: 3, component: "Total", details: "TypeError: rows.sum is not a function\n    at Total (App.tsx:3:8)", drawn: true };
const opened = { code: "code", savedAt: undefined };
const now = Date.now();

test("a running App shows no banner", () => {
  assert.deepEqual(appScreen({ page, opened, now }), { stage: "app" });
  assert.deepEqual(appScreen({ page, opened: undefined, now }), { stage: "loading" });
});

test("an App that draws nothing says so quietly, unless something is wrong", () => {
  const { stage, banner, note } = appScreen({ page, opened, empty: true, now });
  assert.deepEqual([stage, banner], ["app", undefined]);
  assert.match(note!, /^Nothing was drawn/);
  assert.equal(appScreen({ page, opened, empty: true, failure: crash, now }).note, undefined);
});

test("a crash keeps the App on screen, dimmed, and names the line", () => {
  const screen = appScreen({ page, opened, failure: crash, now });
  assert.equal(screen.stage, "dim");
  assert.equal(screen.banner?.title, "The App stopped with an error");
  assert.equal(screen.banner?.text, "rows.sum is not a function (in Total, line 3)");
  assert.equal(screen.banner?.details, crash.details + "\n\nline 3:   rows.sum()");
  assert.equal(screen.line, 3);
  assert.deepEqual(screen.failure, {
    board: "sales", sourceRevision: page.sourceRevision, message: crash.message, line: 3, component: "Total", details: crash.details, crashed: true,
  });
});

test("a crash before anything was drawn shows the last still, never a blank frame", () => {
  const { stage, banner } = appScreen({ page, opened, failure: { ...crash, drawn: false }, now });
  assert.deepEqual([stage, banner?.title], ["still", "The App couldn’t start"]);
});

test("an error in a click handler leaves the App running", () => {
  const { stage, banner } = appScreen({ page, opened, failure: { ...crash, kind: "error" }, now });
  assert.deepEqual([stage, banner?.title], ["app", "Something in the App failed"]);
});

test("source that doesn't compile keeps the last working version, or says there is none", () => {
  const broken = { ...page, error: "Syntax error at line 3, column 8: Unexpected token." };
  const older = appScreen({ page: broken, opened: { code: "old", savedAt: now - 5 * 60_000 }, now });
  assert.equal(older.stage, "app");
  assert.equal(older.banner?.title, "The new version doesn’t compile");
  assert.equal(older.note, "Showing the last working version, saved 5m ago.");
  assert.equal(older.line, 3);
  assert.equal(older.failure?.message, broken.error);
  // The older version crashing doesn't hide what has to be fixed.
  const both = appScreen({ page: broken, opened: { code: "old", savedAt: now }, failure: crash, now });
  assert.deepEqual([both.stage, both.banner?.title], ["dim", "The new version doesn’t compile"]);
  const none = appScreen({ page: broken, opened: { code: null, savedAt: undefined }, now });
  assert.deepEqual([none.stage, none.banner?.title, none.note], ["still", "The App couldn’t start", undefined]);
});

test("a long list of valid names stays in Details", () => {
  const error = "Line 3 uses PieGraph, which recharts doesn't export. It exports: " + "Area, ".repeat(300) + "Bar.";
  const { banner, failure } = appScreen({ page: { ...page, error }, opened, now });
  assert.equal(banner?.text, "Line 3 uses PieGraph, which recharts doesn't export.");
  assert.ok(banner?.details.includes("It exports: Area"));
  assert.ok(failure!.message.length <= 2000);
});

test("a preview Paseo stopped says why", () => {
  assert.deepEqual(appScreen({ page, opened, stopped: "timeout", now }).banner?.text, "It took too long to start.");
  const left = appScreen({ page, opened, stopped: "navigation", now });
  assert.deepEqual([left.stage, left.banner?.text], ["still", "It tried to open another page, so it was stopped."]);
  // Another preview took over. Nothing is wrong with this one.
  const paused = appScreen({ page, opened, stopped: "stopped", now });
  assert.deepEqual([paused.stage, paused.banner, paused.failure], ["still", undefined, undefined]);
  assert.match(paused.note!, /Restart/);
});

test("an App that froze is taken down with the reason, also after an earlier error", () => {
  for (const failure of [undefined, { ...crash, kind: "error" as const }]) {
    const { stage, banner, failure: sent } = appScreen({ page, opened, failure, stopped: "hang", now });
    assert.deepEqual([stage, banner?.title], ["still", "The App stopped responding"]);
    assert.match(sent!.message, /^The App stopped responding/);
  }
  // A crash explains more, but its frame can't stay either.
  const both = appScreen({ page, opened, failure: crash, stopped: "hang", now });
  assert.deepEqual([both.stage, both.banner?.title], ["still", "The App stopped with an error"]);
});

function chat(prompt = "") {
  const box = {
    prompt,
    attachments: [] as { sourceId: string; item: { id: string } }[],
    setPrompt: (text: string) => void (box.prompt = text),
    addAttachment: (item: never) => void box.attachments.push(item),
  };
  return box;
}
const item = { id: "a", title: "Error", url: "paseo-artifacts://design/sales/a" } as never;

test("Fix with agent fills an empty chat box and never replaces typed text", async () => {
  const empty = chat();
  await attachFailure(() => empty as never, async () => item);
  assert.deepEqual([empty.prompt, empty.attachments.length], ["Fix this error.", 1]);
  const typed = chat("Also make the bars blue");
  await attachFailure(() => typed as never, async () => item);
  assert.deepEqual([typed.prompt, typed.attachments.length], ["Also make the bars blue", 1]);
});

test("a failed attach leaves the chat box as it was", async () => {
  const typed = chat("Half a thought");
  await assert.rejects(attachFailure(() => typed as never, async () => { throw Error("Wait for this chat to finish."); }), /Wait/);
  await assert.rejects(attachFailure(() => undefined, async () => item));
  assert.deepEqual([typed.prompt, typed.attachments], ["Half a thought", []]);
});

test("only a crash asks whether saved data still fits the code", () => {
  assert.equal(appScreen({ page, opened, failure: crash, now }).failure!.crashed, true);
  assert.equal(appScreen({ page, opened, failure: { ...crash, kind: "error" }, now }).failure!.crashed, undefined);
  assert.equal(appScreen({ page, opened, stopped: "hang", now }).failure!.crashed, undefined);
});
