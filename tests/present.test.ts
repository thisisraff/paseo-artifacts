import { test } from "node:test";
import assert from "node:assert/strict";
import { begin, navigationTokens, presentationKeys, step } from "../client/present";

test("Present begins on the selected slide, stays in bounds and supports direct jumps", () => {
  const selected = begin(5, 2);
  assert.equal(selected.index, 2);
  let cursor = step(selected, "ArrowRight");
  assert.equal(cursor.index, 3);
  cursor = step(cursor, " ");
  assert.equal(cursor.index, 4);
  assert.equal(step(cursor, "PageDown").index, 4);
  assert.equal(step(cursor, "click").index, 4);
  assert.equal(step(cursor, "PageUp").index, 3);
  cursor = step(cursor, "Home");
  assert.equal(cursor.index, 0);
  assert.equal(step(cursor, "ArrowLeft").index, 0);
  assert.equal(step(cursor, "PageUp").index, 0);
  assert.equal(step(cursor, "PageDown").index, 1);
  assert.equal(step(cursor, "click").index, 1);
  assert.equal(step(cursor, "End").index, 4);
  assert.equal(step(step(cursor, "End"), "ArrowLeft").index, 3);
  assert.equal(step(begin(1, 0), "ArrowRight").index, 0);
});

test("Escape restores the starting selection and ignores late slide events", () => {
  const start = begin(5, 2);
  const exit = step(step(start, "End"), "Escape");
  assert.equal(exit.active, false);
  assert.equal(exit.index, 2);
  assert.deepEqual(step(exit, "click"), exit);
});

test("only the current frame’s navigation tokens can step or exit Present", () => {
  const old = navigationTokens();
  const frame = navigationTokens();
  for (const key of [...presentationKeys, "click"]) {
    assert.equal(frame.receive(key), undefined);
    assert.equal(frame.receive(old.tokens[key]), undefined);
    assert.equal(frame.receive(frame.tokens[key]), key);
  }
  assert.equal(frame.receive({ type: "artifact-poster" }), undefined);
  assert.equal(frame.receive(undefined), undefined);
});
