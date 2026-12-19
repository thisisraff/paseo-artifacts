// Keep textarea undo local to this mounted editor. A disk refresh is a boundary:
// native undo must never replay an edit against a different file revision.
type Snapshot = { text: string; start: number; end: number };
export function typingHistory() {
  const undo: Snapshot[] = [],
    redo: Snapshot[] = [];
  let head: string | undefined,
    kind = "",
    cursor = 0,
    when = 0;
  function sync(text: string) {
    if (head !== text) {
      undo.length = redo.length = 0;
      kind = "";
      head = text;
    }
  }
  return {
    sync,
    record(text: string, next: string, start: number, end: number, input: string, now: number) {
      sync(text);
      const inserting = input === "insertText" && next.length === text.length + 1;
      const deleting = input === "deleteContentBackward" && next.length === text.length - 1;
      if (
        !kind ||
        kind !== input ||
        now - when > 850 ||
        start !== end ||
        start !== cursor ||
        (inserting && /\s/.test(text[start - 1] ?? "") && !/\s/.test(next[start]))
      )
        undo.push({ text, start, end });
      // Bound memory even at the document size limit.
      while (undo.length > Math.max(3, Math.min(100, Math.floor(8000000 / (text.length || 1)))))
        undo.shift();
      redo.length = 0;
      head = next;
      when = now;
      cursor = start + next.length - text.length;
      kind = start === end && (inserting || deleting) ? input : "";
    },
    step(text: string, start: number, end: number, forward: boolean) {
      sync(text);
      const entry = (forward ? redo : undo).pop();
      if (entry) {
        (forward ? undo : redo).push({ text, start, end });
        head = entry.text;
        kind = "";
      }
      return entry;
    },
  };
}
