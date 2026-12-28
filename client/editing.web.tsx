import { Icon } from "@getpaseo/plugin/client/ui";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { Edit } from "../shared/edit";
import { resolveTarget, type ElementInfo } from "../shared/runtime-protocol";
import type { CanvasProps } from "./canvas-types";
import type { Editing } from "./workspace";
import { useFeedback, type Pane } from "./feedback.web";
import { elementLabel } from "./element-label";
import { anchorAt, boardNotice, hitTest, type Placed, type View } from "./layout";
import { close, firstOpen, type Open } from "./pins";
import { beside, place } from "./placement";
import { Anchored, IconButton, isPopup, popup, srOnly, styles } from "./popover.web";

type Pending = NonNullable<Editing["pending"]>;
type Selection = NonNullable<Editing["target"]>;
type Drag = {
  pointer: number;
  startX: number;
  startY: number;
  info: ElementInfo;
  target: Selection;
  base: string;
};
type Geometry = Record<string, ElementInfo[]>;
const summary = (action: Edit) => {
  switch (action.kind) {
    case "move":
      return action.element + " → " + action.x + ", " + action.y + " px";
    case "text":
      return action.element + " → " + action.text;
    case "controls":
      return action.values.accent + " · " + action.values.spacing + " px";
    default:
      return action.kind;
  }
};
export function useEditing(
  props: CanvasProps,
  view: View,
  placed: Placed[],
  preview: boolean,
  pane: Pane,
  root: () => Element | null | undefined,
  reveal: (board: string, tip?: { x: number; y: number }, element?: string, pin?: number) => void,
  selected?: string,
  live = false,
) {
  const { initial, boards, revision, theme, controls } = props;
  const [state, setState] = useState<Editing>(() => {
    const initialState = initial?.editing ?? {};
    const p = initialState.pending;
    return p?.phase === "saving"
      ? {
          ...initialState,
          pending: {
            ...p,
            phase: "failed",
            message: "Save interrupted. Check the file before retrying.",
          },
        }
      : initialState;
  });
  const { pending, target } = state;
  const [geometry, setGeometry] = useState<Geometry>({});
  const [offset, setOffset] = useState<{ x: number; y: number }>();
  const drag = useRef<Drag | null>(null);
  const [stopped, setStopped] = useState<string>();
  const [justSaved, setJustSaved] = useState(false);
  const [opened, setOpened] = useState(() => firstOpen(props.openedPin, state.comment));
  const [changed, setChanged] = useState<ReturnType<typeof boardNotice>>();
  const priorBoards = useRef(boards);
  const previous = useRef(revision);
  const busy = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const page = boards.find((b) => b.id === target?.board);
  const board = placed.find((b) => b.id === target?.board);
  const info = target && resolveTarget(geometry[target.board] ?? [], target);
  const c = theme.colors;
  useEffect(() => {
    const before = priorBoards.current;
    priorBoards.current = boards;
    if (previous.current !== revision) {
      previous.current = revision;
      if (!busy.current)
        setChanged((last) => boardNotice(before, boards, props.changeSource, last));
    }
  }, [revision, boards, props.changeSource]);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!justSaved) return;
    const id = setTimeout(() => setJustSaved(false), 2000);
    return () => clearTimeout(id);
  }, [justSaved]);
  // An edit that needs an answer takes the place of whatever was open.
  const asking =
    pending &&
    pending.phase !== "saving" &&
    !(pending.phase === "draft" && pending.action.kind === "controls")
      ? pending
      : undefined;
  const open: Open | undefined = preview
    ? undefined
    : asking
      ? asking.action.kind === "controls"
        ? { kind: "style" }
        : undefined
      : opened;
  function show(next?: Open) {
    setOpened(next);
    setState((old) => ({ ...old, comment: close(next, old.comment, props.pins).comment }));
  }
  const away = useRef(show);
  away.current = show;
  const isOpen = !!opened;
  useEffect(() => {
    if (!isOpen) return;
    const press = (e: Event) => {
      if (!(e.target instanceof Element && isPopup(e.target))) away.current();
    };
    // A running board is a frame, so a press in it only shows as lost focus.
    const blur = () => {
      const el = document.activeElement;
      if (el?.tagName === "IFRAME" && root()?.contains(el)) away.current();
    };
    document.addEventListener("pointerdown", press, true);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      window.removeEventListener("blur", blur);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- The root stays for the life of the canvas.
  }, [isOpen]);
  function focusOn(name: string) {
    const el =
      root()?.querySelector<HTMLElement>(name) ??
      root()?.querySelector<HTMLElement>("[aria-label='Design canvas']");
    el?.focus({ preventScroll: true });
  }
  function dismiss() {
    const name =
      open?.kind === "pin"
        ? open.pin
        : open?.kind === "write"
          ? (state.comment?.pin ?? (state.comment?.text.trim() ? "new" : "none"))
          : undefined;
    // An unsaved pin's marker only stays with its text.
    focusOn(name === undefined ? `[data-art-opener="${open?.kind}"]` : `[data-art-pin="${name}"]`);
    show();
  }
  // Restore an unfinished control change if the file was switched before
  // the picker closed. Each new value supersedes the preceding timer.
  // oxlint-disable react-hooks/exhaustive-deps -- Save the captured controls and base for this keyed file. New callback identities must not postpone the timer.
  useEffect(() => {
    if (pending?.phase !== "draft" || pending.action.kind !== "controls") return;
    const id = setTimeout(() => void save(pending.action, pending.revision), 480);
    return () => clearTimeout(id);
  }, [pending]);
  // oxlint-enable react-hooks/exhaustive-deps
  const clear = () => {
    clearTimeout(timer.current);
    setState((old) => ({ ...old, pending: undefined }));
  };
  const locked = !!stopped && stopped === revision;
  function draft(action: Edit) {
    clearTimeout(timer.current);
    if (busy.current) return;
    setState((old) => ({
      ...old,
      pending: {
        revision: old.pending?.revision ?? revision,
        action,
        phase: "draft",
        message: "Unsaved",
      },
    }));
  }
  async function save(action: Edit, base = revision) {
    clearTimeout(timer.current);
    if (busy.current) return;
    busy.current = true;
    setChanged(undefined);
    const item = { action, revision: base };
    setState((old) => ({ ...old, pending: { ...item, phase: "saving", message: "Saving…" } }));
    const result = await props.edit(action, base).catch(() => ({
      status: "failed" as const,
      message: "Save failed. Check your connection and retry.",
    }));
    busy.current = false;
    const { status, message } = result;
    if (status === "conflict" && (action.kind === "undo" || action.kind === "redo"))
      setStopped(("revision" in result && result.revision) || revision);
    if (status === "saved") {
      setStopped(undefined);
      if ("revision" in result && result.revision) previous.current = result.revision;
      setChanged(undefined);
      setJustSaved(true);
    }
    setState((old) => {
      // The inputs stay live during a controls RPC. Keep the newest pair even on failure.
      const queued = old.pending?.action;
      const latest = action.kind === "controls" && queued?.kind === "controls" ? queued : action;
      if (status !== "saved")
        return { ...old, pending: { ...item, action: latest, phase: status, message } };
      if (
        action.kind === "controls" &&
        latest.kind === "controls" &&
        (action.values.accent !== latest.values.accent ||
          action.values.spacing !== latest.values.spacing)
      ) {
        return {
          ...old,
          pending: {
            action: { ...latest, base: action.values },
            revision: base,
            phase: "draft",
            message: "Unsaved",
          },
        };
      }
      return { ...old, pending: undefined };
    });
  }
  const move = (t: Selection, x: number, y: number) => ({
    kind: "move" as const,
    ...t,
    x: Math.round(x),
    y: Math.round(y),
  });
  function nudge(dx: number, dy: number) {
    if (
      !target ||
      !info ||
      info.descriptor ||
      busy.current ||
      (pending && !(pending.phase === "draft" && pending.action.kind === "move"))
    )
      return;
    const origin = pending?.action.kind === "move" ? pending.action : info;
    const action = move(target, origin.x + dx, origin.y + dy);
    draft(action);
    timer.current = setTimeout(() => void save(action, pending?.revision ?? revision), 260);
  }
  function text() {
    if (!target || !info || info.descriptor || info.text === null || pending) return;
    draft({ kind: "text", ...target, text: info.text, base: page?.sourceRevision });
  }
  function keydown(e: KeyboardEvent) {
    if (preview) return;
    const field =
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLSelectElement ||
      e.target instanceof HTMLTextAreaElement;
    if (e.key === "Escape") {
      if (e.nativeEvent.isComposing || (!open && busy.current)) return;
      e.preventDefault();
      e.stopPropagation();
      if (pending?.phase === "draft") {
        if (pending.action.kind === "controls") apply(pending);
        else clear();
      }
      if (open && !asking) dismiss();
      else if (!pending) setState((old) => ({ ...old, target: undefined }));
      return;
    }
    if (field) return;
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && (key === "z" || key === "y")) {
      e.preventDefault();
      e.stopPropagation();
      const redo = key === "y" || e.shiftKey;
      if (!locked && !pending && (redo ? props.redo : props.undo))
        void save({ kind: redo ? "redo" : "undo" });
    }
    if (!info || open || (e.target as Element).closest("[data-art-popup]")) return;
    if (e.key === "Enter" && !pending && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      text();
    }
    const d = e.shiftKey ? 10 : 1;
    const direction: Record<string, [number, number]> = {
      ArrowLeft: [-d, 0],
      ArrowRight: [d, 0],
      ArrowUp: [0, -d],
      ArrowDown: [0, d],
    };
    if (direction[e.key]) {
      e.preventDefault();
      e.stopPropagation();
      nudge(...direction[e.key]);
    }
  }
  function start(e: PointerEvent, commenting: boolean) {
    if (preview || e.button !== 0) return false;
    const surface = (e.target as HTMLElement).closest<HTMLElement>("[data-art-board]");
    const id = surface?.dataset.artBoard;
    const hit =
      id &&
      surface &&
      hitTest(geometry[id] ?? [], surface.getBoundingClientRect(), view.zoom, e.clientX, e.clientY);
    if (!hit || !id) {
      deselect();
      return false;
    }
    if (pending) return true;
    const target = {
      board: id,
      element: hit.element,
      descriptor: hit.descriptor,
      ...anchorAt(hit, surface!.getBoundingClientRect(), view.zoom, e.clientX, e.clientY),
    };
    if (commenting) {
      feedback.startPin(target);
      return true;
    }
    setState((old) => ({ ...old, target }));
    if (hit.descriptor) return true;
    drag.current = {
      startX: e.clientX,
      startY: e.clientY,
      info: hit,
      pointer: e.pointerId,
      target,
      base: revision,
    };
    return true;
  }
  function pointer(e: PointerEvent, done = false) {
    const g = drag.current;
    if (!g || g.pointer !== e.pointerId) return false;
    const dx = e.clientX - g.startX,
      dy = e.clientY - g.startY;
    const action = move(g.target, g.info.x + dx / view.zoom, g.info.y + dy / view.zoom);
    const moved = Math.hypot(dx, dy) >= 3;
    if (done) {
      drag.current = null;
      setOffset(undefined);
      if (e.type === "pointerup" && moved) void save(action, g.base);
    } else if (moved) setOffset({ x: action.x, y: action.y });
    return true;
  }
  const pos = offset ?? (pending?.action.kind === "move" ? pending.action : info);
  const box =
    info && board && pos
      ? {
          left: view.x + (board.x + info.left + (pos.x - info.x)) * view.zoom,
          top: view.y + (board.y + info.top + (pos.y - info.y)) * view.zoom,
          width: info.width * view.zoom,
          height: info.height * view.zoom,
        }
      : undefined;
  const { control, primary, quiet, row, surface, muted } = styles(c);
  const values = pending?.action.kind === "controls" ? pending.action.values : controls;
  const writing = pending?.phase === "saving";
  const history = pending?.action.kind === "undo" || pending?.action.kind === "redo";
  const editing = pending?.action.kind === "text" && pending.phase === "draft";
  function apply(p: Pending) {
    void save(p.action, p.phase === "conflict" ? revision : p.revision);
  }
  function adjust(patch: Partial<NonNullable<typeof controls>>) {
    if (!controls) return;
    setState((old) => {
      const p = old.pending;
      if (p && p.action.kind !== "controls") return old;
      const current = p?.action.kind === "controls" ? p.action : undefined;
      const action = {
        kind: "controls" as const,
        values: { ...(current?.values ?? controls), ...patch },
        base: current?.base ?? controls,
      };
      if (p && p.phase !== "draft") return { ...old, pending: { ...p, action } };
      return {
        ...old,
        pending: { action, revision: p?.revision ?? revision, phase: "draft", message: "Unsaved" },
      };
    });
  }
  const feedback = useFeedback(props, {
    view,
    placed,
    geometry,
    state,
    update: setState,
    saved: (next) => {
      previous.current = next;
      setChanged(undefined);
    },
    selected,
    open,
    show,
    pane,
    reveal,
    // Only when the focus was in the card that is closing.
    refocus: (name = "none") => {
      const el = document.activeElement;
      if (el === document.body || el?.closest("[data-art-popup]")) focusOn(name);
    },
  });
  const outline = feedback.focus ?? box;
  const overlay = !preview && outline && (
    <div
      data-art-selection={target?.element}
      style={{
        position: "absolute",
        ...outline,
        pointerEvents: "none",
        outline: "2px solid #3984ff",
        borderRadius: 2,
        zIndex: 3,
      }}
    >
      {editing && pending?.action.kind === "text" && (
        <input
          key={target?.element}
          autoFocus
          aria-label="Edit text in place"
          value={pending.action.text}
          onFocus={(e) => e.target.select()}
          onPointerDown={(e) => e.stopPropagation()}
          onChange={(e) =>
            draft({
              kind: "text",
              ...target!,
              text: e.target.value,
              base: pending.action.kind === "text" ? pending.action.base : undefined,
            })
          }
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") apply(pending);
          }}
          style={{
            pointerEvents: "auto",
            boxSizing: "border-box",
            minWidth: 100,
            width: "100%",
            height: "100%",
            minHeight: 28,
            padding: "0 4px",
            fontSize: Math.max(14, Math.min(38, outline.height * 0.66)),
            background: c.surface0,
            color: c.foreground,
            border: "none",
            outline: "2px solid #3984ff",
          }}
        />
      )}
    </div>
  );
  const name = target && elementLabel(info, target.descriptor);
  const gone = target && geometry[target.board] && !info;
  const chip = !open && !pending && !offset && target && (box || gone) && (
    <Anchored
      key={target.board + target.element}
      at={(card) => (box ? beside(pane, box, card, ["above", "below"]) : atBoard(card))}
      colors={c}
      role="toolbar"
      label={"Selected: " + name}
      style={{ display: "flex", alignItems: "center", gap: 2, padding: 3, maxWidth: pane.width - 16 }}
    >
      {info ? (
        <>
          <button
            style={{ ...quiet, display: "flex", alignItems: "center", gap: 5, fontWeight: 600 }}
            title={"Pin " + name}
            onClick={() => feedback.startPin(target)}
          >
            <Icon name="MapPin" size={14} color={c.accent} />
            Pin
          </button>
          <span style={{ width: 1, height: 16, background: c.border }} />
          {info.reason ? (
            <span style={{ ...muted, padding: "0 8px" }}>{info.reason}</span>
          ) : (
            <button style={quiet} title={"Edit “" + name + "”"} onClick={text}>
              Edit text
            </button>
          )}
        </>
      ) : (
        <span style={{ ...muted, padding: "3px 8px" }}>Element unavailable. Select another element.</span>
      )}
    </Anchored>
  );
  function atBoard(card: { width: number; height: number }) {
    const rect = {
      left: view.x + (board?.x ?? 0) * view.zoom,
      top: view.y + (board?.y ?? 0) * view.zoom,
      width: (board?.width ?? 0) * view.zoom,
      height: (board?.height ?? 0) * view.zoom,
    };
    return place({ pane, board: rect, boards: [rect], card });
  }
  const notice = asking && (
    <div
      role={asking.phase === "draft" ? "status" : "alert"}
      style={{ display: "grid", gap: 6, lineHeight: 1.4 }}
    >
      <div>
        <strong
          style={{
            fontWeight: 600,
            color: asking.phase === "draft" ? c.foreground : c.statusDanger,
          }}
        >
          {asking.message}
        </strong>
        <div style={{ ...muted, overflowWrap: "anywhere", userSelect: "text" }}>
          {summary(asking.action)}
        </div>
        {asking.phase === "conflict" && (
          <div style={{ ...muted, overflowWrap: "anywhere", userSelect: "text" }}>
            On disk ·{" "}
            {asking.action.kind === "text"
              ? (info?.text ?? "Element unavailable")
              : asking.action.kind === "move"
                ? info
                  ? info.x + ", " + info.y
                  : "Element unavailable"
                : asking.action.kind === "controls"
                  ? controls?.accent + " · " + controls?.spacing + " px"
                  : "History changed"}
          </div>
        )}
      </div>
      <div style={{ ...row, justifyContent: "flex-end" }}>
        <button style={quiet} onClick={clear}>
          {asking.phase === "conflict" ? "Use disk" : "Discard"}
        </button>
        {!(history && asking.phase === "conflict") && (
          <button style={primary} onClick={() => apply(asking)}>
            {asking.phase === "conflict"
              ? "Apply my edit"
              : asking.phase === "failed"
                ? "Retry"
                : "Save"}
          </button>
        )}
      </div>
    </div>
  );
  const noticeStyle: CSSProperties = {
    padding: "8px 8px 8px 10px",
    maxWidth: Math.min(264, pane.width - 16),
  };
  // Sits just above the corner control.
  const corner: CSSProperties = { ...surface, left: 8, bottom: 52, maxWidth: pane.width - 16 };
  const step = (side: "undo" | "redo") => {
    const agent = side === "undo" ? props.undoAgent : props.redoAgent;
    const icon = side === "undo" ? "Undo2" : "Redo2";
    const label = side === "undo" ? "Undo" : "Redo";
    const disabled = locked || !props[side] || !!pending;
    const press = () => void save({ kind: side });
    const title = label + (agent ? " revision" : "") + (side === "undo" ? " (⌘/Ctrl Z)" : " (⌘/Ctrl Shift Z)");
    return agent ? (
      <button
        style={{ ...quiet, display: "flex", alignItems: "center", gap: 5, padding: "0 6px", opacity: disabled ? 0.45 : 1 }}
        disabled={disabled}
        title={title}
        onClick={press}
      >
        <Icon name={icon} size={15} color={c.foreground} />
        {label} revision
      </button>
    ) : (
      <IconButton name={icon} label={label} title={title} color={c.foreground} disabled={disabled} onClick={press} />
    );
  };
  const toggle = (kind: "list" | "style") => () => (open?.kind === kind ? dismiss() : show({ kind }));
  const status = writing
    ? "Saving…"
    : history && pending?.phase === "conflict"
      ? "History stopped"
      : pending
        ? "Unsaved"
        : (changed ?? "Saved");
  const popups = !preview && pane.width > 0 && (
    <>
      {!live && chip}
      {feedback.popups(live)}
      {notice &&
        (asking.action.kind === "text" || asking.action.kind === "move" ? (
          <Anchored
            key="notice"
            at={(card) => (box ? beside(pane, box, card) : atBoard(card))}
            colors={c}
            style={{
              ...noticeStyle,
              // Nudges save themselves in a moment.
              ...(asking.phase === "draft" &&
                asking.action.kind === "move" && { animation: "artifacts-late 500ms" }),
            }}
          >
            {notice}
          </Anchored>
        ) : (
          asking.action.kind !== "controls" && (
            <div {...popup} style={{ ...corner, ...noticeStyle }}>
              {notice}
            </div>
          )
        ))}
      {open?.kind === "style" && values && (
        <div
          {...popup}
          role="dialog"
          aria-label="Accent and spacing"
          style={{ ...corner, padding: "9px 10px", display: "grid", gap: 8 }}
        >
          <div style={{ ...row, gap: 12 }}>
            <label style={row}>
              Accent
              <input
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- Focus moves into the opened dialog.
                autoFocus
                aria-label="Accent"
                type="color"
                disabled={!!pending && pending.action.kind !== "controls"}
                style={{ ...control, width: 34, padding: 1 }}
                value={values.accent}
                onChange={(e) => adjust({ accent: e.target.value })}
              />
            </label>
            <label style={row}>
              Spacing
              <input
                aria-label="Spacing"
                style={{ ...control, width: 50, cursor: "text" }}
                type="number"
                min={0}
                max={96}
                disabled={!!pending && pending.action.kind !== "controls"}
                value={values.spacing}
                onChange={(e) =>
                  adjust({
                    spacing: Math.min(96, Math.max(0, Math.round(Number(e.target.value)))),
                  })
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter" && pending) apply(pending);
                }}
              />{" "}
              px
            </label>
          </div>
          {notice}
        </div>
      )}
      <div
        role="toolbar"
        aria-label="History, style and pins"
        style={{
          ...surface,
          left: 8,
          bottom: 8,
          height: 36,
          padding: "0 4px",
          display: "flex",
          alignItems: "center",
          gap: 2,
          maxWidth: pane.width - 16,
          whiteSpace: "nowrap",
        }}
      >
        {step("undo")}
        {step("redo")}
        {values && (
          <IconButton
            data-art-opener="style"
            name="SlidersHorizontal"
            label="Accent and spacing"
            aria-haspopup="dialog"
            aria-expanded={open?.kind === "style"}
            color={c.foreground}
            disabled={!!asking}
            onClick={toggle("style")}
            style={{ background: open?.kind === "style" ? c.surface2 : "transparent" }}
          />
        )}
        <span style={{ width: 1, height: 16, margin: "0 3px", background: c.border }} />
        <button
          data-art-opener="list"
          aria-label={"Pins, " + feedback.count}
          aria-haspopup="dialog"
          aria-expanded={open?.kind === "list"}
          disabled={!!asking}
          onClick={toggle("list")}
          style={{
            ...quiet,
            height: 28,
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "0 6px",
            background: open?.kind === "list" ? c.surface2 : "transparent",
          }}
        >
          <Icon name="MapPin" size={15} color={c.foreground} />
          Pins
          {feedback.count > 0 && (
            <span
              style={{
                boxSizing: "border-box",
                minWidth: 18,
                height: 18,
                padding: "0 5px",
                borderRadius: 9,
                background: c.accent,
                color: c.accentForeground,
                font: "700 11px/18px -apple-system, BlinkMacSystemFont, sans-serif",
              }}
            >
              {feedback.count}
            </span>
          )}
        </button>
        <span
          role="status"
          style={
            status === "Saved" && !justSaved
              ? srOnly
              : { ...muted, padding: "0 6px 0 4px", overflow: "hidden", textOverflow: "ellipsis" }
          }
        >
          {status}
        </span>
      </div>
      <span role="status" style={srOnly}>
        {feedback.announcement}
      </span>
    </>
  );
  function deselect() {
    if (!pending) setState((old) => ({ ...old, target: undefined }));
  }
  return {
    state,
    popups,
    ask: feedback.ask,
    overlay: (
      <>
        {overlay}
        {!preview && feedback.markers}
      </>
    ),
    start,
    pointer,
    text,
    keydown,
    forget: (id: string) =>
      setGeometry((old) => {
        if (!Object.hasOwn(old, id)) return old;
        const copy = { ...old };
        delete copy[id];
        return copy;
      }),
    measure: (id: string, elements: ElementInfo[]) =>
      setGeometry((old) => ({ ...old, [id]: elements })),
    deselect,
  };
}
