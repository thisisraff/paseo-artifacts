import assert from "node:assert/strict";
import { test } from "node:test";
import { askLabel, close, leave, listPins, pinStatus, summary, type Open } from "../client/pins";
import { place, beside, overlaps, type Rect } from "../client/placement";
import { attachment, failureAttachment, newPins, type Pin } from "../shared/feedback";

const pin = (n: number, extra: Partial<Pin> = {}): Pin => ({
  pin: n, board: "booking", element: "title", u: 0, v: 0, text: "Note " + n, generation: 0, ...extra,
});

test("each pin state has one plain label, and only finished pins fold away", () => {
  const labels = (extra: Partial<Pin>, removed = false) => {
    const { label, done } = pinStatus(pin(1, extra), removed);
    return [label, done];
  };
  assert.deepEqual(labels({}), ["To send", false]);
  assert.deepEqual(labels({ sent: "a" }), ["With the agent", false]);
  assert.deepEqual(labels({ retry: "not-applied" }), ["Not done", false]);
  assert.deepEqual(labels({ retry: "unverified" }), ["Check result", false]);
  // Often nothing shows whether the agent changed it.
  assert.match(pinStatus(pin(1, { retry: "unverified" })).detail!, /may have changed/);
  assert.deepEqual(labels({ unconfirmed: true }), ["Check the chat", false]);
  assert.deepEqual(labels({ sent: "a", resolution: "Cut" }), ["Resolved", true]);
  assert.deepEqual(labels({ sent: "a", noChange: "One fare" }), ["No change", true]);
  assert.deepEqual(labels({ sent: "a", resolution: "Cut", undone: true }), ["Undone", false]);
  assert.deepEqual(labels({}, true), ["Element removed", false]);
  // A block that the App has, on a tab nobody has open. It doesn't hide what the agent did.
  assert.equal(pinStatus(pin(1), "hidden").label, "Not showing");
  assert.equal(pinStatus(pin(1), "hidden").done, false);
  assert.equal(pinStatus(pin(1, { sent: "a", resolution: "Cut" }), "hidden").label, "Resolved");
  // Removing the element can be exactly what the pin asked for.
  assert.deepEqual(labels({ sent: "a", resolution: "Cut" }, true), ["Resolved", true]);
  assert.equal(pinStatus(pin(1, { sent: "a", resolution: "Cut" })).agent, "Cut");
  assert.doesNotMatch(pinStatus(pin(1, { sent: "a" })).detail!, /Reopen/);
});

test("the list groups by board only when several have pins, and folds finished ones", () => {
  const boards = [{ id: "booking", title: "Seat booking" }, { id: "done", title: "Confirmation" }];
  const done = pin(4, { sent: "a", resolution: "Cut" });
  const one = listPins([pin(3), done, pin(1)], boards);
  assert.deepEqual(one.groups.map((g) => [g.title, g.pins.map((p) => p.pin)]), [[undefined, [1, 3]]]);
  assert.deepEqual(one.done.map((p) => p.pin), [4]);
  const two = listPins([pin(1), done, pin(2, { board: "done" }), pin(5, { board: "gone" })], boards);
  assert.deepEqual(
    two.groups.map((g) => [g.title, g.pins.map((p) => p.pin)]),
    [["Seat booking", [1]], ["Confirmation", [2]], ["gone", [5]]],
  );
  // A finished pin on another board still names the boards, so it can be told apart.
  const folded = listPins([pin(1), pin(2, { board: "done", sent: "a", noChange: "No" })], boards);
  assert.equal(folded.groups[0].title, "Seat booking");
  assert.equal(summary([pin(1), pin(2), pin(3, { sent: "a" }), done]), "2 to send, 1 with the agent, 1 done");
});

test("Ask says what it would do with the pins", () => {
  const base = { waiting: 3, change: undefined, working: false, wide: false };
  assert.equal(askLabel(base), "Ask · 3");
  assert.equal(askLabel({ ...base, wide: true }), "Ask about 3 pins");
  assert.equal(askLabel({ ...base, waiting: 1, wide: true }), "Ask about 1 pin");
  assert.equal(askLabel({ ...base, waiting: 0 }), "Ask");
  assert.equal(askLabel({ ...base, change: 0 }), "Attached");
  assert.equal(askLabel({ ...base, change: 0, wide: true }), "Attached to the chat");
  assert.equal(askLabel({ ...base, change: 1 }), "Ask · 1 new");
  assert.equal(askLabel({ ...base, change: "update" }), "Ask · update");
  assert.equal(askLabel({ ...base, working: true }), "Chat is working");
  assert.equal(askLabel({ ...base, waiting: 0, working: true }), "Ask");
});

test("an attachment knows whether pins were only added since", () => {
  const { text } = attachment("1", "Booking", "booking", [pin(1), pin(3)]);
  assert.equal(newPins(text, [pin(1), pin(3)]), 0);
  assert.equal(newPins(text, [pin(1), pin(2), pin(3), pin(4)]), 2);
  assert.equal(newPins(text, [pin(1), pin(3, { text: "Other" })]), "update");
  assert.equal(newPins(text, [pin(1), pin(4)]), "update");
  const selection = attachment("1", "Booking", "booking", [], { board: "booking", element: "title" });
  assert.equal(newPins(selection.text, []), 0);
  assert.equal(newPins(selection.text, [pin(1)]), 1);
});

test("an App's error says what to do when its file is empty", () => {
  const { text } = failureAttachment("1", "Booking", "booking", "sales.tsx", { board: "sales", sourceRevision: "1", message: "Failed" });
  assert.match(text, /file is empty, there is nothing to patch.*paseo_artifacts_render.*source.*same screen\.id.*component.*sourceRevision as baseRevision/);
});

test("closing keeps typed words and drops an untouched comment, and one thing is open at a time", () => {
  const note = { board: "booking", element: "title", u: 0, v: 0 };
  assert.equal(leave({ ...note, text: "  " }, []), undefined);
  assert.equal(leave({ ...note, pin: 1, text: "Note 1" }, [pin(1)]), undefined);
  assert.equal(leave({ ...note, pin: 1, text: "Shorter" }, [pin(1)])?.text, "Shorter");
  // Its pin went while it was being edited. The words are still the user's.
  assert.equal(leave({ ...note, pin: 9, text: "Note 9" }, [pin(1)])?.text, "Note 9");
  const typed = { ...note, text: "Shorter" };
  const opens: (Open | undefined)[] = [undefined, { kind: "list" }, { kind: "pin", pin: 1 }, { kind: "style" }];
  for (const next of opens) {
    assert.deepEqual(close(next, typed, []), { open: next, comment: typed });
    assert.deepEqual(close(next, { ...note, text: "" }, []), { open: next, comment: undefined });
  }
  const write: Open = { kind: "write" };
  assert.deepEqual(close(write, { ...note, text: "" }, []), { open: write, comment: { ...note, text: "" } });
});

// The pane and board from the approved "One pin" drawing.
const pane = { width: 480, height: 644 };
const board = { left: 30, top: 189, width: 420, height: 266 };
const element = { left: 46, top: 267, width: 152, height: 68 };
const marker = { x: 48, y: 269 };
const card = { width: 264, height: 72 };
const inside = (r: Rect, p = pane) =>
  r.left >= 8 && r.top >= 8 && r.left + r.width <= p.width - 8 && r.top + r.height <= p.height - 52;

test("the card takes empty canvas beside the board first, joined to its marker by a line", () => {
  const spot = place({ pane, board, boards: [board], element, marker, card });
  const rect = { ...spot, ...card };
  assert.ok(inside(rect) && !overlaps(rect, board));
  assert.equal(rect.top + rect.height, board.top - 8);
  assert.ok(spot.line);
  assert.equal(spot.line.top, rect.top + rect.height);
  assert.equal(spot.line.top + spot.line.height, marker.y);
  assert.ok(spot.line.left >= rect.left && spot.line.left <= marker.x - 5);
  // Another board in that space sends it elsewhere.
  const above = { left: 30, top: 20, width: 420, height: 130 };
  const moved = place({ pane, board, boards: [board, above], element, marker, card });
  assert.ok(![board, above].some((b) => overlaps({ ...moved, ...card }, b)));
  assert.equal(moved.top, board.top + board.height + 8);
});

test("without empty canvas the card sits on the board, flips at edges and leaves the element clear", () => {
  for (const zoomed of [{ left: -200, top: -100, width: 1400, height: 1400 }])
    for (const left of [10, 120, 300, 420])
      for (const top of [12, 150, 300, 500, 560]) {
        const el = { left, top, width: 50, height: 24 };
        const tip = { x: left + 2, y: top + 2 };
        const spot = place({ pane, board: zoomed, boards: [zoomed], element: el, marker: tip, card });
        const rect = { ...spot, ...card };
        assert.ok(inside(rect), JSON.stringify({ el, rect }));
        assert.ok(!overlaps(rect, el), JSON.stringify({ el, rect }));
        assert.ok(!overlaps(rect, { left: tip.x - 29, top: tip.y, width: 24, height: 24 }));
        assert.equal(spot.line, undefined);
      }
});

test("a card too tall for the space beside its element gets shorter instead of covering it", () => {
  // The headline beside the chat and at 390 px, then small elements across a board that fills the pane.
  const headlines = [
    { pane: { width: 560, height: 800 }, element: { left: 38, top: 372, width: 486, height: 96 } },
    { pane: { width: 390, height: 704 }, element: { left: 24, top: 300, width: 340, height: 92 } },
  ];
  const spread = [40, 220, 420].flatMap((left) =>
    [60, 330, 700].map((top) => ({ pane: headlines[0].pane, element: { left, top, width: 126, height: 64 } })),
  );
  for (const { pane, element } of [...headlines, ...spread])
    for (const height of [200, 380, 470]) {
      const full = { left: -20, top: -20, width: pane.width + 40, height: pane.height + 40 };
      const tip = { x: element.left + 2, y: element.top + 2 };
      const spot = place({ pane, board: full, boards: [full], element, marker: tip, card: { width: 264, height } });
      const rect = { ...spot, width: 264, height: spot.height ?? height };
      const about = JSON.stringify({ element, height, rect });
      assert.ok(inside(rect, pane), about);
      assert.ok(!overlaps(rect, element), about);
      assert.ok(rect.height >= 96 && rect.height <= height, about);
    }
  // Empty canvas counts too, with the line.
  const tall = place({ pane, board: { ...board, height: 400 }, boards: [{ ...board, height: 400 }], element: { left: 40, top: 189, width: 400, height: 390 }, marker: { x: 42, y: 191 }, card: { width: 264, height: 260 } });
  assert.ok(tall.height && tall.line);
  // No useful space: short enough to read and scroll, over as little of the element as possible.
  const huge = { left: 20, top: 40, width: 440, height: 520 };
  const over = place({ pane, board: huge, boards: [huge], element: huge, marker: { x: 22, y: 42 }, card: { width: 264, height: 290 } });
  assert.equal(over.height, 160);
  assert.ok(inside({ ...over, width: 264, height: 160 }));
});

test("an element larger than the pane still leaves the card inside it, and a removed one needs no marker", () => {
  const huge = { left: -50, top: -50, width: 900, height: 900 };
  const covered = place({ pane, board: huge, boards: [huge], element: huge, marker: { x: -48, y: -48 }, card });
  assert.ok(inside({ ...covered, ...card }));
  const removed = place({ pane, board, boards: [board], card });
  assert.ok(inside({ ...removed, ...card }) && !overlaps({ ...removed, ...card }, board));
  assert.equal(removed.line, undefined);
});

test("the element's buttons go above it, and below when there is no room", () => {
  const size = { width: 120, height: 32 };
  assert.equal(beside(pane, element, size, ["above", "below"]).top, element.top - 8 - size.height);
  const high = { ...element, top: 10 };
  assert.equal(beside(pane, high, size, ["above", "below"]).top, high.top + high.height + 8);
});
