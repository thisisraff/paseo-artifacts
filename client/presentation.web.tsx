import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import type { Snapshot } from "../shared/poster";
import { useRpc } from "@getpaseo/plugin/client";
import { boardData } from "../shared/board-data";
import { dataBridge, relayData } from "./board-data";
import type { CanvasProps, Page } from "./canvas-types";
import { begin, step, navigationTokens, presentationKeys } from "./present";
import { BoardView } from "./board-view";
import { interactiveDocument } from "./frame";
import { StillImage } from "./poster.web";
import { LiveSlot } from "./recovery.web";

type Relay = (board: string, message: unknown) => ReturnType<typeof relayData>;
export function usePresentation(
  { hostId, workspaceId, fileKey, boards }: CanvasProps,
  at: number,
  style: CSSProperties,
) {
  const call = useRpc(boardData);
  const relay = useCallback<Relay>(
    (board, message) => relayData(message, { hostId, workspaceId, key: fileKey, board }, call),
    [hostId, workspaceId, fileKey, call],
  );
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
    presentation: show && <Presentation {...show} relay={relay} exit={() => setShow(undefined)} />,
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
  relay,
  exit,
}: {
  pages: Page[];
  start: number;
  relay: Relay;
  exit: () => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const [{ index, active }, move] = useReducer(step, begin(pages.length, start));
  const [visible, setVisible] = useState(true);
  const label = "Slide " + (index + 1) + " of " + pages.length;
  const page = pages[index];
  const slide = useMemo(() => display(page, move, relay), [page, move, relay]);
  const previous = index > 0;
  const next = index + 1 < pages.length;

  useLayoutEffect(() => {
    const element = surface.current!;
    let entered = false;
    const check = () => {
      if (document.fullscreenElement === element) entered = true;
      else if (entered) move("Escape");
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
  { id, width, height, html, error, mode }: Page,
  move: (key: string) => void,
  relay: Relay,
) {
  if (!html || error) return unavailable;
  if (mode !== "interactive")
    return <BoardView key={id} slide={{ width, height, html }} still={Still} />;
  const { script, receive } = navigation();
  const onMessage = (message: unknown, reply: (value: unknown) => void) => {
    void relay(id, message)?.then(reply);
    const key = receive(message);
    if (key) move(key);
  };
  return (
    <Session key={id}>
      <BoardView
        slide={{ width, height, html: interactiveDocument(script + dataBridge + html) }}
        onMessage={onMessage}
      />
    </Session>
  );
}

function Session({ children }: { children: React.ReactNode }) {
  const [failure, stop] = useState<string>();
  return failure ? (
    <div role="alert">Slide stopped. Go back and return to retry.</div>
  ) : (
    <LiveSlot stop={stop}>{children}</LiveSlot>
  );
}
