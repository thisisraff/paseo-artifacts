import { typingHistory } from "./typing";
import { useState, useLayoutEffect, useRef } from "react";
import type { SourceProps } from "./document";

export function Source({ view, remember, theme, text, edit, save, busy }: SourceProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [history] = useState(typingHistory);
  const prior = useRef({ start: 0, end: 0 });
  const restore = useRef<{ start: number; end: number } | null>(null);
  useLayoutEffect(() => {
    history.sync(text);
    if (restore.current) {
      ref.current?.setSelectionRange(restore.current.start, restore.current.end);
      restore.current = null;
    }
  }, [text, history]);
  useLayoutEffect(() => {
    const el = ref.current!;
    const before = () => {
      prior.current = { start: el.selectionStart, end: el.selectionEnd };
    };
    el.addEventListener("beforeinput", before);
    return () => el.removeEventListener("beforeinput", before);
  }, []);
  const shown = view.mode === "source";
  // oxlint-disable react-hooks/exhaustive-deps -- Restore only when Source opens. Replaying every selection and scroll update would fight native input.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !shown) return;
    const { start, end } = view.selection ?? { start: 0, end: 0 };
    el.setSelectionRange(start, end);
    el.scrollTop = view.source;
  }, [shown]);
  // oxlint-enable react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !shown) return;
    const selection = () => {
      const { selectionStart: start, selectionEnd: end } = el;
      if (view.selection?.start !== start || view.selection.end !== end)
        remember({ selection: { start, end } });
    };
    el.addEventListener("select", selection);
    el.addEventListener("blur", selection);
    el.addEventListener("selectionchange", selection);
    return () => {
      el.removeEventListener("select", selection);
      el.removeEventListener("blur", selection);
      el.removeEventListener("selectionchange", selection);
    };
  }, [shown, view.selection, remember]);
  useLayoutEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      const el = ref.current;
      if (!el || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "s")
        return;
      // Ignore other (mounted but hidden) tabs and other focused editors.
      if (!el.parentElement?.getClientRects().length) return;
      if (
        e.target instanceof Element &&
        e.target !== el &&
        e.target.closest("input, textarea, [contenteditable=true]")
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) save();
    };
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, [save]);
  return (
    <textarea
      ref={ref}
      aria-label="Markdown source"
      value={text}
      readOnly={busy}
      spellCheck={false}
      onKeyDownCapture={(e) => {
        const key = e.key.toLowerCase();
        if (busy || !(e.ctrlKey || e.metaKey) || e.altKey || !(key === "z" || key === "y")) return;
        e.preventDefault();
        e.stopPropagation();
        const el = e.currentTarget;
        const entry = history.step(
          text,
          el.selectionStart,
          el.selectionEnd,
          e.shiftKey || key === "y",
        );
        if (entry) {
          restore.current = entry;
          edit(entry.text);
        }
      }}
      onChange={(e) => {
        const next = e.currentTarget.value;
        const { start, end } = prior.current;
        history.record(text, next, start, end, (e.nativeEvent as InputEvent).inputType, Date.now());
        edit(next);
      }}
      onScroll={(e) => {
        if (shown && e.currentTarget.scrollTop !== view.source)
          remember({ source: Math.max(0, e.currentTarget.scrollTop) });
      }}
      style={{
        display: shown ? "block" : "none",
        width: "100%",
        minHeight: 0,
        flex: "1 1 0",
        boxSizing: "border-box",
        resize: "none",
        background: theme.colors.surface0,
        color: theme.colors.foreground,
        border: "none",
        outlineOffset: -2,
        padding: "20px clamp(16px, 4%, 32px) 48px",
        font: "14px/1.65 ui-monospace, Menlo, monospace",
        tabSize: 2,
      }}
    />
  );
}
