import type { ElementInfo } from "../shared/runtime-protocol";
import type { Page } from "./canvas-types";
import { elementLabel } from "./element-label";
import { hitTest } from "./layout";

export type SlidePart = ElementInfo & { label: string };
type Slide = Pick<Page, "id" | "width" | "height" | "sourceIds">;

// Geometry arrives in document order, so an element's descendants follow it.
function partLabel(elements: ElementInfo[], at: number) {
  const label = elementLabel(elements[at]);
  if (label !== "Element") return label;
  for (const inner of elements.slice(at + 1)) {
    if (inner.depth <= elements[at].depth) break;
    const text = inner.text || inner.descriptor?.text;
    if (text?.trim()) return "Section · " + elementLabel({ tag: "", text });
  }
  return "Section";
}

// A part that fills the slide is the slide itself. Ask covers it as the whole slide.
export function slideParts(elements: ElementInfo[], { width, height, sourceIds }: Slide) {
  const parts = elements.flatMap((el, at): SlidePart[] => {
    const right = el.left + el.width;
    const bottom = el.top + el.height;
    const fills = el.left <= 1 && el.top <= 1 && right >= width - 1 && bottom >= height - 1;
    const outside = right <= 0 || bottom <= 0 || el.left >= width || el.top >= height;
    if (el.descriptor || !sourceIds?.includes(el.element) || fills || outside) return [];
    return [{ ...el, label: partLabel(elements, at) }];
  });
  return parts.map((part) => {
    const same = parts.filter((p) => p.label === part.label);
    return same.length > 1 ? { ...part, label: part.label + " " + (same.indexOf(part) + 1) } : part;
  });
}

// Background art can sit deeper in the page than the text over it, so size decides.
export function partAt(
  parts: SlidePart[],
  stage: { left: number; top: number; width: number },
  width: number,
  x: number,
  y: number,
) {
  const sized = parts.map((part) => ({ ...part, depth: -part.width * part.height }));
  return hitTest(sized, stage, stage.width / width, x, y);
}

export function keepsPart(picked: { board: string; element: string }, page: Slide) {
  return picked.board === page.id && !!page.sourceIds?.includes(picked.element);
}

export function askTarget(board: string, element?: string) {
  return element
    ? { kind: "element" as const, board, element }
    : { kind: "slide" as const, board };
}

// undefined is the whole slide, which comes before its parts.
export function stepPart(parts: SlidePart[], element: string | undefined, key: string) {
  const at = parts.findIndex((p) => p.element === element);
  const step = key === "ArrowDown" || key === "ArrowRight" ? 1 : -1;
  const next = key === "Home" ? -1 : key === "End" ? parts.length : at + step;
  return parts[Math.min(next, parts.length - 1)]?.element;
}
