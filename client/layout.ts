// Adapted from paseo-design-canvas 0.5.0, Copyright (c) 2026 961853266hyt. See LICENSE.canvas.

import type { Rect } from "../shared/design";

export const ROW_GAP = 210;
export const COLUMN_GAP = 96;
/** Room above each artboard for its title. */
export const LABEL_HEIGHT = 32;
export const MIN_ZOOM = 0.001;
export const MAX_ZOOM = 4;
export interface BoardSize {
  id: string;
  width: number;
  /** The fixed height, or the page's measured height. */
  height: number;
  group?: string;
  /** Where the user dragged it; such boards keep their spot and reserve their original slot. */
  x?: number;
  y?: number;
}

export interface Placed extends Rect {
  id: string;
}

/**
 * Lays artboards out in rows: a group's variants side by side, ungrouped artboards together in
 * one row. Rows keep the order in which their first artboard appears in the manifest.
 */
export function layoutBoards(boards: readonly BoardSize[]): Placed[] {
  const rows = new Map<string, BoardSize[]>();

  for (const board of boards) {
    const key = board.group === undefined ? "\u0000ungrouped" : `group:${board.group}`;
    const row = rows.get(key);
    if (row) row.push(board);
    else rows.set(key, [board]);
  }
  const placed: Placed[] = [];
  let y = LABEL_HEIGHT;
  for (const row of rows.values()) {
    let x = 0;
    let tallest = 0;
    for (const board of row) {
      placed.push({
        id: board.id,
        x: board.x ?? x,
        y: board.y ?? y,
        width: board.width,
        height: board.height,
      });
      x += board.width + COLUMN_GAP;
      tallest = Math.max(tallest, board.height);
    }
    y += tallest + ROW_GAP + LABEL_HEIGHT;
  }
  return placed;
}

export function bounds(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  const left = Math.min(...rects.map((r) => r.x));
  const top = Math.min(...rects.map((r) => r.y - LABEL_HEIGHT));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export interface View {
  x: number;
  y: number;
  zoom: number;
}

// A single page reflows at native scale, independent of its stored canvas
// coordinates. Keep the declared size intact for Preview and multi-board layouts.
// `needs` is the width its content takes: a fixed-width page can't reflow, so it is scaled instead of cut.
export function singleBoardView(board: Placed, width: number, height: number, fit: boolean, needs = 0) {
  const inset = 16;
  // Explicit Fit must also reveal fixed-width content outside a narrow pane.
  if (fit) return { rect: board, view: fitView(board, width, height, inset) };
  const room = Math.max(1, width - 2 * inset);
  const rect = { ...board, width: Math.min(board.width, Math.max(room, needs)) };
  const zoom = Math.min(1, room / rect.width);
  const top = zoom < 1 ? Math.max(inset, (height - rect.height * zoom) / 2) : inset;
  return {
    rect,
    view: { x: (width - rect.width * zoom) / 2 - rect.x * zoom, y: top - rect.y * zoom, zoom },
  };
}

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** Zooms to `zoom` keeping the world point under the viewport point (px, py) in place. */
export function zoomAt(view: View, zoom: number, px: number, py: number): View {
  const next = clampZoom(zoom);
  const worldX = (px - view.x) / view.zoom;
  const worldY = (py - view.y) / view.zoom;
  return { zoom: next, x: px - worldX * next, y: py - worldY * next };
}

/** Fits `content` in a viewport of the given size, never above 100%. */
export function fitView(content: Rect | null, width: number, height: number, padding = 48): View {
  if (!content || width <= 0 || height <= 0) return { x: padding, y: padding, zoom: 1 };
  const zoom = clampZoom(
    Math.min(
      1,
      (width - padding * 2) / Math.max(content.width, 1),
      (height - padding * 2) / Math.max(content.height, 1),
    ),
  );
  return {
    zoom,
    x: (width - content.width * zoom) / 2 - content.x * zoom,
    y: Math.max(padding, (height - content.height * zoom) / 2) - content.y * zoom,
  };
}

/** Zoom steps for the + and − buttons, as in most design tools. */
export const ZOOM_STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];

export function stepZoom(zoom: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_STEPS.find((step) => step > zoom + 0.001) ?? MAX_ZOOM;
  return [...ZOOM_STEPS].reverse().find((step) => step < zoom - 0.001) ?? MIN_ZOOM;
}

export function dragPosition(
  start: { x: number; y: number },
  dx: number,
  dy: number,
  zoom: number,
) {
  return { x: Math.round(start.x + dx / zoom), y: Math.round(start.y + dy / zoom) };
}

type Label = { id: string; title?: string; group?: string };

export function variantName(board: Label, boards: readonly Label[]) {
  const name = board.title ?? board.id;
  if (!board.group) return name;
  const split = (s: string) => s.split(/[ ·:—–-]+/);
  const peers = boards
    .filter((b) => b.group === board.group && b.id !== board.id)
    .map((b) => split(b.title ?? b.id));
  if (!peers.length) peers.push(split(board.group));
  const words = split(name);
  let i = 0;
  while (i < words.length && peers.every((tokens) => tokens[i] === words[i])) i++;
  return words.slice(i).join(" ") || name;
}

type HitBox = { left: number; top: number; width: number; height: number; depth: number };
export function hitTest<T extends HitBox>(
  elements: readonly T[],
  origin: { left: number; top: number },
  zoom: number,
  clientX: number,
  clientY: number,
) {
  const x = (clientX - origin.left) / zoom,
    y = (clientY - origin.top) / zoom;
  let hit: T | undefined;
  for (const el of elements) {
    if (
      x >= el.left &&
      x < el.left + el.width &&
      y >= el.top &&
      y < el.top + el.height &&
      (!hit || el.depth >= hit.depth)
    )
      hit = el;
  }
  return hit;
}
type ElementBox = { left: number; top: number; width: number; height: number };
export function anchorAt(
  el: ElementBox,
  origin: { left: number; top: number },
  zoom: number,
  x: number,
  y: number,
) {
  const fraction = (v: number) => Math.max(0, Math.min(1, v));
  return {
    u: fraction(((x - origin.left) / zoom - el.left) / el.width),
    v: fraction(((y - origin.top) / zoom - el.top) / el.height),
  };
}
export function pinPoint(
  view: View,
  board: { x: number; y: number },
  el: ElementBox,
  pin: { u: number; v: number },
) {
  return {
    x: view.x + (board.x + el.left + pin.u * el.width) * view.zoom,
    y: view.y + (board.y + el.top + pin.v * el.height) * view.zoom,
  };
}

export function markerTip(view: View, board: { x: number; y: number }, el: ElementBox) {
  const corner = pinPoint(view, board, el, { u: 0, v: 0 });
  // Inset the tip in screen pixels, leaving even a short time label readable.
  return {
    x: corner.x + Math.min(2, (el.width * view.zoom) / 2),
    y: corner.y + Math.min(2, (el.height * view.zoom) / 2),
  };
}

// Pin receipts and resolutions change the manifest revision but not the board.
type Source = { id: string; sourceRevision?: string };
export function boardNotice(
  before: readonly Source[],
  after: readonly Source[],
  source: "agent" | "studio" | "disk",
  previous?: "Updated by agent" | "Updated from disk",
) {
  if (source === "disk") return "Updated from disk";
  if (
    source === "agent" &&
    after.some(
      (page) =>
        page.sourceRevision &&
        !before.some((old) => old.id === page.id && old.sourceRevision === page.sourceRevision),
    )
  )
    return "Updated by agent";
  if (source === "agent") return previous;
}
