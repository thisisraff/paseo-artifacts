// Adapted from paseo-design-canvas 0.5.0, Copyright (c) 2026 961853266hyt. See LICENSE.canvas.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useReducer,
  type PointerEvent,
  type CSSProperties,
} from "react";
import { HtmlFrame, Icon } from "@getpaseo/plugin/client/ui";
import {
  bounds,
  fitView,
  layoutBoards,
  singleBoardView,
  variantName,
  stepZoom,
  zoomAt,
  dragPosition,
  type View,
  type Placed,
} from "./layout";
import { touchPhone } from "./phone.web";
import { canDrag } from "./phone";
import { destination, fromRuntimeSchema } from "../shared/runtime-protocol";
import { frameDocument } from "./runtime";
import { useImages } from "./images";
export { Poster } from "./poster.web";
import { PosterPicker, usePoster } from "./poster.web";
import { usePlayback, address } from "./interactive.web";
import { FrameGate } from "./recovery.web";
import { frameState, initialFrame, focusedBoard, previewScale } from "./frame";

import { BarMenu } from "./bar-menu.web";
import { useEditing } from "./editing.web";
import type { CanvasProps, PickerProps, Page, Move } from "./canvas-types";
type Gesture = {
  revision: string;
  x: number;
  y: number;
  view: View;
  board?: Placed;
  missed: boolean; // A comment was meant for a board, but nothing there takes one.
  pointer: number;
};

// The visible pane, for a page that a touch screen scrolls as one tall frame.
type TouchPage = { width: number; height: number };
// Below such a page, so the floating Undo and Redo don't cover its end.
const touchFoot = 56;

export function Frame({
  touchPage,
  sourceIds,
  html,
  id,
  zoom,
  controls,
  onMessage,
}: {
  html: string;
  touchPage?: TouchPage;
  sourceIds?: string[];
  id: string;
  zoom: number;
  controls: CanvasProps["controls"];
  onMessage: (event: unknown) => void;
}) {
  const [{ phase, attempt }, dispatch] = useReducer(frameState, initialFrame);
  const shown = useImages(html);
  const waiting = shown === undefined;
  useEffect(() => {
    if (waiting || (phase !== "loading" && phase !== "retrying")) return;
    const retry = phase === "retrying";
    const timer = setTimeout(
      () => dispatch({ type: retry ? "retry" : "timeout", attempt }),
      retry ? 250 : 8000,
    );
    return () => clearTimeout(timer);
  }, [phase, attempt, waiting]);
  return (
    <>
      {phase !== "failed" && !waiting && (
        <HtmlFrame
          key={attempt}
          testID={sourceIds ? "inspect-preview" : undefined}
          csp={{ resourceDomains: [], connectDomains: [] }}
          html={frameDocument(shown, id, controls, sourceIds, touchPage)}
          fill={!touchPage}
          autoHeight={touchPage && { max: 100_000 }}
          onMessage={onMessage}
          onError={({ type }) =>
            dispatch({
              type: type === "load" || type === "navigation" ? "startup" : "error",
              attempt,
            })
          }
          onLoad={() => dispatch({ type: "loaded", attempt })}
        />
      )}
      {phase !== "loaded" && (
        <div
          role="status"
          style={{
            position: "absolute",
            inset: 0,
            display: "grid",
            placeItems: "center",
            background: "white",
            color: "#333",
          }}
        >
          <div
            style={{
              transform: "scale(" + 1 / zoom + ")",
              textAlign: "center",
              fontSize: 13,
              pointerEvents: "auto",
            }}
          >
            {phase === "failed" ? (
              <>
                Preview failed.
                <br />
                <button onClick={() => dispatch({ type: "retry", attempt })}>Retry preview</button>
              </>
            ) : (
              "Loading preview…"
            )}
          </div>
        </div>
      )}
    </>
  );
}

function BoardContent({
  page,
  zoom,
  controls,
  onMessage,
}: {
  page: Page;
  zoom: number;
  controls: CanvasProps["controls"];
  onMessage: (event: unknown) => void;
}) {
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (page.html) last.current = page.html;
  }, [page.html]);
  const html = page.html ?? last.current;
  return html ? (
    <FrameGate zoom={zoom}>
      <Frame
        controls={controls}
        key={html + JSON.stringify(controls)}
        html={html}
        id={page.id}
        zoom={zoom}
        onMessage={onMessage}
      />
    </FrameGate>
  ) : null;
}

export function WebPicker({ theme, value, options, onSelect }: PickerProps) {
  if (options.some((o) => o.poster))
    return <PosterPicker {...{ theme, value, options, onSelect }} />;
  const c = theme.colors;
  return (
    <select
      aria-label="Artifact file"
      title={options.find((o) => o.value === value)?.label}
      style={{
        font: "600 13px -apple-system, BlinkMacSystemFont, sans-serif",
        border: "1px solid " + c.border,
        color: c.foreground,
        background: c.surface1,
        padding: "4px 7px",
        borderRadius: 7,
        height: 30,
        minWidth: 76,
        width: "32%",
        maxWidth: 260,
        cursor: "pointer",
        textOverflow: "ellipsis",
      }}
      value={value}
      onChange={(e) => onSelect(e.target.value)}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

// Limit chrome to the actual gutter, including after a board is dragged.
function labelRoom(board: Placed, placed: Placed[], zoom: number) {
  let room = 30;
  for (const other of placed) {
    if (other.y >= board.y || other.x >= board.x + board.width || other.x + other.width <= board.x)
      continue;
    room = Math.min(room, (board.y - other.y - other.height) * zoom);
  }
  return Math.max(0, room);
}

function InspectBoard({
  touchPage,
  props,
  page,
  zoom,
  run,
  onMessage,
  forget,
  checked,
  compact,
  focused,
}: {
  props: CanvasProps;
  page: Page;
  zoom: number;
  run: () => void;
  onMessage: (event: unknown) => void;
  forget: (id: string) => void;
  compact: boolean;
  focused: boolean;
  touchPage?: TouchPage;
  checked?: (hasStill: boolean) => void;
}) {
  const { data, isFetchedAfterMount, isError } = usePoster(
    address(props, page),
    page.sourceRevision,
  );
  const result = isFetchedAfterMount && !isError ? data : undefined;
  // Saving a pin reads the still again. Dropping the tall frame meanwhile would lose the reader's place.
  const revision = touchPage && page.sourceRevision;
  const [last, keep] = useState<{ revision: string; html: string }>();
  useLayoutEffect(() => {
    if (!revision || result === null || isError) keep(undefined);
    else if (result) keep({ revision, html: result.html });
  }, [revision, result, isError]);
  const html = result === undefined && !isError && revision && last?.revision === revision ? last.html : result?.html;
  useEffect(() => {
    if (result !== undefined) checked?.(result !== null);
  }, [result, checked]);
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- Forget geometry on snapshot change or unmount. The inline callback uses only a stable state setter.
  useLayoutEffect(() => () => forget(page.id), [page.id, html]);
  const c = props.theme.colors;
  const label = "Run " + (page.title ?? page.id);
  const icon = compact && (!!html || page.width * zoom < 90 || page.height * zoom < 90);
  const side = Math.min(26, page.width * zoom, page.height * zoom);
  const button = (
    <button
      aria-label={label}
      title={label}
      style={{
        border: 0,
        cursor: "pointer",
        padding: icon ? 0 : "6px 10px",
        ...(icon && {
          display: "grid",
          placeItems: "center",
          width: side,
          height: side,
          overflow: "hidden",
          boxShadow: "0 1px 4px #0003",
        }),
        borderRadius: 7,
        background: icon ? c.surface0 : c.accent,
        color: icon ? c.foreground : c.accentForeground,
        font: "inherit",
        pointerEvents: "auto",
      }}
      onClick={run}
    >
      {icon ? <Icon name="Play" size={Math.min(15, side)} color={c.foreground} /> : "Run"}
    </button>
  );
  if (!html)
    return (
      <div
        style={{
          position: "absolute",
          inset: 0,
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr)",
          placeItems: "center",
          overflow: "hidden",
          background: c.surface0,
          color: c.foreground,
        }}
      >
        <div
          style={{
            display: "grid",
            justifyItems: "center",
            gap: 8,
            transform: "scale(" + 1 / zoom + ")",
            width: Math.max(1, page.width * zoom - 8),
            textAlign: "center",
          }}
        >
          {!icon && (
            <>
              <strong
                style={{
                  overflow: "hidden",
                  whiteSpace: "nowrap",
                  textOverflow: "ellipsis",
                  maxWidth: "100%",
                }}
              >
                {page.title ?? page.id}
              </strong>
              <span style={{ color: c.foregroundMuted, fontSize: 12 }}>Interactive</span>
            </>
          )}
          {button}
        </div>
      </div>
    );
  return (
    <>
      <FrameGate zoom={zoom}>
        <Frame
          key={html}
          touchPage={touchPage}
          html={html}
          id={page.id}
          zoom={zoom}
          controls={null}
          sourceIds={page.sourceIds ?? []}
          onMessage={onMessage}
        />
      </FrameGate>
      {!focused && (
        <div
          style={{
            position: "absolute",
            right: 0,
            ...(compact ? { top: 0 } : { bottom: "100%" }),
            transformOrigin: compact ? "top right" : "bottom right",
            transform: "scale(" + 1 / zoom + ")",
          }}
        >
          {button}
        </div>
      )}
    </>
  );
}

// tab.state holds focus across picker changes. Keep only the last board ID
// across closing and reopening the tab in this client session.
const recent = new Map<string, string>();
export function Canvas(props: CanvasProps) {
  const { picker, status, initial, remember, boards, theme, save, revision } = props;
  const c = theme.colors;
  const viewport = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [size, resize] = useState({ width: 0, height: 0 });
  const [manual, setManual] = useState<View | null>(initial?.manual ?? null);
  const [fitSingle, setFitSingle] = useState(initial?.fitSingle ?? false);
  const [previewView, setPreviewView] = useState<View | null>(initial?.previewView ?? null);
  const [history, setHistory] = useState<string[]>(props.openedPin ? [] : (initial?.history ?? []));
  const [commenting, setCommenting] = useState(false);
  const [focused, setFocused] = useState<string>();
  const [selected, select] = useState<string | undefined>(initial?.selected);
  const identity = JSON.stringify([props.hostId, props.workspaceId, props.fileKey]);
  const [last, focus] = useState(initial?.interactive ?? recent.get(identity) ?? initial?.selected);
  const [draft, setDraft] = useState<Move | undefined>(initial?.draft);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(!!initial?.draft);
  const [notice, setNotice] = useState(initial?.notice ?? "");
  // A move can finish while another file is visible. Resolve it only if the disk
  // position actually matches, otherwise keep the local move available to retry.
  useEffect(() => {
    if (
      conflict &&
      draft &&
      boards.some((b) => b.id === draft.id && b.x === draft.x && b.y === draft.y)
    ) {
      setDraft(undefined);
      setConflict(false);
    }
  }, [boards, conflict, draft]);
  const active = boards.find((b) => b.id === history.at(-1));
  const focusedPage =
    !active && boards.some((b) => b.id === selected && b.mode !== "interactive")
      ? undefined
      : focusedBoard(active ? [active] : boards, last);
  useLayoutEffect(() => {
    if (!active && focusedPage && last !== focusedPage.id) focus(focusedPage.id);
  }, [active, focusedPage, last]);
  function choose(id: string) {
    select(id);
    if (boards.find((b) => b.id === id)?.mode !== "interactive") return;
    focus(id);
    recent.set(identity, id);
  }
  // The widest a single page's content has been, for this version of the page.
  const [content, setContent] = useState<{ html: string | null; width: number }>();
  const layout = layoutBoards(boards).map((b) => (draft?.id === b.id ? { ...b, ...draft } : b));
  const single =
    !active && layout.length === 1
      ? singleBoardView(
          layout[0], size.width, size.height, fitSingle,
          content?.html === boards[0].html ? content?.width : 0,
        )
      : null;
  const placed = single ? [single.rect] : layout;
  const visible = active ? placed.filter((b) => b.id === active.id) : placed;
  const compact = size.width <= 560 || (!!single && size.width < 680);
  const fit = (rects: Placed[]) => {
    if (active || rects.length !== 1)
      return fitView(bounds(rects), size.width, size.height, active ? 16 : 32);
    // Reserve a draggable title above the fitted board.
    const result = fitView(bounds(rects), size.width, size.height - 30, compact ? 10 : 24);
    return { ...result, y: result.y + 30 };
  };
  function fitCanvas() {
    if (single) setFitSingle(true);
    setView(null);
  }
  // On a touch screen a single page scrolls as in a browser, from its top. In Inspect the canvas
  // scrolls one tall frame, so hit tests and pins stay in its coordinates.
  const touchBoard =
    !!single && !fitSingle && !manual && focusedPage?.mode === "interactive" && matchMedia("(pointer: coarse)").matches;
  const opening = single && (touchBoard ? { ...single.view, y: 16 - single.rect.y * single.view.zoom } : single.view);
  const view = (active ? previewView : manual) ?? opening ?? fit(visible);
  const btn: CSSProperties = {
    font: "inherit",
    fontWeight: 550,
    color: c.foreground,
    background: "transparent",
    border: "none",
    borderRadius: 7,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    height: compact ? 26 : 28,
    padding: compact ? "0 3px" : "0 6px",
    flexShrink: 0,
    cursor: "pointer",
    whiteSpace: "nowrap",
  };
  const divider = !compact && (
    <span style={{ height: 20, margin: "0 4px", borderLeft: "1px solid " + c.border }} />
  );
  const current =
    boards.find((b) => b.id === selected && b.html && !b.error) ??
    focusedPage ??
    boards.find((b) => b.html && !b.error);
  const [fitWidth, setFitWidth] = useState(false);
  const livePreview = active?.mode === "interactive" && !!active.html && !active.error;
  const launch = !active && current && (
    <button style={btn} aria-label="Preview" title="Preview" onClick={() => follow(current.id)}>
      <Icon name="Play" size={16} color={c.foreground} />
    </button>
  );
  const navigation = active && (
    <>
      <button aria-label="Canvas" title="Canvas" style={btn} onClick={() => leave([])}>
        <Icon name="ArrowLeft" size={15} color={c.foreground} />
        {(size.width > 675 || (livePreview && boards.length === 1)) && "Canvas"}
      </button>
      {history.length > 1 && (
        <button
          aria-label="Back"
          title="Back"
          style={btn}
          onClick={() => leave(history.slice(0, -1))}
        >
          {size.width > 675 ? "Back" : "↶"}
        </button>
      )}
      {(!livePreview || boards.length > 1) && (
        <select
          style={{
            ...btn,
            background: c.surface2,
            minWidth: 42,
            flexShrink: 1,
            maxWidth: size.width > 650 ? 225 : 145,
          }}
          aria-label="Preview screen"
          value={active.id}
          onChange={(e) => follow(e.target.value)}
        >
          {boards.map((b) => (
            <option key={b.id} value={b.id}>
              {b.title ?? b.id}
            </option>
          ))}
        </select>
      )}
    </>
  );
  const scale = livePreview ? previewScale(active.width, size.width, fitWidth) : 1;
  const playback = usePlayback(
    props,
    focusedPage,
    livePreview ? (
      <>
        {navigation}
        <button style={btn} aria-pressed={fitWidth} onClick={() => setFitWidth(!fitWidth)}>
          {fitWidth ? "Actual size" : "Fit width"}
        </button>
      </>
    ) : undefined,
    livePreview ? scale : view.zoom,
    livePreview ? () => leave([]) : undefined,
    !!single && compact,
  );
  const singleLive = !!single && playback.playing;
  const touchPage = touchBoard && !singleLive;
  const [scrollTop, setScrollTop] = useState(0);
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0;
    setScrollTop(0);
  }, [touchPage]);
  const editor = useEditing(
    props,
    touchPage ? { ...view, y: view.y - scrollTop } : view,
    placed,
    !!active,
    { ...size, titled: !single, compact },
    () => viewport.current?.closest(".artifacts-studio"),
    revealPin,
    selected ?? focusedPage?.id,
    singleLive,
  );
  // Leave the canvas alone when the pin is already in sight.
  function revealPin(id: string, tip?: { x: number; y: number }, _element?: string, pin?: number) {
    if (props.apps?.some((b) => b.id === id)) return props.openApp?.(id, pin);
    if (singleLive) playback.stop();
    if (tip && tip.x >= 32 && tip.x <= size.width && tip.y >= 0 && tip.y <= size.height - 60) return;
    if (touchPage && tip) return viewport.current?.scrollTo({ top: scrollTop + tip.y - size.height / 2 });
    if (single) {
      fitCanvas();
      return;
    }
    const target = placed.find((b) => b.id === id);
    if (!target) return;
    choose(id);
    setManual(fit([target]));
  }
  // Opened for a pin, so bring its screen into view once the canvas has a size.
  const seeking = useRef(props.openedPin);
  useEffect(() => {
    const pin = size.width && props.pins.find((p) => p.pin === seeking.current);
    if (!pin) return;
    seeking.current = undefined;
    revealPin(pin.board);
  });
  function inspect(comment: boolean) {
    if (singleLive) playback.stop();
    setCommenting(comment);
  }
  // Paseo may leave a tab mounted behind another screen. A hidden
  // workspace must not keep executing a live prototype.
  const [shown, setShown] = useState<boolean>();
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      setShown(entry.isIntersecting);
    });
    observer.observe(viewport.current!);
    return () => observer.disconnect();
  }, []);
  // oxlint-disable react-hooks/exhaustive-deps -- Only visibility and playback state matter. The rebuilt playback object stops via a stable state setter.
  useEffect(() => {
    if (shown === false && playback.playing) {
      if (livePreview) playback.leave(() => setHistory([]), false);
      else playback.stop(false);
    }
  }, [shown, playback.playing, livePreview]);
  // oxlint-enable react-hooks/exhaustive-deps
  function run(page: Page) {
    editor.deselect();
    choose(page.id);
    playback.start(page);
  }
  useLayoutEffect(() => {
    const el = viewport.current;
    // Inline inputs unmount and history buttons disable during a save.
    // Keep shortcuts scoped to this editor without stealing focus from chat.
    if (
      editor.state.pending?.phase === "saving" &&
      el?.getClientRects().length &&
      (document.activeElement === document.body ||
        (document.activeElement?.matches(":disabled") &&
          el.closest(".artifacts-studio")?.contains(document.activeElement)))
    )
      el.focus({ preventScroll: true });
  }, [editor.state.pending?.phase]);
  useLayoutEffect(() => {
    remember({
      editing: editor.state,
      manual,
      fitSingle,
      previewView,
      history,
      notice,
      ...(selected ? { selected } : {}),
      ...(last ? { interactive: last } : {}),
      ...(draft ? { draft } : {}),
    });
  }, [
    remember,
    editor.state,
    manual,
    fitSingle,
    previewView,
    history,
    notice,
    selected,
    last,
    draft,
  ]);
  const setView = active ? setPreviewView : setManual;
  const zoomStep = (direction: 1 | -1) =>
    setView(zoomAt(view, stepZoom(view.zoom, direction), size.width / 2, size.height / 2));
  function leave(ids: string[]) {
    playback.leave(() => navigate(ids));
  }
  function navigate(ids: string[]) {
    setNotice("");
    // Leaving Preview can take a moment. Don't take focus back from chat by then.
    if (
      document.activeElement === document.body ||
      viewport.current?.closest(".artifacts-studio")?.contains(document.activeElement)
    )
      viewport.current?.focus({ preventScroll: true });
    // Preview navigation never changes canvas selection or pan/zoom.
    setFitWidth(false);
    setHistory(ids);
    setPreviewView(null);
  }
  useEffect(() => {
    if (!active) return;
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape" || !viewport.current?.getClientRects().length) return;
      const el = e.target as HTMLElement;
      if (el.closest("input,textarea,[contenteditable=true]")) return;
      e.stopPropagation();
      e.preventDefault();
      leave([]);
    }
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  });
  function follow(id: string) {
    const target = boards.find((b) => b.id === id);
    if (!target?.html || target.error) {
      setNotice("This screen is missing or broken. Choose another screen.");
      return;
    }
    leave([...history, id]);
  }
  function wheel(dx: number, dy: number, zoom: boolean, px: number, py: number) {
    if (gesture.current) return;
    const step = Math.max(-60, Math.min(60, dy));
    setView((prev) => {
      const current = prev ?? view;
      return zoom
        ? zoomAt(current, current.zoom * Math.exp(-step * 0.01), px, py)
        : { ...current, x: current.x - dx, y: current.y - dy };
    });
  }
  useLayoutEffect(() => {
    const el = viewport.current!;
    const observer = new ResizeObserver(() =>
      resize({ width: el.clientWidth, height: el.clientHeight }),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const el = viewport.current!;
    if (livePreview) return;
    function onWheel(e: WheelEvent) {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      wheel(e.deltaX, e.deltaY, e.ctrlKey || e.metaKey, e.clientX - r.left, e.clientY - r.top);
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });
  function message(board: Placed, event: unknown) {
    const m = fromRuntimeSchema.safeParse(event).data;
    if (!m || m.board !== board.id) return;
    if (m.type === "geometry") {
      editor.measure(board.id, m.elements);
      // Skip a measurement of an earlier size, such as before the pane was laid out.
      const { frame = 0, content: width = 0 } = m;
      const { html } = boards.find((b) => b.id === board.id)!;
      if (single && size.width > 0 && Math.abs(frame - board.width) <= 1 && width > frame + 1)
        setContent((old) => (old?.html === html && old.width >= width ? old : { html, width }));
      return;
    }
    if (active?.id !== board.id) return;
    if (m.type === "exit") leave([]);
    if (m.type === "wheel")
      wheel(
        0,
        m.deltaY,
        true,
        view.x + (board.x + m.x) * view.zoom,
        view.y + (board.y + m.y) * view.zoom,
      );
    const apps = props.apps ?? [];
    const id = destination(m, active, [...boards, ...apps]);
    if (id === null) setNotice("This screen is missing or broken. Choose another screen.");
    if (!id) return;
    if (apps.some((b) => b.id === id)) props.openApp?.(id);
    else follow(id);
  }
  function start(e: PointerEvent, board?: Placed) {
    if (!canDrag(e.pointerType, touchPhone())) return;
    if ((e.target as HTMLElement).closest("button") && !board) return;
    if ((e.button !== 0 && e.button !== 1) || gesture.current) return;
    e.stopPropagation();
    e.preventDefault();
    if (board && (saving || conflict)) return;
    viewport.current!.focus();
    viewport.current!.setPointerCapture(e.pointerId);
    const clicked = (e.target as HTMLElement).closest<HTMLElement>("[data-art-board]")?.dataset
      .artBoard;
    if (!board && clicked && boards.some((b) => b.mode === "interactive")) choose(clicked);
    if (!board && editor.start(e, commenting)) {
      if (commenting) setNotice("");
      return;
    }
    if (board) editor.deselect();
    gesture.current = { revision, pointer: e.pointerId, view, x: e.clientX, y: e.clientY, board, missed: commenting && !!clicked };
  }
  function move(e: PointerEvent) {
    if (editor.pointer(e)) return;
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    const dx = e.clientX - g.x,
      dy = e.clientY - g.y;
    if (!g.board) setView({ ...g.view, x: g.view.x + dx, y: g.view.y + dy });
    else if (Math.abs(dx) + Math.abs(dy) >= 3 || draft) {
      setManual(g.view);
      setDraft({ id: g.board.id, ...dragPosition(g.board, dx, dy, g.view.zoom) });
    }
  }
  async function persist(position: Move, expected = revision) {
    setConflict(false);
    setSaving(true);
    try {
      await save(position, expected);
      setDraft(undefined);
    } catch {
      setConflict(true);
    } finally {
      setSaving(false);
    }
  }
  function end(e: PointerEvent) {
    if (editor.pointer(e, true)) return;
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    gesture.current = null;
    if (!g.board) {
      if (g.missed && e.type === "pointerup" && Math.abs(e.clientX - g.x) + Math.abs(e.clientY - g.y) < 3)
        setNotice("This part can’t be commented on. Choose another part.");
      return;
    }
    if (e.type === "pointercancel") {
      setDraft(undefined);
      return;
    }
    choose(g.board.id);
    if (draft) void persist(draft, g.revision);
    else setManual(fit([g.board]));
  }
  return (
    <div
      className="artifacts-studio"
      tabIndex={-1}
      onKeyDownCapture={(e) => {
        if (e.target instanceof Element && e.target.closest("dialog,[role=menu]")) return;
        editor.keydown(e);
        if (e.key === "Escape") setCommenting(false);
        if (active && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          leave([]);
        }
      }}
      style={{
        outline: "none",
        position: "relative",
        display: "flex",
        flex: 1,
        minHeight: 0,
        flexDirection: "column",
        font: "13px -apple-system, BlinkMacSystemFont, sans-serif",
        color: c.foreground,
        userSelect: "none",
      }}
    >
      <style>{`
        /* Reserve the thumbnail slot before the image loads, including during Run. */
        .artifacts-studio .artifacts-pin-row:hover {background:${c.surface1} !important}
        @keyframes artifacts-late {from,99% {opacity:0}}
        .artifacts-studio dialog::backdrop {background:#0003}
        .artifacts-studio [role=listbox] [role=option]:has(small) {min-height:74px}
      `}</style>
      {!livePreview && (
        <div
          className="artifacts-tools"
          style={{
            display: "flex",
            gap: compact ? 1 : 4,
            padding: compact ? "5px 8px" : "6px 8px",
            minHeight: compact ? 38 : 41,
            boxSizing: "border-box",
            alignItems: "center",
            overflowX: "auto",
            borderBottom: "1px solid " + c.border,
          }}
        >
          <style>{`
            .artifacts-tools > :is(select[aria-label="Artifact file"],[role="combobox"]) {
              width:${compact ? "31%" : "min(36%,168px)"} !important;
              min-width:64px !important; height:28px !important;
              font-weight:500 !important; border-radius:6px !important;
              padding:4px 7px !important; background:${c.surface0} !important
            }
            .artifacts-tools > button {box-sizing:border-box;}

            .artifacts-tools button:not(:disabled,[data-filled]):hover {background:${c.surface2} !important}
            .artifacts-tools [data-filled]:not(:disabled,[aria-disabled=true]):hover {filter:brightness(0.92)}

          `}</style>
          {picker}
          {divider}
          {active ? (
            navigation
          ) : (
            <>
              {launch}
              <button
                aria-label="Comment"
                aria-pressed={!singleLive && commenting}
                title="Comment"
                style={{
                  ...btn,
                  background: !singleLive && commenting ? c.surface2 : "transparent",
                }}
                onClick={() => inspect(singleLive || !commenting)}
              >
                <Icon name="MessageCircle" size={16} color={c.foreground} />
              </button>
              {editor.pins}
              {divider}
            </>
          )}
          <BarMenu
            label={"Zoom, " + Math.round(view.zoom * 100) + "%"}
            text={Math.round(view.zoom * 100) + "%"}
            align="start"
            theme={theme}
            items={[
              { key: "in", label: "Zoom in", stay: true, press: () => zoomStep(1) },
              { key: "out", label: "Zoom out", stay: true, press: () => zoomStep(-1) },
              {
                key: "actual",
                label: "100%",
                press: () => {
                  if (single) setFitSingle(false);
                  setView(single && single.rect.width <= size.width ? null : zoomAt(view, 1, size.width / 2, size.height / 2));
                },
              },
              {
                key: "fit",
                label: "Fit",
                press: () => {
                  fitCanvas();
                  select(undefined);
                },
              },
            ]}
          />
          <span style={{ flex: 1 }} />
          {saving && <span role="status">Saving…</span>}
          {!active && (
            <>
              {playback.inline}
              {editor.ask}
            </>
          )}
        </div>
      )}
      {playback.toolbar}
      {(conflict || notice) && (
        // A notice lies over the canvas, so the page stays under the pointer.
        <div style={conflict ? undefined : { position: "relative", height: 0, zIndex: 6 }}>
        <div
          role="alert"
          style={{
            padding: "6px 12px",
            display: "flex",
            alignItems: "center",
            gap: 6,
            color: c.statusDanger,
            background: c.surface0,
            flexWrap: "wrap",
          }}
        >
          {conflict && draft ? (
            <>
              Layout changed or save failed. Keep this move?
              <button style={btn} onClick={() => void persist(draft)}>
                Retry move
              </button>
              <button
                style={btn}
                onClick={() => {
                  setConflict(false);
                  setDraft(undefined);
                }}
              >
                Use saved layout
              </button>
            </>
          ) : (
            <>
              {notice}
              <button style={btn} onClick={() => setNotice("")}>
                Dismiss
              </button>
            </>
          )}
        </div>
        </div>
      )}
      <div style={{ position: "relative", display: "flex", flex: 1, minHeight: 0 }}>
      <div
        ref={viewport}
        tabIndex={0}
        aria-label="Design canvas"
        aria-description={boards.length === 1 ? "1 artboard" : boards.length + " artboards"}
        onDoubleClick={() => {
          if (!active) editor.text();
        }}
        onScroll={touchPage ? (e) => setScrollTop(e.currentTarget.scrollTop) : undefined}
        onPointerDown={livePreview ? undefined : (e) => {
          // A swipe scrolls the page instead of moving the canvas.
          if (!touchBoard || e.pointerType !== "touch") start(e);
        }}
        onPointerMove={move}
        onPointerUp={(e) => {
          // A swipe ends in pointercancel. Only a completed tap selects or comments.
          if (touchPage && e.pointerType === "touch" && (e.target as Element).closest("[data-art-board]"))
            setNotice(editor.start(e, commenting) || !commenting ? "" : "This part can’t be commented on. Choose another part.");
          end(e);
        }}
        onPointerCancel={end}
        onLostPointerCapture={(e) => {
          editor.pointer(e, true);
          if (gesture.current?.pointer === e.pointerId) {
            if (gesture.current.board) setDraft(undefined);
            gesture.current = null;
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "f") fitCanvas();
        }}
        style={{
          flex: 1,
          overflowX: "hidden",
          overflowY: touchPage ? "auto" : "hidden",
          position: "relative",
          minHeight: 0,
          touchAction: livePreview ? "auto" : touchPage ? "pan-y" : "none",
          outline: "none",
          cursor: singleLive || livePreview ? "auto" : commenting ? "crosshair" : "grab",
          display: "flex",
          backgroundColor: c.surface1,
          backgroundImage: "radial-gradient(" + c.border + " 1px, transparent 1px)",
          backgroundSize: "16px 16px",
          backgroundPosition: view.x + "px " + view.y + "px",
        }}
      >
        {livePreview ? (
          <div
            key={active.id}
            aria-label="Full preview"
            style={{ position: "absolute", inset: 0, overflow: "auto", background: c.surface1 }}
          >
            <div
              style={{
                width: active.width * scale,
                height: active.height * scale,
                overflow: "hidden",
                marginInline: "auto",
              }}
            >
              <div
                style={{
                  width: active.width,
                  height: active.height,
                  display: "flex",
                  transformOrigin: "top left",
                  transform: "scale(" + scale + ")",
                }}
              >
                {playback.content}
              </div>
            </div>
          </div>
        ) : (
          <div
            style={{
              position: "absolute",
              transformOrigin: "0 0",
              transform: "translate(" + view.x + "px," + view.y + "px) scale(" + view.zoom + ")",
            }}
          >
            {placed.map((b) => {
              const page = boards.find((p) => p.id === b.id)!;
              const show = !active || b.id === active.id;
              const width = b.width * view.zoom;
              const room = labelRoom(b, placed, view.zoom);
              const dense = room < 30 || width < 156 || b.height * view.zoom < 90;
              const name = variantName(page, boards);
              const inspect = page.mode === "interactive" && focusedPage?.id !== page.id;
              const fullTitle = (page.group ? page.group + " · " : "") + (page.title ?? b.id);
              return (
                <div
                  key={b.id}
                  data-art-board={b.id}
                  style={{
                    display: show ? "block" : "none",
                    position: "absolute",
                    left: b.x,
                    top: b.y,
                    width: b.width,
                    paddingBottom: touchPage ? touchFoot / view.zoom : undefined,
                    height: touchPage
                      ? "auto"
                      : singleLive && !fitSingle
                        ? Math.min(b.height, Math.max(1, (size.height - (touchBoard ? 16 + touchFoot : 32)) / (single?.view.zoom ?? 1)))
                        : b.height,
                  }}
                >
                  {!active && !single && (
                    <button
                      title={fullTitle + " — click to focus, drag to move"}
                      aria-label={fullTitle}
                      onFocus={() => setFocused(b.id)}
                      onBlur={() => setFocused(undefined)}
                      style={{
                        ...btn,
                        position: "absolute",
                        bottom: "100%",
                        transformOrigin: "bottom left",
                        transform: "scale(" + 1 / view.zoom + ")",
                        maxWidth: width - (inspect && !dense ? 52 : 0),
                        overflow: "hidden",
                        height: room,
                        lineHeight: 1,
                        justifyContent: "start",
                        padding: 0,
                        cursor: "move",
                        fontSize: Math.min(12, room),
                      }}
                      onPointerDown={(e) => start(e, b)}
                      onClick={(e) => {
                        if (!e.detail) {
                          choose(b.id);
                          setManual(fit([b]));
                        }
                      }}
                    >
                      {!dense && <Icon name="GripVertical" color={c.foregroundMuted} size={14} />}
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          flexShrink: 0,
                          maxWidth: dense ? width : width - (inspect ? 76 : 24),
                        }}
                      >
                        {name}
                      </span>
                      {!dense && page.group && (
                        <span
                          style={{
                            color: c.foregroundMuted,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            maxWidth: width * 0.46,
                          }}
                        >
                          {page.group}
                        </span>
                      )}
                    </button>
                  )}
                  {!active && focused === b.id && (
                    <div
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        zIndex: 1,
                        transformOrigin: "top left",
                        transform: "scale(" + 1 / view.zoom + ")",
                        width,
                        maxHeight: b.height * view.zoom,
                        overflow: "hidden",
                        background: c.surface0,
                        color: c.foreground,
                        padding: 6,
                        boxSizing: "border-box",
                        overflowWrap: "anywhere",
                        pointerEvents: "none",
                      }}
                    >
                      {fullTitle}
                    </div>
                  )}
                  <div
                    style={{
                      display: "flex",
                      position: touchPage ? "relative" : "absolute",
                      minHeight: touchPage ? 160 : undefined,
                      inset: 0,
                      overflow: inspect ? "visible" : "hidden",
                      background: "white",
                      pointerEvents:
                        page.mode === "interactive"
                          ? focusedPage?.id === page.id && playback.playing
                            ? "auto"
                            : "none"
                          : active
                            ? "auto"
                            : "none",
                      borderRadius:
                        !active && !inspect ? Math.min(12 / view.zoom, 0.04 * b.width) : 0,
                      boxShadow: "0 4px 16px #0001",
                      outline:
                        selected === b.id && !active
                          ? 2 / view.zoom + "px solid " + c.accent
                          : undefined,
                    }}
                  >
                    {page.mode === "interactive" ? (
                      focusedPage?.id === page.id && playback.playing ? (
                        playback.content
                      ) : (
                        !page.error && (
                          <InspectBoard
                            touchPage={touchPage ? { width: b.width, height: Math.max(1, (size.height - 16 - touchFoot) / view.zoom) } : undefined}
                            props={props}
                            page={page}
                            zoom={view.zoom}
                            run={() => run(page)}
                            checked={
                              shown && focusedPage?.id === page.id ? playback.checked : undefined
                            }
                            compact={dense}
                            focused={focusedPage?.id === page.id}
                            forget={editor.forget}
                            onMessage={(event) => message(b, event)}
                          />
                        )
                      )
                    ) : (
                      <BoardContent
                        page={page}
                        controls={props.controls}
                        zoom={view.zoom}
                        onMessage={(event) => message(b, event)}
                      />
                    )}
                  </div>
                  {page.error && (
                    <div
                      role="alert"
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        transformOrigin: "top left",
                        transform: "scale(" + 1 / view.zoom + ")",
                        width,
                        boxSizing: "border-box",
                        padding: 10,
                        color: c.statusDanger,
                        background: c.surface0,
                        fontSize: 12,
                        overflowWrap: "anywhere",
                      }}
                    >
                      {page.error}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {!singleLive && !livePreview && (
          // The editor works in the visible pane. Its markers scroll with the page.
          <div style={{ position: "absolute", left: 0, top: touchPage ? scrollTop : 0 }}>{editor.overlay}</div>
        )}
      </div>
      {editor.popups}
      </div>
      {status}
    </div>
  );
}
