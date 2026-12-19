export type Rect = { left: number; top: number; width: number; height: number };
type Size = { width: number; height: number };
type Point = { x: number; y: number };
export type Side = "above" | "below" | "left" | "right";
// A height means the card has to be shorter than its content, and scroll.
export type Spot = { left: number; top: number; height?: number; line?: Rect };

const EDGE = 8;
const GAP = 8;
// Below this a card shows too little to read.
const SHORT = 96;
const COVERING = 160;
const SIDES: Side[] = ["below", "above", "right", "left"];
// The corner control takes the bottom of the pane.
export const CORNER = 52;
export const MARKER = 24;

export const overlaps = (a: Rect, b: Rect) =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
// A marker hangs left of its tip, which touches the element's top left corner.
const markerBox = ({ x, y }: Point): Rect => ({ left: x - 5 - MARKER, top: y, width: MARKER, height: MARKER });

function keepIn(pane: Size, size: Size, at: Point) {
  return {
    left: clamp(at.x, EDGE, Math.max(EDGE, pane.width - EDGE - size.width)),
    top: clamp(at.y, EDGE, Math.max(EDGE, pane.height - CORNER - size.height)),
  };
}
function fits(pane: Size, rect: Rect) {
  return (
    rect.left >= EDGE &&
    rect.top >= EDGE &&
    rect.left + rect.width <= pane.width - EDGE &&
    rect.top + rect.height <= pane.height - CORNER
  );
}
// Next to `around`, lined up with `from` as far as the pane allows.
function next(pane: Size, around: Rect, size: Size, side: Side, from: Point): Rect {
  const at = keepIn(pane, size, from);
  return {
    ...size,
    left:
      side === "left"
        ? around.left - GAP - size.width
        : side === "right"
          ? around.left + around.width + GAP
          : at.left,
    top:
      side === "above"
        ? around.top - GAP - size.height
        : side === "below"
          ? around.top + around.height + GAP
          : at.top,
  };
}

// The tallest version of the card that has somewhere to go.
function tallest(card: Size, find: (size: Size) => Spot | undefined): Spot | undefined {
  const full = find(card);
  if (full) return full;
  for (let height = card.height - 1; height >= SHORT; height--) {
    const spot = find({ ...card, height });
    if (spot) return { ...spot, height };
  }
}

// Against one element: the first side with room, flipped and clamped at the pane's edges.
export function beside(
  pane: Size,
  element: Rect,
  card: Size,
  sides: Side[] = SIDES,
  marker?: Point,
): Spot {
  return tallest(card, (size) => clear(pane, element, size, sides, marker)) ?? cover(pane, element, card, marker);
}
function around(element: Rect, marker?: Point) {
  const pin = marker && markerBox(marker);
  const avoid = pin ? [element, pin] : [element];
  return { pin, avoid, from: { x: pin?.left ?? element.left, y: element.top } };
}
function clear(pane: Size, element: Rect, size: Size, sides: Side[], marker?: Point): Spot | undefined {
  const { pin, avoid, from } = around(element, marker);
  const bottom = Math.max(...avoid.map((r) => r.top + r.height));
  const block = { ...element, height: bottom - element.top };
  for (const side of sides) {
    const start = side === "left" && pin ? { ...block, left: pin.left } : block;
    const rect = next(pane, start, size, side, from);
    if (fits(pane, rect)) return { left: rect.left, top: rect.top };
  }
}
// The element takes up the pane. Stay short and hide as little of it as possible.
function cover(pane: Size, element: Rect, card: Size, marker?: Point): Spot {
  const { avoid, from } = around(element, marker);
  const size = { ...card, height: Math.min(card.height, COVERING) };
  const hidden = (at: { left: number; top: number }) =>
    avoid.reduce((sum, r) => {
      const width = Math.min(at.left + size.width, r.left + r.width) - Math.max(at.left, r.left);
      const height = Math.min(at.top + size.height, r.top + r.height) - Math.max(at.top, r.top);
      return sum + Math.max(0, width) * Math.max(0, height);
    }, 0);
  const at = [
    [from.x, Infinity],
    [from.x, 0],
    [Infinity, Infinity],
    [Infinity, 0],
  ]
    .map(([x, y]) => keepIn(pane, size, { x, y }))
    .reduce((best, at) => (hidden(at) < hidden(best) ? at : best));
  return size.height < card.height ? { ...at, height: size.height } : at;
}

// Empty canvas around the board first, with a line to the marker, then on the board.
export function place({
  pane,
  board,
  boards,
  element,
  marker,
  card,
}: {
  pane: Size;
  board: Rect;
  boards: Rect[];
  element?: Rect;
  marker?: Point;
  card: Size;
}): Spot {
  const pin = marker && markerBox(marker);
  const from = pin ? { x: pin.left - GAP, y: pin.top - GAP } : { x: board.left, y: board.top };
  const outside = (card: Size) => {
    const spots = (["above", "below", "left", "right"] as const).flatMap((side) => {
      const rect = next(pane, board, card, side, from);
      if (!fits(pane, rect) || [...boards, ...(pin ? [pin] : [])].some((b) => overlaps(rect, b)))
        return [];
      const { left, top } = rect;
      if (!pin) return [{ left, top }];
      const line = join(rect, pin, side);
      return line ? [{ left, top, line }] : [];
    });
    const reach = ({ line }: Spot) => (line ? Math.max(line.width, line.height) : 0);
    return spots.length ? spots.reduce<Spot>((a, b) => (reach(b) < reach(a) ? b : a), spots[0]) : undefined;
  };
  if (!element) return outside(card) ?? keepIn(pane, card, from);
  return (
    tallest(card, (size) => outside(size) ?? clear(pane, element, size, SIDES, marker)) ??
    cover(pane, element, card, marker)
  );
}

// A straight line clear of the element, which starts at the marker's right tip.
function join(card: Rect, pin: Rect, side: Side): Rect | undefined {
  const x = pin.left + pin.width / 2 - 1;
  if (side === "above" || side === "below") {
    if (x < card.left || x > card.left + card.width - 2) return;
    const top = side === "above" ? card.top + card.height : pin.top + pin.height;
    return { left: x, top, width: 2, height: (side === "above" ? pin.top : card.top) - top };
  }
  // On the right it follows the element's top edge instead of crossing its text.
  const y = side === "left" ? pin.top + pin.height / 2 : pin.top - 3;
  if (y < card.top || y > card.top + card.height - 2) return;
  const left = side === "left" ? card.left + card.width : pin.left + pin.width;
  return { left, top: y, width: (side === "left" ? pin.left : card.left) - left, height: 2 };
}
