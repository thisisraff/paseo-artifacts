import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { Snapshot } from "../shared/poster";
import type { LiveBoard } from "./board-data";
import { dataBridge, useLiveBoard } from "./live-board.web";
import type { CanvasProps, Page } from "./canvas-types";
import { begin, step, navigationTokens, presentationKeys } from "./present";
import { BoardView, type SlideStatus } from "./board-view";
import { contained, interactiveDocument } from "./frame";
import { StillImage } from "./poster.web";
import { HoldLoad, LiveSlot } from "./recovery.web";

type Open = (page: Page) => LiveBoard;
export function usePresentation(
  { hostId, workspaceId, fileKey, boards }: CanvasProps,
  at: number,
  style: CSSProperties,
) {
  const open = useLiveBoard({ hostId, workspaceId, key: fileKey });
  // Keep a fixed running order. Neither stepping nor exit changes the editor's selection.
  const [show, setShow] = useState<{ pages: Page[]; start: number }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  useLayoutEffect(() => {
    if (!show && returning.current) trigger.current?.focus({ preventScroll: true });
    returning.current = !!show;
  }, [show]);
  return {
    action: (
      <button style={style} ref={trigger} onClick={() => setShow({ pages: boards, start: at })}>
        Present
      </button>
    ),
    presentation: show && <Presentation {...show} open={open} exit={() => setShow(undefined)} />,
  };
}

const control: CSSProperties = {
  background: "rgba(24,24,26,.84)",
  color: "white",
  border: "1px solid #fff3",
  font: "14px system-ui",
  borderRadius: 20,
  height: 36,
  minWidth: 36,
  padding: "0 11px",
  cursor: "pointer",
};

function Presentation({
  pages,
  start,
  open,
  exit,
}: {
  pages: Page[];
  start: number;
  open: Open;
  exit: () => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const [{ index, active }, go] = useReducer(step, begin(pages.length, start));
  const [visible, setVisible] = useState(true);
  const label = "Slide " + (index + 1) + " of " + pages.length;
  const page = pages[index];
  const [attempt, retry] = useReducer((n: number) => n + 1, 0);
  const live = useMemo(
    () => (page.mode === "interactive" && page.html && !page.error ? open(page) : undefined),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Retry starts a new page, which needs its own run.
    [page, open, attempt],
  );
  // Leaving a slide closes its page. Let a change that was just made reach its still, but
  // never wait for a page that hasn't started or has already stopped. A press inside the page
  // arrives before the data it saves, so any running page that uses boardData gets a short wait.
  const running = useRef(false);
  const pending = useRef<{ key: string }>(undefined);
  const move = useCallback(
    (pressed: string) => {
      // One move waits at a time. The last press decides it, except that nothing undoes Escape.
      const key = pending.current?.key === "Escape" ? "Escape" : pressed;
      if (!running.current || !live?.remembers) {
        pending.current = undefined;
        go(key);
      } else if (pending.current) {
        pending.current.key = key;
      } else {
        const wait = (pending.current = { key });
        void live.settled().then(() => {
          if (pending.current !== wait) return;
          pending.current = undefined;
          go(wait.key);
        });
      }
    },
    [live],
  );
  const leave = useRef(move);
  useLayoutEffect(() => {
    leave.current = move;
  }, [move]);
  const slide = useMemo(
    () => display(page, move, live, (value) => (running.current = value), retry),
    [page, move, live],
  );
  const previous = index > 0;
  const next = index + 1 < pages.length;

  useLayoutEffect(() => {
    const element = surface.current!;
    let entered = false;
    const check = () => {
      if (document.fullscreenElement === element) entered = true;
      else if (entered) leave.current("Escape");
    };
    document.addEventListener("fullscreenchange", check);
    try {
      // A quick browser exit may have already cleared fullscreenElement
      // by the time the first fullscreenchange event reaches the document.
      void element
        .requestFullscreen?.()
        .then(() => {
          entered = true;
          check();
        })
        .catch(() => {});
    } catch {
      // Some embedded web views throw synchronously. The surface already fills the tab.
    }
    return () => {
      document.removeEventListener("fullscreenchange", check);
      if (document.fullscreenElement === element) void document.exitFullscreen().catch(() => {});
    };
  }, []);

  useLayoutEffect(() => {
    if (!active) exit();
  }, [active, exit]);
  useLayoutEffect(() => {
    surface.current?.focus({ preventScroll: true });
  }, [index]);
  useEffect(() => {
    setVisible(true);
    const timer = setTimeout(() => setVisible(false), 1700);
    return () => clearTimeout(timer);
  }, [index]);

  return (
    <div
      ref={surface}
      role="region"
      aria-label={label}
      tabIndex={-1}
      onKeyDownCapture={(event) => {
        if (event.altKey || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return;
        if (event.key === " " && event.target instanceof HTMLButtonElement) return;
        if (!presentationKeys.includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        move(event.key);
      }}
      onClick={() => move("click")}
      style={{
        position: "relative",
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        display: "grid",
        containerType: "size",
        placeItems: "center",
        overflow: "hidden",
        background: "black",
        color: "white",
        outline: "none",
      }}
    >
      <div
        style={{
          width: "min(100cqw, 177.77778cqh)",
          aspectRatio: "16/9",
          background: "white",
          color: "#222",
          overflow: "hidden",
          position: "relative",
          display: "flex",
        }}
      >
        {slide}
      </div>
      <div
        onClick={(event) => event.stopPropagation()}
        style={{ position: "absolute", right: 12, top: 12, display: "flex", gap: 6 }}
      >
        <button
          style={{
            ...control,
            opacity: previous ? 1 : 0.45,
            cursor: previous ? "pointer" : "default",
          }}
          aria-label="Previous slide"
          disabled={!previous}
          onClick={() => move("ArrowLeft")}
        >
          ←
        </button>
        <button
          style={{ ...control, opacity: next ? 1 : 0.45, cursor: next ? "pointer" : "default" }}
          aria-label="Next slide"
          disabled={!next}
          onClick={() => move("ArrowRight")}
        >
          →
        </button>
        <button style={control} onClick={() => move("Escape")}>
          Exit
        </button>
      </div>
      <span
        role="status"
        style={{
          ...control,
          position: "absolute",
          bottom: 16,
          lineHeight: "36px",
          pointerEvents: "none",
          opacity: visible ? 1 : 0,
          transition: "opacity 240ms",
        }}
      >
        {label}
      </span>
    </div>
  );
}

// Keyboard events in an opaque frame don't bubble out. Like Preview's Escape,
// only accept per-mount tokens from this frame, never arbitrary page commands.
function navigation() {
  const { tokens, receive } = navigationTokens();
  const script = `<script>(() => {
    const send=parent.postMessage.bind(parent), tokens=${JSON.stringify(tokens)};
    addEventListener("keydown",e=>{
      if(!e.isTrusted||e.altKey||e.ctrlKey||e.metaKey||e.isComposing||!Object.hasOwn(tokens,e.key))return;
      if(e.key!=="Escape" && e.target.closest("input,select,textarea,[contenteditable]"))return;
      if(e.key===" " && e.target.closest("button,[role=button]"))return;
      e.preventDefault();
      send(tokens[e.key],"*");
    },true);
    addEventListener("click",e=>{
      if(e.isTrusted&&!e.target.closest("button,a,input,label,select,textarea,[role=button],[contenteditable]"))send(tokens.click,"*");
    },true);
    document.currentScript.remove();
  })()</script>`;
  return { script, receive };
}

const unavailable = (
  <div role="alert">Slide unavailable. Advance to the next slide or exit.</div>
);
const Still = (props: { capture: Snapshot; height: string }) => (
  <StillImage {...props}>{unavailable}</StillImage>
);

function display(
  { id, width, height, html, error }: Page,
  move: (key: string) => void,
  live: LiveBoard | undefined,
  onRunning: (running: boolean) => void,
  retry: () => void,
) {
  if (!html || error) return unavailable;
  if (!live)
    return <BoardView key={id} slide={{ width, height, html }} still={Still} />;
  const { script, receive } = navigation();
  const source = contained(
    interactiveDocument(script + dataBridge + html, live.remembers ? live.instance : undefined),
  );
  const onMessage = (message: unknown, reply: (value: unknown) => void) => {
    live.receive(message, true, reply);
    const key = receive(message);
    if (key) move(key);
  };
  return (
    <Session key={live.instance} onRunning={onRunning} retry={retry}>
      {(onStatus) => (
        <HoldLoad key={source}>
          {(ready) => (
            <BoardView
              slide={{ width, height, html: source }}
              onMessage={onMessage}
              onReady={ready}
              onStatus={onStatus}
            />
          )}
        </HoldLoad>
      )}
    </Session>
  );
}

function Session({
  children,
  onRunning,
  retry,
}: {
  children: (onStatus: (status: SlideStatus) => void) => ReactNode;
  onRunning: (running: boolean) => void;
  retry: () => void;
}) {
  const [phase, set] = useState<"starting" | "running" | "stopped">("starting");
  const onStatus = useCallback(
    (status: SlideStatus) => {
      onRunning(status === "ready");
      if (status === "ready") set("running");
      if (status === "failed") set("stopped");
    },
    [onRunning],
  );
  if (phase === "stopped")
    return (
      <div role="alert" style={{ ...cover, position: "static", flex: 1 }}>
        <span>Slide stopped.</span>
        <button
          style={control}
          onClick={(event) => {
            event.stopPropagation();
            retry();
          }}
        >
          Retry
        </button>
      </div>
    );
  return (
    <LiveSlot stop={set}>
      {children(onStatus)}
      {phase === "starting" && (
        <div role="status" style={cover}>
          Starting…
        </div>
      )}
    </LiveSlot>
  );
}

const cover: CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "grid",
  placeContent: "center",
  justifyItems: "center",
  gap: 12,
  background: "white",
};
