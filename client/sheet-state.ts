import { widthLimits } from "../shared/spreadsheet";

// A formula-bar draft: the typed input for one cell and the revision it was typed on.
export type CellDraft = { sheet: string; cell: string; base: string; text: string; failure?: string };
type Result = { status: "saved"; revision: string } | { status: "conflict" | "failed"; message: string };

// Settle a save without losing what was typed meanwhile, and keep the input on failure.
export function settleCell(current: CellDraft | undefined, submitted: CellDraft, result: Result) {
  if (!current || current.sheet !== submitted.sheet || current.cell !== submitted.cell)
    return current;
  if (result.status !== "saved") return { ...current, failure: result.message };
  if (current.text === submitted.text) return undefined;
  const { failure: _, ...rest } = current;
  return { ...rest, base: result.revision };
}

// "Agent editing…" belongs to a turn that worked on this sheet. A chat busy with something
// else gets the busy reason the other formats show.
export function sheetStatus(s: {
  saving: boolean;
  draft: CellDraft | undefined;
  running: boolean;
  editing: boolean;
  note: string;
}) {
  if (s.saving) return "Saving…";
  if (s.draft) return s.draft.failure ? "Not saved" : "Editing";
  if (s.running) return s.editing ? "Agent editing…" : "Wait for this chat to finish.";
  return s.note || "Saved";
}

// ⌘Z/Ctrl+Z undoes; adding Shift, or Ctrl+Y, redoes.
export function historyKey(e: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }) {
  if (!e.metaKey && !e.ctrlKey) return undefined;
  const key = e.key.toLowerCase();
  if (key === "z") return e.shiftKey ? "redo" : "undo";
  if (key === "y" && e.ctrlKey) return "redo";
  return undefined;
}

// The grid draws 8 px per character, like its default of 12 characters in 96 px.
export const columnPixels = (chars = 12) =>
  Math.max(widthLimits.min * 8, Math.round(chars * 8));
// A dragged edge in whole characters, or undefined while it is still where it started.
export function dragWidth(from: number, moved: number) {
  const chars = (px: number) =>
    Math.min(widthLimits.max, Math.max(widthLimits.min, Math.round(px / 8)));
  const next = chars(from + moved);
  return next === chars(from) ? undefined : next;
}
export function typedWidth(text: string) {
  const width = Number(text);
  return text.trim() && Number.isInteger(width) && width >= widthLimits.min && width <= widthLimits.max
    ? width
    : undefined;
}
// Input typed while a width was saving continues from that save, unless something else changed too.
export function rebaseCell(
  draft: CellDraft | undefined,
  saved: { previous: string; revision: string },
) {
  return draft?.base === saved.previous ? { ...draft, base: saved.revision } : draft;
}
