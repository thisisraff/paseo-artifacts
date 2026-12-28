import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Icon } from "@getpaseo/plugin/client/ui";
import { fromApp, type AppBlock } from "../shared/app-pins";
import type { ElementInfo } from "../shared/runtime-protocol";
import type { CanvasProps, Page } from "./canvas-types";
import { useFeedback } from "./feedback.web";
import { close, firstOpen, type Open } from "./pins";
import { isPopup, srOnly } from "./popover.web";
import type { Editing } from "./workspace";

const view = { x: 0, y: 0, zoom: 1 };
const info = (block: AppBlock): ElementInfo => ({ ...block, depth: 0, x: 0, y: 0, text: null, reason: "" });

// Pins on a running App. While commenting, the App keeps running but gets no clicks or keys.
export function useAppPins(
  props: CanvasProps,
  {
    page,
    run,
    live,
    root,
    stage,
    go,
  }: {
    page: Page;
    // Changes with every start of the App.
    run: string;
    // The App is running and in view.
    live: boolean;
    root: React.RefObject<HTMLDivElement | null>;
    stage: React.RefObject<HTMLDivElement | null>;
    go: (board: string, pin?: number) => void;
  },
) {
  const { initial, remember, pins, theme: { colors: c } } = props;
  const [state, update] = useState<Editing>(() => ({ comment: initial?.editing?.comment }));
  // A pin can be half written when Paseo closes this view.
  const [before] = useState(initial);
  useEffect(() => remember({ history: [], ...before, editing: { ...before?.editing, comment: state.comment } }), [remember, before, state.comment]);
  const [open, setOpen] = useState(() => firstOpen(props.openedPin, state.comment));
  const [wanted, setCommenting] = useState(false);
  const commenting = wanted && live;
  const [measured, setMeasured] = useState<{ run: string; blocks: AppBlock[] }>();
  const blocks = live && measured?.run === run ? measured.blocks : undefined;
  const [hovered, hover] = useState<string | null>(null);
  const [size, resize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => resize({ width, height }));
    observer.observe(stage.current!);
    return () => observer.disconnect();
  }, [stage]);

  const send = useRef<(message: unknown) => void>(undefined);
  const connect = useCallback((next: (message: unknown) => void) => void (send.current = next), []);
  const watching = !!pins.length || !!state.comment;
  useEffect(() => {
    if (live) send.current?.({ type: "app-inspect", commenting, watching });
    if (!commenting) hover(null);
  }, [live, run, commenting, watching]);

  function show(next?: Open) {
    setOpen(next);
    update((old) => ({ ...old, comment: close(next, old.comment, pins).comment }));
  }
  function focusOn(name: string) {
    const el = root.current?.querySelector<HTMLElement>(name) ?? root.current?.querySelector<HTMLElement>("[data-app-comment]");
    el?.focus({ preventScroll: true });
  }
  const feedback = useFeedback(props, {
    view,
    placed: [{ id: page.id, x: 0, y: 0, ...size }],
    geometry: blocks ? { [page.id]: blocks.map(info) } : {},
    // Only pins say what an Ask about an App is about.
    state: { ...state, target: undefined },
    update,
    saved: () => {},
    selected: page.id,
    open,
    show,
    pane: { ...size, titled: false, compact: size.width <= 560, app: true },
    reveal: (board, tip, element, pin) => {
      if (board !== page.id) go(board, pin);
      else if (tip && (tip.y < 0 || tip.y > size.height - 60 || tip.x < 0 || tip.x > size.width))
        send.current?.({ type: "app-reveal", element });
    },
    refocus: (name = "none") => {
      const el = document.activeElement;
      if (el === document.body || el?.closest("[data-art-popup]")) focusOn(name);
    },
  });
  const now = useRef({ open, show, commenting, start: feedback.startPin });
  now.current = { open, show, commenting, start: feedback.startPin };

  // Opened for a pin, so scroll to its part once the App draws it.
  const seeking = useRef(props.openedPin);
  useEffect(() => {
    if (open?.kind !== "pin" || open.pin !== seeking.current) return void (seeking.current = undefined);
    const element = pins.find((p) => p.pin === open.pin)?.element;
    if (!element || !blocks?.some((b) => b.element === element)) return;
    seeking.current = undefined;
    send.current?.({ type: "app-reveal", element });
  }, [open, blocks, pins]);

  // Close what is open when the person goes on elsewhere, also inside the App.
  const isOpen = !!open;
  useEffect(() => {
    if (!isOpen) return;
    const press = (e: Event) => {
      if (!(e.target instanceof Element && isPopup(e.target))) now.current.show();
    };
    const blur = () => {
      const el = document.activeElement;
      if (el?.tagName === "IFRAME" && root.current?.contains(el)) now.current.show();
    };
    document.addEventListener("pointerdown", press, true);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      window.removeEventListener("blur", blur);
    };
  }, [isOpen, root]);

  function leave() {
    if (!open) return setCommenting(false);
    const name = open.kind === "pin" ? `[data-art-pin="${open.pin}"]` : `[data-art-opener="${open.kind}"]`;
    focusOn(name);
    show();
  }
  const exit = useRef(leave);
  exit.current = leave;

  // An App can post at any rate, so only its latest positions in each frame are read.
  const latest = useRef<{ run: string; data: unknown }>(undefined);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  function receive(data: unknown) {
    const type = (data as { type?: unknown } | null)?.type;
    if (type === "app-blocks") {
      latest.current = { run, data };
      frame.current ||= requestAnimationFrame(() => {
        frame.current = 0;
        const message = fromApp.safeParse(latest.current!.data).data;
        if (message?.type === "app-blocks") setMeasured({ run: latest.current!.run, blocks: message.blocks });
      });
      return;
    }
    if (!now.current.commenting) return;
    if (type !== "app-hover" && type !== "app-pick" && type !== "app-exit") return;
    const message = fromApp.safeParse(data).data;
    if (message?.type === "app-hover") hover(message.element);
    if (message?.type === "app-exit") exit.current();
    if (message?.type !== "app-pick") return;
    const { element, u, v, seen } = message;
    if (element) now.current.start({ board: page.id, element, u, v, seen });
    else now.current.show();
  }

  const target = blocks?.find((b) => b.element === hovered);
  const box = feedback.focus ?? (commenting && !open ? target : undefined);
  const list = open?.kind === "list";
  const button: CSSProperties = {
    display: "flex", alignItems: "center", justifyContent: "center", gap: 5, flexShrink: 0, minHeight: 28, minWidth: 28,
    padding: "0 6px", border: 0, borderRadius: 7, font: "inherit", fontWeight: 550, color: c.foreground, whiteSpace: "nowrap",
  };
  return {
    connect,
    receive,
    keydown(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.nativeEvent.isComposing || !(open || commenting)) return;
      e.preventDefault();
      e.stopPropagation();
      leave();
    },
    tools: (
      <>
        <button
          data-app-comment
          aria-label="Comment"
          title={commenting ? "Use the App" : "Comment on a part of the App"}
          aria-pressed={commenting}
          disabled={!live}
          onClick={() => setCommenting(!commenting)}
          style={{ ...button, background: commenting ? c.surface2 : "transparent", opacity: live ? 1 : 0.4, cursor: live ? "pointer" : "default" }}
        >
          <Icon name="MessageCircle" size={15} color={commenting ? c.accent : c.foreground} />
          <span className="artifacts-app-wide">Comment</span>
        </button>
        <button
          data-art-opener="list"
          aria-label={"Pins, " + feedback.count}
          title="Pins"
          aria-haspopup="dialog"
          aria-expanded={list}
          onClick={() => (list ? leave() : show({ kind: "list" }))}
          style={{ ...button, background: list ? c.surface2 : "transparent", cursor: "pointer" }}
        >
          <Icon name="MapPin" size={15} color={c.foreground} />
          {feedback.count > 0 && feedback.count}
        </button>
        {feedback.ask}
      </>
    ),
    overlay: (
      <>
        {live && box && (
          <div style={{ position: "absolute", left: box.left, top: box.top, width: box.width, height: box.height, pointerEvents: "none", outline: "2px solid #3984ff", borderRadius: 2, zIndex: 3 }} />
        )}
        {live && feedback.markers}
        {commenting && !open && (
          <div
            role="status"
            style={{
              position: "absolute", left: "50%", bottom: 10, transform: "translateX(-50%)", zIndex: 4, pointerEvents: "none",
              padding: "5px 11px", borderRadius: 14, fontSize: 12, whiteSpace: "nowrap", color: c.surface0, background: c.foreground,
            }}
          >
            {blocks && !blocks.length ? "This App has no named parts. Ask the agent to add them." : "Click a part to pin it. Esc to use the App."}
          </div>
        )}
        {size.width > 0 && feedback.popups(false)}
        <span role="status" style={srOnly}>{feedback.announcement}</span>
      </>
    ),
  };
}
