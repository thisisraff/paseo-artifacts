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
import { useRpc } from "@getpaseo/plugin/client";
import { appSignal } from "../shared/app-error";
import { savePoster } from "../shared/poster";
import { LiveSlot } from "./recovery.web";

import {
  interactiveDocument,
  playbackPhase,
  phaseAfterCheck,
  startupMessage,
  takeSnapshot,
} from "./frame";
import type { CanvasProps, Page, PosterRef } from "./canvas-types";

const closed = { resourceDomains: [], connectDomains: [] };
const startLimit = 6000;
// A running App is asked for a sign of life every second. It is stopped after leaving four
// questions unanswered, so it may always work for 4 seconds.
const beat = 1000;
const unansweredLimit = 4;
type Theme = CanvasProps["theme"];
type PreviewProps = {
  page: Page;
  address: PosterRef;
  theme: Theme;
  exit?: () => void;
  // An App reports its own start and errors, and an error in a click handler doesn't end the run.
  app?: { message: (data: unknown) => void; script: (message: string) => void; hung: () => void };
};
export type Phase =
  | "checking"
  | "starting"
  | "running"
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
  navigation: "Navigation detected. A request may have left the preview.",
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

    set("starting");
    restart((n) => (stopped || next ? 0 : n + 1));
  };
  const playing = phase === "starting" || phase === "running";
  const stop = useCallback(() => set("stopped"), []);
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
    return { start, stop, stopped, playing: false };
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
        <button aria-label="Stop" title="Stop" style={actionStyle} onClick={exit ?? stop}>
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
          Use trusted code and sample data only. Self-navigation via location.* or a script-added
          meta refresh can send one GET before Paseo reports it. The public SDK has no known way to
          block it. Switching boards or updating the running source discards in-preview changes.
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
        <Running page={page} address={ref} phase={phase} set={set} theme={theme} exit={exit} />
      </LiveSlot>
    </div>
  );
  return { start, stop, checked, playing, content, toolbar, inline };
}

export function Running({
  page,
  app,
  address,
  exit,
  theme,
  phase,
  set,
}: PreviewProps & { phase: Phase; set: React.Dispatch<React.SetStateAction<Phase>> }) {
  const c = theme.colors;
  const [started] = useState(() => performance.now());
  const [instance] = useState(() => crypto.randomUUID());
  const [exitKey] = useState(() => (exit ? crypto.randomUUID() : undefined));
  const [receive] = useState(() => takeSnapshot(instance));
  const save = useRpc(savePoster);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // oxlint-disable react-hooks/exhaustive-deps -- The parent passes its stable useState setter. Only phase changes restart the startup deadline.
  useEffect(() => {
    if (phase !== "starting") return;
    const timer = setTimeout(
      () => set((current) => (current === "starting" ? "timeout" : current)),
      startLimit,
    );
    return () => clearTimeout(timer);
  }, [phase]);
  // oxlint-enable react-hooks/exhaustive-deps
  // Previews share a process, so a frozen App would block every other one, also from a hidden tab.
  const frame = useRef<HtmlFrameHandle>(null);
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
      frame.current?.postMessage({ type: "app-ping" });
      // Not an interval, which would shorten the next wait after a late one.
      timer = setTimeout(ask, beat);
    };
    ask();
    return () => clearTimeout(timer);
  }, [watched]);
  const run = () =>
    set((current) =>
      current !== "starting"
        ? current
        : performance.now() - started >= startLimit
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

      <HtmlFrame
        ref={frame}
        testID="interactive-preview"
        html={interactiveDocument(page.html!, instance, exitKey)}
        onMessage={(message) => {
          if (mounted.current && exitKey && message === exitKey) return exit?.();
          if (mounted.current && app) {
            unanswered.current = 0;
            if (appSignal(message) === "app-started") run();
            app.message(message);
          }
          const data = receive(message, mounted.current && phase === "running");
          // Keep the last still when an App drew nothing.
          if (!data || (app && data.html.includes('<div id="root"></div>'))) return;
          const { workspaceId, key, board } = address;
          // Invalid or late captures leave the last valid still in place.
          void save({
            workspaceId,
            key,
            board,
            sourceRevision: page.sourceRevision!,
            ...data,
          }).catch(() => {});
        }}
        csp={closed}
        fill
        // An App's frame loads before React renders, so a loop there would pass for a start.
        onLoad={app ? undefined : run}
        onError={({ type, message }) => {
          if (mounted.current && type === "script" && app) return app.script(message);
          if (mounted.current && type !== "message") set(type);
        }}
      />
    </>
  );
}
