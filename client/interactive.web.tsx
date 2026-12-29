import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
  type ReactNode,
  type CSSProperties,
} from "react";
import { HtmlFrame, Icon, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { appSignal } from "../shared/app-error";
import { readsData } from "./board-data";
import { dataBridge, useLiveBoard } from "./live-board.web";
import { HoldLoad, LiveSlot } from "./recovery.web";

import { useImages } from "./images";
import {
  contained,
  interactiveDocument,
  leftMessage,
  playbackPhase,
  phaseAfterCheck,
  startupMessage,
} from "./frame";
import { hint } from "./popover.web";
import type { CanvasProps, Page, PosterRef } from "./canvas-types";

const closed = { resourceDomains: [], connectDomains: [] };
const startLimit = 6000;
// A running App is asked for a sign of life every second. It is stopped after leaving four
// questions unanswered, so it may always work for 4 seconds.
const beat = 1000;
const unansweredLimit = 4;
// An App keeps its last still when it drew nothing.
const drewNothing = (message: unknown) =>
  String((message as { html?: unknown } | null)?.html).includes('<div id="root"></div>');
type Theme = CanvasProps["theme"];
type PreviewProps = {
  page: Page;
  address: PosterRef;
  theme: Theme;
  exit?: () => void;
  // An App reports its own start and errors, and an error in a click handler doesn't end the run.
  app?: { remembers: boolean; connect?: (send: (message: unknown) => void) => void; message: (data: unknown) => void; script: (message: string) => void; hung: () => void };
};
export type Phase =
  | "checking"
  | "starting"
  | "running"
  | "stopping"
  | "stopped"
  | "timeout"
  | "hang"
  | "script"
  | "navigation"
  | "load"
  | "csp";
const reasons = {
  hang: "Preview stopped responding.",
  script: "A script failed. Check the saved source.",
  navigation: "Navigation detected. The board tried to open another page, so it was stopped.",
  load: "Preview failed to load.",
  csp: "Preview blocked by the frame policy.",
};
export function address(props: CanvasProps, page: Page) {
  return {
    workspaceId: props.workspaceId,
    hostId: props.hostId,
    key: props.fileKey,
    board: page.id,
  };
}

// Keep host controls outside the scaled canvas. Only content is mounted in the board.
export function usePlayback(
  props: CanvasProps,
  page?: Page,
  tools?: ReactNode,
  zoom = 1,
  exit?: () => void,
  compact = false,
) {
  const theme = props.theme;
  const c = theme.colors;
  const [info, showInfo] = useState(false);
  const id = page?.id;
  const revision = page?.sourceRevision;
  const preview = !!exit;
  const [session, switchSession] = useState({ id, revision, preview });
  const [attempt, restart] = useState(0);
  const [phase, set] = useState<Phase>(() => playbackPhase(preview, false));
  const [updated, setUpdated] = useState(false);
  if (session.id !== id || session.revision !== revision || session.preview !== preview) {
    setUpdated(!!id && session.id === id && session.revision !== revision);
    switchSession({ id, revision, preview });
    restart(0);
    // Undo/Redo can restore a cached source. Preserve a live session only on
    // the same board, never on a focus change or after a deliberate Stop.
    const continuing = session.id === id && (phase === "running" || phase === "starting");
    set(playbackPhase(preview, session.preview, continuing));
    showInfo(false);
  }
  useEffect(() => {
    if (!updated) return;
    const timer = setTimeout(() => setUpdated(false), 2400);
    return () => clearTimeout(timer);
  }, [updated, revision]);
  const stopped = phase === "stopped" || phase === "checking";
  const checked =
    phase === "checking"
      ? (hasStill: boolean) => set((old) => phaseAfterCheck(old, hasStill))
      : undefined;
  const start = (next?: Page) => {
    if (next) {
      switchSession({ id: next.id, revision: next.sourceRevision, preview });
      setUpdated(false);
      showInfo(false);
    }

    leaving.current = undefined;
    set("starting");
    restart((n) => (stopped || next ? 0 : n + 1));
  };
  const playing = phase === "starting" || phase === "running" || phase === "stopping";
  // Let a change that was just made reach the saved data and the still. A second Stop doesn't wait.
  const stop = useCallback(
    (press = true) =>
      set((old) => (old === "running" || (old === "stopping" && !press) ? "stopping" : "stopped")),
    [],
  );
  // The same wait on the way out of Preview. A second press leaves at once.
  const leaving = useRef<() => void>(undefined);
  const leave = (go: () => void, press = true) => {
    const wait = preview && (phase === "running" || (phase === "stopping" && !press));
    leaving.current = wait ? go : undefined;
    if (wait) set("stopping");
    else go();
  };
  // Also leave when the page fails or is updated during the wait.
  useLayoutEffect(() => {
    if (phase === "stopping") return;
    const go = leaving.current;
    leaving.current = undefined;
    go?.();
  }, [phase]);
  const button: CSSProperties = {
    background: c.surface2,
    color: c.foreground,
    padding: "6px 9px",
    font: "inherit",
    fontWeight: 550,
    flexShrink: 0,
    minHeight: 30,
    minWidth: 30,
    border: 0,
    borderRadius: 7,
    cursor: "pointer",
  };
  if (!page || !page.html || !revision || page.error)
    return { start, stop, leave, stopped, playing: false };
  const small = compact && playing;
  const actionStyle = small
    ? { ...button, display: "grid", placeItems: "center", minWidth: 26, minHeight: 26, padding: 4 }
    : button;
  const actions = (
    <>
      {updated && (
        <span role="status" style={{ color: c.foregroundMuted, fontSize: 12 }}>
          Updated
        </span>
      )}
      <button
        aria-label="Preview information"
        aria-expanded={info}
        title="Preview information"
        style={{
          ...button,
          padding: 4,
          minWidth: 24,
          minHeight: 26,
          display: "flex",
          alignItems: "center",
          background: "transparent",
        }}
        onClick={() => showInfo(!info)}
      >
        <Icon name="Info" color={c.foregroundMuted} size={16} />
      </button>
      {!stopped && (
        <button aria-label="Restart" title="Restart" style={actionStyle} onClick={() => start()}>
          {small ? <Icon name="RefreshCw" size={15} color={c.foreground} /> : "Restart"}
        </button>
      )}
      {playing ? (
        <button aria-label="Stop" title="Stop" style={actionStyle} onClick={exit ?? (() => stop())}>
          {small ? <Icon name="Square" size={14} color={c.foreground} /> : "Stop"}
        </button>
      ) : (
        <button style={{ ...button, padding: "4px 7px", minHeight: 28 }} onClick={() => start()}>
          {stopped ? "Run" : "Retry"}
        </button>
      )}
    </>
  );
  const inline = !preview && (stopped || (playing && props.boards.length === 1)) ? actions : null;
  const toolbar = (!inline || info) && (
    <div
      style={{
        font: "13px -apple-system,BlinkMacSystemFont,sans-serif",
        color: c.foreground,
        background: c.surface0,
        borderBottom: "1px solid " + c.border,
      }}
    >
      {!inline && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 5,
            padding: "6px 8px",
            overflowX: "auto",
          }}
        >
          {(playing || preview) && tools ? (
            tools
          ) : (
            <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {page.title ?? page.id}
            </strong>
          )}
          <span style={{ flex: 1 }} />
          {actions}
        </div>
      )}
      {info && (
        <div style={{ padding: "8px 12px", lineHeight: 1.5, background: c.surface1 }}>
          Use trusted code and sample data only. The preview blocks network requests, WebRTC and
          opening another page. Trying to open one can still make the browser look up and connect
          to that address, without sending a request. Switching boards or updating the running
          source discards changes the page hasn’t saved.
        </div>
      )}
      {!playing && !stopped && (
        <div role="alert" style={{ padding: "6px 12px", background: c.surface1 }}>
          {phase === "timeout" ? startupMessage(attempt) : reasons[phase]}
        </div>
      )}
    </div>
  );
  const ref = address(props, page);
  const content = playing && (
    <div
      style={{
        display: "flex",
        position: "relative",
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        flexDirection: "column",
        pointerEvents: "auto",
        background: c.surface0,
        color: c.foreground,
      }}
    >
      <LiveSlot zoom={zoom} stop={set} key={JSON.stringify([id, revision, attempt, preview])}>
        <HoldLoad>
          {(ready) => (
            <Running {...{ page, address: ref, phase, set, theme, exit, ready }} />
          )}
        </HoldLoad>
      </LiveSlot>
    </div>
  );
  return { start, stop, leave, checked, playing, content, toolbar, inline };
}

export function Running({
  page,
  app,
  address,
  exit,
  theme,
  phase,
  set,
  ready,
}: PreviewProps & {
  phase: Phase;
  set: React.Dispatch<React.SetStateAction<Phase>>;
  ready: () => void;
}) {
  const c = theme.colors;
  const [exitKey] = useState(() => (exit ? crypto.randomUUID() : undefined));
  const open = useLiveBoard(address);
  const [live] = useState(() => open(page, app?.remembers));
  const frame = useRef<HtmlFrameHandle>(null);
  const html = useImages(page.html!);
  // The start limit is for the page itself, so it runs from when its pictures are here.
  const loaded = html !== undefined;
  const started = useRef(Infinity);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // oxlint-disable react-hooks/exhaustive-deps -- The parent passes its stable useState setter. Only phase changes and loaded pictures restart the startup deadline.
  useEffect(() => {
    if (phase !== "starting" || !loaded) return;
    started.current = performance.now();
    const timer = setTimeout(
      () => set((current) => (current === "starting" ? "timeout" : current)),
      startLimit,
    );
    return () => clearTimeout(timer);
  }, [phase, loaded]);
  useLayoutEffect(() => {
    if (phase !== "stopping") return;
    void live.settled().then(() => set((current) => (current === "stopping" && mounted.current ? "stopped" : current)));
  }, [phase]);
  // oxlint-enable react-hooks/exhaustive-deps
  // The one way to the page. The shell passes it on to the frame inside, and nothing from the page back to it.
  const send = useCallback((message: unknown) => frame.current?.postMessage(message), []);
  const connect = app?.connect;
  useLayoutEffect(() => connect?.(send), [connect, send]);
  // Previews share a process, so a frozen App would block every other one, also from a hidden tab.
  const unanswered = useRef(0);
  const hung = useRef(app?.hung);
  hung.current = app?.hung;
  const watched = !!app && (phase === "running" || phase === "script");
  useEffect(() => {
    if (!watched) return;
    unanswered.current = 0;
    let last = performance.now();
    let timer: ReturnType<typeof setTimeout>;
    const ask = () => {
      const now = performance.now();
      // This page was held up itself, such as after sleep, so answers may be waiting too.
      // A hidden browser tab runs this every 2 seconds at worst until it is throttled further.
      if (now - last > 2 * beat + 500) unanswered.current = 0;
      last = now;
      if (unanswered.current === unansweredLimit) return hung.current?.();
      unanswered.current++;
      send({ type: "app-ping" });
      // Not an interval, which would shorten the next wait after a late one.
      timer = setTimeout(ask, beat);
    };
    ask();
    return () => clearTimeout(timer);
  }, [watched, send]);
  // An App looks empty until its saved data is here. Usually that's too short to mention.
  const reads = useRef(0);
  const [reading, setReading] = useState(false);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!reading) return setSlow(false);
    const timer = setTimeout(() => setSlow(true), 400);
    return () => clearTimeout(timer);
  }, [reading]);
  const read = (step: 1 | -1) => {
    reads.current += step;
    if (mounted.current) setReading(reads.current > 0);
  };
  const run = () =>
    set((current) =>
      current !== "starting"
        ? current
        : performance.now() - started.current >= startLimit
          ? "timeout"
          : "running",
    );
  return (
    <>
      {phase === "starting" && (
        <div
          role="status"
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 1,
            background: c.surface0,
            display: "grid",
            placeItems: "center",
          }}
        >
          Starting preview…
        </div>
      )}
      {slow && (
        <div role="status" style={{ ...hint(c), top: 10 }}>Loading saved data…</div>
      )}
      {phase === "stopping" && <div style={{ position: "absolute", inset: 0, zIndex: 1 }} />}

      {html !== undefined && <HtmlFrame
        ref={frame}
        testID="interactive-preview"
        html={contained(interactiveDocument((app && !app.remembers ? "" : dataBridge) + html, live.instance, exitKey))}
        onMessage={(message) => {
          if (mounted.current && exitKey && message === exitKey) return exit?.();
          if (!mounted.current) return;
          if (message === leftMessage) return set("navigation");
          if (app) {
            unanswered.current = 0;
            if (appSignal(message) === "app-started") run();
            app.message(message);
            if (drewNothing(message)) return;
          }
          const waits = !!app && readsData(message);
          if (waits) read(1);
          live.receive(message, phase === "running" || phase === "stopping", (reply) => {
            if (waits) read(-1);
            send(reply);
          });
        }}
        csp={closed}
        fill
        // An App's frame loads before React renders, so a loop there would pass for a start.
        onLoad={() => {
          ready();
          if (!app) run();
        }}
        onError={({ type, message }) => {
          if (!mounted.current || type === "message") return;
          if (type === "script" && app) return app.script(message);
          // The page can't navigate this frame. Paseo also says so when a page starts too slowly.
          set(type === "navigation" ? "timeout" : type);
        }}
      />}
    </>
  );
}
