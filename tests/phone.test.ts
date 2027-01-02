import { test } from "node:test";
import assert from "node:assert/strict";
import { canDrag, phoneLayout, recentOnPhone, readingOffset, boardNotice } from "../client/phone";

test("phone touch scrolls, wide touch and mouse drag the canvas", () => {
  assert.equal(canDrag("touch", true), false);
  assert.equal(canDrag("touch", false), true);
  assert.equal(canDrag("mouse", true), true);
  assert.equal(canDrag("pen", true), true);
});

test("only phones get the reader, including a rotated touch browser", () => {
  assert.equal(phoneLayout("android", true, false), true);
  assert.equal(phoneLayout("ios", true, false), true);
  assert.equal(phoneLayout("web", true, false), false);
  assert.equal(phoneLayout("web", false, true), true);
  assert.equal(phoneLayout("web", false, false), false);
});

test("Last open comes first without changing the desktop list", () => {
  const cards = [{ openedAt: 2 }, {}, { openedAt: 9 }];
  assert.deepEqual(recentOnPhone(cards), [cards[2], cards[0], cards[1]]);
  assert.equal(cards[0].openedAt, 2);
  assert.equal(boardNotice("Offline", 1), "Offline");
  assert.match(boardNotice(undefined, 1)!, /changed/i);
});

test("rotation keeps the reading fraction, including the last line", () => {
  assert.equal(readingOffset(400, 800, 1200), 600);
  assert.equal(readingOffset(800, 800, 500), 500);
  assert.equal(readingOffset(0, 0, 500), 0);
});

test("a new comment retries the same draft once against the latest revision", async () => {
  const { saveComment } = await import("../client/phone");
  const attempts: string[] = [];
  const save = async (revision: string) => {
    attempts.push(revision);
    if (revision === "old") throw Error("changed");
    return { saved: true };
  };
  const latest = async () => "new";
  await saveComment("pin", "old", save, latest);
  assert.deepEqual(attempts, ["old", "new"]);
  await assert.rejects(saveComment("delete", "old", save, latest));
  assert.deepEqual(attempts, ["old", "new", "old"]);
});

test("an amended pin can follow a design revision without replaying a delete", async () => {
  const { saveComment } = await import("../client/phone");
  const revisions: string[] = [];
  await saveComment("amend", "old", async revision => {
    revisions.push(revision);
    if (revision === "old") throw Error("changed");
    return { saved: true };
  }, async () => "new");
  assert.deepEqual(revisions, ["old", "new"]);
});
