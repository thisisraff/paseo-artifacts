import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useAgent, useComposers, useRpc, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { copyText, Icon } from "@getpaseo/plugin/client/ui";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { appReports, appSignal, type AppError } from "../shared/app-error";
import { appCrashed, appPage, openApp, readAppRuntime } from "../shared/app-runtime";
import { clearData } from "../shared/board-data";
import { prepareAsk } from "../shared/feedback";
import { appScreen, attachFailure, type Failure, type Stopped } from "./app-screen";
import { askProblem, focusAttached } from "./ask-failure";
import { BarMenu } from "./bar-menu.web";
import { inTurn } from "./board-data";
import { Canvas } from "./canvas.web";
import type { CanvasProps, Page } from "./canvas-types";
import { ChatOption } from "./document-ask.web";
import { address, Running, type Phase } from "./interactive.web";
import { useAppPins } from "./app-pins.web";
import { attachedError } from "./pin-sync";
import { StillImage, usePoster } from "./poster.web";
import { HoldLoad, LiveSlot } from "./recovery.web";
import { chatPane, placeChat, unsureChat, useAskChat } from "./workspace";

type Props = CanvasProps;

// Designs that hold an App. Their HTML screens, if any, keep the canvas.
export function Apps(props: Props) {
  const { boards, theme } = props;
  const [{ id: chosen, pin: openedPin }, set] = useState<{ id?: string; pin?: number }>({});
  const choose = (id: string, pin?: number) => set({ id, pin });
  const apps = boards.filter((b) => b.mode === "component");
  const others = boards.filter((b) => b.mode !== "component");
  const page = chosen === "" && others.length ? undefined : (apps.find((b) => b.id === chosen) ?? apps[0]);
  const c = theme.colors;
  const picker = (
    <>
      {props.picker}
      {boards.length > 1 && (
        <select
          aria-label="Screen"
          value={page?.id ?? ""}
          onChange={(e) => choose(e.target.value)}
          style={{
            font: "inherit", height: 28, minWidth: 64, maxWidth: 160, flexShrink: 1, borderRadius: 6,
            color: c.foreground, background: c.surface2, border: "1px solid " + c.border,
          }}
        >
          {apps.map((b) => (
            <option key={b.id} value={b.id}>{b.title ?? b.id}</option>
          ))}
          {!!others.length && <option value="">Canvas</option>}
        </select>
      )}
    </>
  );
  return page ? (
    <AppView {...props} key={page.id} page={page} picker={picker} openedPin={openedPin} go={(id, pin) => choose(apps.some((b) => b.id === id) ? id : "", pin)} />
  ) : (
    <Canvas {...props} boards={others} apps={apps} openApp={choose} openedPin={openedPin} picker={picker} />
  );
}

function AppView(props: Props & { page: Page; go: (board: string, pin?: number) => void }) {
  const { page, picker, status, theme, revision, hostId } = props;
  const c = theme.colors;
  const place = address(props, page);
  const { workspaceId, key, board } = place;
  const read = useRpc(openApp);
  const readRuntime = useRpc(readAppRuntime);
  const report = useRpc(appCrashed);
  const open = useQuery({
    queryKey: ["paseo-artifacts", hostId, "app", workspaceId, key, board, page.sourceRevision],
    queryFn: () => read({ workspaceId, key, board, sourceRevision: page.sourceRevision! }),
    // Keep the App on screen until its next version is here.
    placeholderData: keepPreviousData,
    gcTime: 0,
    retry: 1,
  });
  const opened = open.data;
  const runtime = useQuery({
    // One file for every App, and it never changes under its hash.
    queryKey: ["paseo-artifacts", hostId, "app-runtime", opened?.runtime],
    queryFn: () => readRuntime({ hash: opened!.runtime }),
    enabled: !!opened,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: 1,
  });

  const [phase, set] = useState<Phase>("starting");
  const [failure, fail] = useState<AppError>();
  const [empty, setEmpty] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [version, setVersion] = useState(opened?.revision);
  const [updated, setUpdated] = useState("");
  const [code, showCode] = useState(false);
  const [details, showDetails] = useState(false);
  const restart = useCallback(() => {
    setAttempt((n) => n + 1);
    set("starting");
    fail(undefined);
    setEmpty(false);
  }, []);
  if (opened && opened.revision !== version) {
    setUpdated(version ? "Updated" : "");
    setVersion(opened.revision);
    restart();
  }
  useEffect(() => {
    if (!updated) return;
    const timer = setTimeout(() => setUpdated(""), 2400);
    return () => clearTimeout(timer);
  }, [updated, version]);

  // Paseo leaves a tab mounted behind another. An App keeps its state there, but never starts there.
  const root = useRef<HTMLDivElement>(null);
  const run = version + ":" + attempt;
  const [shown, setShown] = useState(false);
  const [begun, begin] = useState("");
  if (shown && begun !== run) begin(run);
  // Another preview took over while this one was hidden, or it froze there.
  const seen = useRef(false);
  const paused = useRef(false);
  paused.current = phase === "stopped";
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      seen.current = entry.isIntersecting;
      setShown(entry.isIntersecting);
      if (!entry.isIntersecting || !paused.current) return;
      restart();
      setUpdated("Restarted");
    });
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, [restart]);

  // oxlint-disable-next-line react-hooks/exhaustive-deps -- Each run takes its own reports.
  const reports = useMemo(() => appReports(), [version, attempt]);
  // Only the current version. A refusal just leaves the still unmarked.
  function mark() {
    if (version && version === page.sourceRevision)
      void report({ workspaceId, key, board, sourceRevision: version }).catch(() => {});
  }
  function problem(next?: AppError) {
    if (!next) return;
    fail(next);
    if (next.kind === "crash") mark();
  }
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- Once per run that never started or froze.
  useEffect(() => void ((phase === "timeout" || phase === "hang") && mark()), [phase]);
  const crashed = failure?.kind === "crash";
  const playing = phase === "starting" || phase === "running";
  const screen = appScreen({
    page,
    opened,
    failure,
    stopped: playing ? undefined : (phase as Stopped),
    empty,
    now: open.dataUpdatedAt,
  });
  const unloaded = (!opened && open.isError) || runtime.isError;
  const program = opened?.code;
  const file = runtime.data;
  // Asked of the App alone, because React's own clipboardData looks like boardData.
  const remembers = !!program?.includes("useBoardData");
  const html = useMemo(() => (file && program ? appPage(file, program) : undefined), [file, program]);
  const wipe = useRpc(clearData);
  const [clearing, setClearing] = useState(false);
  const [asking, ask] = useState(false);
  const [unclear, setUnclear] = useState("");
  async function clear() {
    // Close the App first, or it could save its data again. Changes on their way go before this.
    setClearing(true);
    setUnclear("");
    const { error = "" } = await inTurn({ hostId, workspaceId, key }, () => wipe({ workspaceId, key })).catch(() => ({
      error: "Couldn’t clear the saved data. Check your connection, then try again.",
    }));
    setUnclear(error);
    if (!error) ask(false);
    setClearing(false);
    restart();
  }
  const live = !clearing && begun === run && html && (screen.stage === "app" || screen.stage === "dim");

  const stage = useRef<HTMLDivElement>(null);
  const pins = useAppPins(props, {
    page, run, root, stage, go: props.go,
    live: !!live && phase === "running" && !crashed && !code,
  });

  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  async function step(kind: "undo" | "redo") {
    setSaving(true);
    setNotice("");
    const result = await props
      .edit({ kind }, revision)
      .catch(() => ({ status: "failed", message: "Couldn’t save. Check your connection and retry." }));
    if (result.status !== "saved") setNotice(result.message);
    setSaving(false);
  }
  const [copied, setCopied] = useState("");
  const fix = useFix(props, page.id, screen.failure);

  const button: CSSProperties = {
    display: "flex", alignItems: "center", justifyContent: "center", gap: 5, flexShrink: 0,
    minHeight: 28, minWidth: 28, padding: "0 7px", border: 0, borderRadius: 7, cursor: "pointer",
    font: "inherit", fontWeight: 550, color: c.foreground, background: "transparent", whiteSpace: "nowrap",
  };
  const filled = { ...button, background: c.surface2, padding: "0 10px" };
  const copy = {
    key: "copy",
    label: "Copy code",
    icon: "Copy",
    press: () =>
      void copyText(page.source ?? "")
        .then(() => setCopied("Copied"), () => setCopied("Couldn’t copy"))
        .then(() => setTimeout(() => setCopied(""), 2000)),
  };
  const history = (kind: "undo" | "redo", agent: boolean) => {
    const label = (kind === "undo" ? "Undo" : "Redo") + (agent ? " revision" : "");
    const off = saving || !props[kind];
    return (
      <button aria-label={label} title={label} disabled={off} onClick={() => void step(kind)}
        style={{ ...button, opacity: off ? 0.4 : 1, cursor: off ? "default" : "pointer" }}>
        <Icon name={kind === "undo" ? "Undo2" : "Redo2"} size={15} color={c.foreground} />
      </button>
    );
  };
  // Status colors alone are too light to read as text.
  const danger = `color-mix(in srgb, ${c.statusDanger} 60%, ${c.foreground})`;
  const bar = { borderBottom: "1px solid " + c.border, padding: "6px 8px", boxSizing: "border-box" } as const;
  return (
    <div
      ref={root}
      className="artifacts-app"
      onKeyDown={pins.keydown}
      style={{
        display: "flex", flexDirection: "column", flex: 1, minHeight: 0, containerType: "inline-size",
        font: "13px -apple-system, BlinkMacSystemFont, sans-serif", color: c.foreground, background: c.surface0,
      }}
    >
      <style>{`
        .artifacts-app :is(button,select,pre):focus-visible {outline:2px solid ${c.accent};outline-offset:-2px}
        /* Paseo gives text elements its own font. */
        .artifacts-app pre * {font:inherit !important}
        .artifacts-app-bar > :is(select[aria-label="Artifact file"],[role="combobox"]) {
          width:min(36%,168px) !important;min-width:64px !important;height:28px !important;font-weight:500 !important}
        @container (max-width: 560px) {
          .artifacts-app-bar {gap:1px !important}
          .artifacts-app-bar > :is(select[aria-label="Artifact file"],[role="combobox"]) {width:30% !important}
        }
        /* Still read out, but Ask needs the room. */
        @container (max-width: 480px) {
          .artifacts-app-bar > button:not([data-filled]) {min-width:24px !important;padding:0 4px !important}
          .artifacts-app-status {position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
        }
      `}</style>
      <div className="artifacts-app-bar" style={{ ...bar, display: "flex", alignItems: "center", gap: 4, minHeight: 41, overflowX: "auto" }}>
        {picker}
        {code && (
          <button style={filled} onClick={() => showCode(false)}>
            <Icon name="ArrowLeft" size={15} color={c.foreground} />
            Back to App
          </button>
        )}
        <span role="status" className="artifacts-app-status" style={{ color: c.foregroundMuted, fontSize: 12, whiteSpace: "nowrap" }}>
          {updated || copied}
        </span>
        <span style={{ flex: 1 }} />
        {history("undo", props.undoAgent)}
        {history("redo", props.redoAgent)}
        {!code && pins.tools}
        <BarMenu
          label="Artifact actions"
          theme={theme}
          items={
            code
              ? [{ key: "app", label: "Show App", icon: "Play", press: () => showCode(false) }, copy]
              : [
                  { key: "code", label: "Show code", icon: "Code", press: () => showCode(true) },
                  { key: "restart", label: "Restart", icon: "RefreshCw", press: restart },
                  ...(remembers ? [{ key: "clear", label: "Clear saved data…", icon: "Trash2", press: () => { setUnclear(""); ask(true); } }] : []),
                ]
          }
        />
      </div>
      {asking && !code && (
        <div
          role="dialog"
          aria-label="Clear saved data?"
          onKeyDown={(e) => {
            if (e.key !== "Escape" || clearing) return;
            e.stopPropagation();
            ask(false);
          }}
          style={{ ...bar, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, padding: "9px 12px", background: c.surface1 }}
        >
          <div style={{ flex: "1 1 220px", minWidth: 0, lineHeight: 1.45 }}>
            <strong>Clear saved data?</strong>
            <div>
              Everything saved in {props.boards.length > 1 ? "this design’s screens" : "this App"} is deleted, such as items, ticks and scores. Undo can’t bring it back.
            </div>
            {unclear && <div role="alert" style={{ color: danger }}>{unclear}</div>}
          </div>
          <button autoFocus style={filled} disabled={clearing} onClick={() => ask(false)}>Cancel</button>
          <button style={{ ...filled, color: danger }} disabled={clearing} onClick={() => void clear()}>
            {clearing ? "Clearing…" : "Clear saved data"}
          </button>
        </div>
      )}
      {(screen.banner || unloaded) && (
        <div style={{ ...bar, padding: "9px 12px", background: `color-mix(in srgb, ${c.statusDanger} 12%, ${c.surface0})` }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 8 }}>
            <div role="alert" style={{ flex: "1 1 220px", minWidth: 0, lineHeight: 1.45, overflowWrap: "anywhere" }}>
              <strong style={{ color: danger }}>{screen.banner?.title ?? "Couldn’t load the App"}</strong>
              <div>{screen.banner?.text ?? "Check your connection, then retry."}</div>
            </div>
            {screen.banner ? (
              <>
                <button style={filled} aria-expanded={details} onClick={() => showDetails(!details)}>Details</button>
                <button style={filled} onClick={restart}>Restart</button>
                <button
                  disabled={fix.busy}
                  onClick={() => void fix.start()}
                  style={{
                    ...filled, background: c.accent, color: c.accentForeground,
                    opacity: fix.busy ? 0.6 : 1, cursor: fix.busy ? "default" : "pointer",
                  }}
                >
                  {fix.label}
                </button>
              </>
            ) : (
              <button style={filled} onClick={() => void (opened ? runtime : open).refetch()}>Retry</button>
            )}
          </div>
          {details && screen.banner && (
            <pre tabIndex={0} aria-label="Error details" style={{ margin: "8px 0 0", maxHeight: 180, overflow: "auto", font: "12px ui-monospace, Menlo, monospace", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {screen.banner.details}
            </pre>
          )}
          {fix.message && (
            <div role="status" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 8 }}>
              {fix.message}
              {fix.choosing && !!fix.agents.length && (
                <select
                  aria-label="Chat"
                  value=""
                  onChange={(e) => fix.choose(e.target.value)}
                  style={{ font: "inherit", minHeight: 28, maxWidth: "100%", borderRadius: 7, color: c.foreground, background: c.surface2, border: "1px solid " + c.border }}
                >
                  <option value="">Choose a chat…</option>
                  {fix.agents.map((a) => <ChatOption key={a.id} id={a.id} />)}
                </select>
              )}
            </div>
          )}
        </div>
      )}
      {(screen.note || notice) && (
        <div role={notice ? "alert" : "status"} style={{ ...bar, padding: "5px 12px", background: c.surface1, color: notice ? danger : c.foregroundMuted }}>
          {notice || screen.note}
        </div>
      )}
      <div ref={stage} style={{ position: "relative", display: "flex", flex: 1, minHeight: 0, overflow: "hidden", background: c.surface1 }}>
        {screen.stage === "still" ? (
          <LastStill place={place} colors={c} failed={!!screen.banner} />
        ) : live ? (
          // The App keeps running behind Code.
          <div
            inert={code}
            style={{
              display: "flex", position: "relative", flex: 1, minWidth: 0, minHeight: 0, flexDirection: "column",
              visibility: code ? "hidden" : undefined, background: "#fff",
              ...(crashed ? { opacity: 0.45, pointerEvents: "none" } : {}),
            }}
          >
            <LiveSlot stop={set} key={run}>
              <HoldLoad>
                {(ready) => (
                  <Running
                    page={{ ...page, html, sourceRevision: version }}
                    address={place}
                    theme={theme}
                    phase={crashed ? "script" : phase}
                    set={set}
                    ready={ready}
                    app={{
                      remembers,
                      connect: pins.connect,
                      message: (data) => {
                        pins.receive(data);
                        const signal = appSignal(data);
                        if (signal === "app-empty" || signal === "app-drawn") setEmpty(signal === "app-empty");
                        problem(reports.receive(data));
                      },
                      script: (text) => problem(reports.script(text)),
                      // Nobody watches a hidden one, so it only starts again when it's back.
                      hung: () => set(seen.current ? "hang" : "stopped"),
                    }}
                  />
                )}
              </HoldLoad>
            </LiveSlot>
          </div>
        ) : !unloaded && (
          <span role="status" style={{ margin: "auto", color: c.foregroundMuted }}>Loading App…</span>
        )}
        {!code && pins.overlay}
        {code && <Code source={page.source ?? ""} line={screen.line} colors={c} danger={danger} />}
      </div>
      {status}
    </div>
  );
}

type Colors = CanvasProps["theme"]["colors"];
function LastStill({ place, colors: c, failed }: { place: ReturnType<typeof address>; colors: Colors; failed: boolean }) {
  const { data, isPending } = usePoster(place);
  if (isPending) return null;
  const empty = (
    <div style={{ margin: "auto", padding: 30, textAlign: "center", color: c.foregroundMuted, lineHeight: 1.5 }}>
      <strong style={{ color: c.foreground }}>Nothing to show yet</strong>
      {failed && (
        <div>
          The App failed before it drew anything.
          <br />
          Use <b>Fix with agent</b> above, or choose <b>Show code</b> in the ⋯ menu.
        </div>
      )}
    </div>
  );
  if (!data?.html) return empty;
  return (
    <div aria-label="Last working version" role="img" style={{ flex: 1, minWidth: 0, opacity: 0.45 }}>
      <StillImage height="100%" capture={{ ...data, needsFix: undefined }}>{empty}</StillImage>
    </div>
  );
}

function Code({ source, line, colors: c, danger }: { source: string; line?: number; colors: Colors; danger: string }) {
  const marked = useRef<HTMLElement>(null);
  // Newer browsers return a promise here, which React would call as the cleanup.
  useEffect(() => void marked.current?.scrollIntoView({ block: "center" }), [line]);
  return (
    <pre
      tabIndex={0}
      aria-label="App code, read only"
      style={{
        position: "absolute", inset: 0, margin: 0, padding: "12px 0", overflow: "auto", tabSize: 2,
        font: "12px/1.6 ui-monospace, Menlo, monospace", color: c.foreground, background: c.surface0,
      }}
    >
      <code style={{ display: "block", width: "max-content", minWidth: "100%" }}>
        {source.split("\n").map((text, i) => {
          const bad = i + 1 === line;
          return (
            <span
              key={i}
              ref={bad ? marked : undefined}
              style={{
                display: "block", paddingRight: 16,
                background: bad ? `color-mix(in srgb, ${c.statusDanger} 15%, transparent)` : undefined,
              }}
            >
              <span aria-hidden style={{ display: "inline-block", width: 44, paddingRight: 12, textAlign: "right", userSelect: "none", color: bad ? danger : c.foregroundMuted }}>
                {i + 1}
              </span>
              {text + "\n"}
            </span>
          );
        })}
      </code>
    </pre>
  );
}

// Attaches the error to the artifact's chat, like Ask. The person sends it.
function useFix(props: Props, board: string, failure?: Failure) {
  const { owner, replacement, chooseReplacement, workspaceId, fileKey: key, revision } = props;
  const { agents, agentId, unsure } = useAskChat(workspaceId, replacement || owner);
  const [composer] = useComposers({ agentId: agentId ?? "" });
  const live = useRef<typeof composer | undefined>(composer);
  live.current = composer;
  const layout = useWorkspaceLayout(workspaceId);
  const prepare = useRpc(prepareAsk);
  const [pending, setPending] = useState(false);
  const [message, tell] = useState("");
  const [choosing, setChoosing] = useState(false);

  // Paseo doesn't report a send. The attachment leaves the chat box and the chat starts working.
  const held = !!attachedError(key, composer, board);
  const running = useAgent(agentId ?? "", (a) => a.status === "running") ?? false;
  const [left, setLeft] = useState<string>();
  useEffect(() => {
    if (held) {
      setLeft(agentId);
      return;
    }
    if (running) return () => setLeft(undefined);
    // Removed instead of sent.
    const timer = setTimeout(() => setLeft(undefined), 5000);
    return () => clearTimeout(timer);
  }, [held, running, agentId]);
  const fixing = !held && running && !!left && left === agentId;

  async function start() {
    tell("");
    setChoosing(false);
    if (!failure) return;
    if (!agentId || !composer) {
      tell(unsure ? unsureChat.title + " " + unsureChat.detail : agents.length ? "Which chat should fix it?" : "Start a chat in this workspace, then choose Fix with agent.");
      setChoosing(true);
      return;
    }
    if (composer.attachments.some((a) => a.item.url.startsWith("paseo-artifacts://"))) {
      tell("The chat already holds an artifact. Send it or remove it there, then choose Fix with agent.");
      return;
    }
    setPending(true);
    try {
      await attachFailure(() => live.current, () => prepare({ workspaceId, key, agentId, revision, failure }));
      if (replacement || agentId !== owner) {
        const tab = chatPane(layout.get().tabs);
        if (tab) layout.focus(tab);
      }
      if (await focusAttached(composer)) placeChat(layout, agentId);
    } catch (error) {
      const { title, detail, choose } = askProblem(error, 0);
      tell(title + " " + detail.replace(/\bAsk again\b/, "choose Fix with agent again"));
      setChoosing(!!choose);
    } finally {
      setPending(false);
    }
  }
  return {
    agents,
    start,
    message,
    choosing,
    choose(id: string) {
      if (!id) return;
      chooseReplacement(id);
      setChoosing(false);
      tell("Chat selected. Choose Fix with agent again.");
    },
    busy: pending || held || fixing,
    label: held ? "Attached · press Send" : fixing ? "Fixing…" : "Fix with agent",
  };
}
