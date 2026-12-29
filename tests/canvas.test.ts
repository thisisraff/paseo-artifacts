import { test } from "node:test";
import assert from "node:assert/strict";
import { variantName, bounds, fitView, layoutBoards, zoomAt, dragPosition } from "../client/layout";
import { destination } from "../shared/runtime-protocol";

test("variant rows line up, moving a board never shifts its neighbor, and drags honor zoom", () => {
  const boards = ["trips", "day", "map", "place"].map((id, i) => ({
    id,
    width: 960,
    height: 680,
    group: i === 1 || i === 2 ? "Day" : undefined,
  }));
  const rects = layoutBoards(boards);
  const [day, map] = rects.filter((b) => ["day", "map"].includes(b.id));
  assert.equal(day.y, map.y);
  assert.ok(map.x >= day.x + day.width);
  const moved = layoutBoards(boards.map((b) => (b.id === "day" ? { ...b, x: -200, y: 70 } : b)));
  assert.deepEqual(
    moved.find((b) => b.id === "map"),
    map,
  );
  assert.deepEqual(dragPosition(day, 30, -15, 0.5), { x: day.x + 60, y: day.y - 30 });
  const view = fitView(bounds(rects), 900, 600);
  const zoom = zoomAt(view, 1, 220, 150);
  assert.ok(Math.abs((220 - view.x) / view.zoom - (220 - zoom.x)) < 0.0001);
});

test("preview follows only declared links from the active screen", () => {
  const day = { id: "day", links: [{ element: "next", to: "map" }], html: "ok", error: null };
  const map = { ...day, id: "map", links: [] };
  const event = { type: "navigate", board: "day", element: "next" };
  assert.equal(destination(event, day, [day, map]), "map");
  assert.equal(destination({ ...event, board: "map" }, day, [day, map]), undefined);
  assert.equal(destination({ ...event, element: "../map" }, day, [day, map]), undefined);
  assert.equal(destination(event, day, [day]), null);
  assert.equal(destination(event, day, [day, { ...map, error: "bad" }]), null);
});

test("variant labels lead with the words that distinguish the screens", () => {
  const boards = ["Timeline", "Map"].map((id) => ({
    id,
    title: "Lisbon day itinerary · " + id,
    group: "Lisbon itinerary",
  }));
  assert.deepEqual(
    boards.map((b) => variantName(b, boards)),
    ["Timeline", "Map"],
  );
});

test("pointer hits the innermost visible named element at any zoom or board offset", async () => {
  const { hitTest } = await import("../client/layout");
  const parent = { left: 0, top: 0, width: 720, height: 880, depth: 0 };
  const heading = { left: 38, top: 220, width: 130, height: 40, depth: 1 };
  for (const zoom of [0.1, 0.25, 1, 2.5, 4]) {
    const hit = (x: number, y: number) =>
      hitTest([parent, heading], { left: -145, top: 98 }, zoom, -145 + x * zoom, 98 + y * zoom);
    assert.equal(hit(40, 225), heading);
    assert.equal(hit(180, 225), parent);
    assert.equal(hit(-1, 200), undefined);
  }
});

test("pin fractions track the clicked point at each zoom even after the element moves", async () => {
  const { pinPoint, anchorAt } = await import("../client/layout");
  const el = { left: 42, top: 10, width: 160, height: 50 };
  for (const zoom of [0.1, 0.5, 1, 1.75, 4]) {
    const view = { x: -13, y: 23, zoom };
    const point = anchorAt(el, { left: -13, top: 23 }, zoom, -13 + zoom * 82, 23 + zoom * 35);
    assert.deepEqual(point, { u: 0.25, v: 0.5 });
    const placed = pinPoint(view, { x: 20, y: 20 }, { ...el, left: 120 }, point);
    assert.deepEqual(placed, { x: -13 + 180 * zoom, y: 23 + 55 * zoom });
  }
});

test("marker tips sit just inside the top-left of wide and narrow targets at every zoom", async () => {
  const { markerTip } = await import("../client/layout");
  for (const zoom of [0.1, 1, 4]) {
    for (const width of [400, 40, 6]) {
      const tip = markerTip(
        { x: 3, y: 7, zoom },
        { x: 10, y: 20 },
        { left: 5, top: 9, width, height: 23 },
      );
      const dx = tip.x - (3 + 15 * zoom);
      const dy = tip.y - (7 + 29 * zoom);
      assert.ok(dx > 0 && dx <= 2 && dx < width * zoom);
      assert.ok(dy > 0 && dy <= 3 && dy < 23 * zoom);
    }
  }
});

test("one board opens at 100% within the pane, centered even after a previous layout move", async () => {
  const { singleBoardView } = await import("../client/layout");
  const board = { id: "trip", x: -120, y: 410, width: 1600, height: 960 };
  for (const width of [358, 575, 1900]) {
    const { rect, view } = singleBoardView(board, width, 600, false);
    assert.equal(view.zoom, 1);
    assert.equal(rect.width, Math.min(width - 32, board.width));
    assert.equal(view.x + rect.x, (width - rect.width) / 2);
    assert.equal(view.y + rect.y, 16);
    assert.equal(rect.height, board.height);
  }
  assert.equal(board.width, 1600);
});

test("a fixed-width page wider than the pane is shown whole, and a page that adapts stays at 100%", async () => {
  const { singleBoardView } = await import("../client/layout");
  const board = { id: "sheep", width: 1200, height: 800, x: 0, y: 32 };
  const { rect, view } = singleBoardView(board, 500, 644, false, 1200);
  assert.equal(rect.width, 1200);
  assert.equal(view.zoom, 468 / 1200);
  assert.equal(view.x, 16);
  assert.equal(view.y + rect.y * view.zoom, (644 - 312) / 2);
  // A page that only needs a little more than the pane gets just that.
  assert.equal(singleBoardView(board, 500, 644, false, 520).rect.width, 520);
  // A tall one starts at its top instead of shrinking to the pane's height.
  const tall = singleBoardView({ ...board, height: 6000 }, 500, 644, false, 1200);
  assert.equal(tall.view.zoom, 468 / 1200);
  assert.equal(tall.view.y + tall.rect.y * tall.view.zoom, 16);
  // Content past the declared size is outside the design.
  assert.equal(singleBoardView(board, 500, 644, false, 4000).rect.width, 1200);
  assert.equal(singleBoardView(board, 500, 644, false, 468).view.zoom, 1);
  assert.equal(singleBoardView(board, 1400, 900, false, 1200).view.zoom, 1);
});

test("explicit Fit provides the entire declared viewport for a fixed-width single page", async () => {
  const { singleBoardView } = await import("../client/layout");
  const board = { id: "fixed", width: 1600, height: 960, x: 320, y: 200 };
  const { rect, view } = singleBoardView(board, 390, 610, true);
  assert.deepEqual(rect, board);
  assert.equal(rect.width * view.zoom, 358);
  assert.equal(view.x + view.zoom * board.x, 16);
});

test("selection and pins describe the content even when a heading contains nested markup", async () => {
  const { elementLabel } = await import("../client/element-label");
  assert.equal(elementLabel({ tag: "h1", text: null }), "Heading");
  assert.equal(elementLabel({ tag: "button", text: "  Book\n now " }), "Book now");
  assert.equal(elementLabel({ tag: "svg", text: null }), "Graphic");
  assert.equal(elementLabel(undefined, { tag: "button", text: "Next" }), "Next");
  assert.equal(elementLabel(undefined), "Element");
});
