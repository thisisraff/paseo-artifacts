// Register only while the gallery is on screen. Leave editing and IME input alone.
export function shortcuts(focus: () => void, clear: () => boolean) {
  function keydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.altKey) return;
    const el = event.target;
    const editing =
      el instanceof HTMLElement &&
      (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
    if (event.key === "Escape") {
      if (editing && el.getAttribute("role") !== "searchbox") return;
      if (!clear()) return;
    } else if (event.key === "/" && !editing && !event.metaKey && !event.ctrlKey) {
      focus();
    } else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  window.addEventListener("keydown", keydown, true);
  return () => window.removeEventListener("keydown", keydown, true);
}

export function previewKeys(
  active: boolean,
  show: (id: string) => void,
  step: (delta: number) => void,
  close: () => void,
) {
  function keydown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!active) {
      const tag = e.target instanceof HTMLElement ? e.target.dataset.testid : undefined;
      if (e.key !== " " || !tag?.startsWith("gallery-preview-")) return;
      show(tag.slice("gallery-preview-".length));
    } else if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") step(e.key === "ArrowLeft" ? -1 : 1);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  window.addEventListener("keydown", keydown, true);
  return () => window.removeEventListener("keydown", keydown, true);
}
