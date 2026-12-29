import { askProblem, focusAttached } from "./ask-failure";
import { attachedDesign, attachedError, createPinSync, pinChange } from "./pin-sync";
import { elementLabel } from "./element-label";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, type CSSProperties, type Dispatch, type SetStateAction } from "react";
import { chatPane, placeChat, unsureChat, useAskChat } from "./workspace";
import {
  useWorkspaceLayout,
  useAgent,
  useComposers,
  useRpc,
} from "@getpaseo/plugin/client";
import { feedback, prepareAsk, source, type FeedbackAction } from "../shared/feedback";
import type { CanvasProps } from "./canvas-types";
import { resolveTarget, type ElementInfo } from "../shared/runtime-protocol";
import type { Editing } from "./workspace";
import { markerTip, type View, type Placed } from "./layout";
import { MARKER, place, type Rect } from "./placement";
import { askLabel, leave, listPins, pinStatus, summary, type AskMessage, type Open } from "./pins";
import { Anchored, IconButton, popup, styles, type Colors } from "./popover.web";
import { usePinsLeft } from "./pins-left";

type CanvasPin = CanvasProps["pins"][number];
type Gone = boolean | "hidden";
// An App fills the pane and has its Pins button in the bar above.
export type Pane = { width: number; height: number; titled: boolean; compact: boolean; app?: boolean };

// The first geometry message can arrive before layout and fonts settle.
// Hide a transient miss, never delay a positive match or a broken file.
function useSettled(misses: string) {
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSettled(misses), 500);
    return () => clearTimeout(timer);
  }, [misses]);
  return settled.split(" ");
}

function Choice({ id, checked, onChange }: { id: string; checked: boolean; onChange: () => void }) {
  const title = useAgent(id, (a) => a.title || a.provider);
  return (
    <label style={{ display: "flex", gap: 7, alignItems: "center", padding: "4px 2px", cursor: "pointer" }}>
      <input type="radio" name="artifacts-chat" checked={checked} onChange={onChange} style={{ margin: 0 }} />
      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {title}
      </span>
      <span style={{ opacity: 0.65, fontSize: 12 }}>{id.slice(-8)}</span>
    </label>
  );
}

// Its shape carries the state in the list, on the card and on the canvas.
function badge(c: Colors, pin: CanvasPin | undefined, removed: Gone): CSSProperties {
  const { tone } = pin ? pinStatus(pin, removed) : { tone: "send" };
  const outline = tone === "agent" ? c.accent : tone === "danger" ? c.statusDanger : undefined;
  return {
    boxSizing: "border-box",
    display: "grid",
    placeItems: "center",
    flex: "none",
    borderRadius: "50% 3px 50% 50%",
    font: "700 11px -apple-system, BlinkMacSystemFont, sans-serif",
    border: outline ? "1.5px solid " + outline : tone === "done" ? "1px solid " + c.border : 0,
    background: outline || tone === "done" ? c.surface0 : c.accent,
    color: outline ?? (tone === "done" ? c.foreground : c.accentForeground),
  };
}
const focusInside = (el: HTMLElement | null) => {
  if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
};
const glyph = (c: Colors, pin: CanvasPin) =>
  pin.undone ? (
    <Icon name="Undo2" size={13} color={c.foreground} />
  ) : pin.noChange ? (
    "–"
  ) : pin.resolution ? (
    "✓"
  ) : (
    pin.pin
  );

function Status({ pin, removed, colors: c }: { pin: CanvasPin; removed: Gone; colors: Colors }) {
  const { label, tone } = pinStatus(pin, removed);
  const tint = tone === "check" ? c.statusWarning : tone === "danger" ? c.statusDanger : undefined;
  return (
    <span
      style={{
        flex: "none",
        fontSize: 11,
        fontWeight: 600,
        borderRadius: 9,
        padding: "1px 7px",
        whiteSpace: "nowrap",
        background: tint ? `color-mix(in srgb, ${tint} 15%, transparent)` : c.surface2,
        // Status colours alone are too light to read at this size.
        color: tint ? `color-mix(in srgb, ${tint} 60%, ${c.foreground})` : c.foregroundMuted,
      }}
    >
      {label}
    </span>
  );
}

export function useFeedback(
  props: CanvasProps,
  {
    view,
    placed,
    geometry,
    state,
    update,
    saved,
    selected,
    open,
    show,
    pane,
    reveal,
    refocus,
  }: {
    view: View;
    placed: Placed[];
    geometry: Record<string, ElementInfo[]>;
    state: Editing;
    update: Dispatch<SetStateAction<Editing>>;
    saved: (revision: string) => void;
    selected?: string;
    open: Open | undefined;
    show: (next?: Open) => void;
    pane: Pane;
    reveal: (board: string, tip?: { x: number; y: number }, element?: string, pin?: number) => void;
    refocus: (name?: string) => void;
  },
) {
  const {
    owner,
    replacement = "",
    chooseReplacement,
    workspaceId,
    fileKey: key,
    pins: savedPins,
    boards,
    revision,
    theme: { colors: c },
  } = props;
  const ui = styles(c);
  const layout = useWorkspaceLayout(workspaceId);
  const { target, pending, comment } = state;
  const post = useRpc(feedback),
    prepare = useRpc(prepareAsk);
  const [busy, setBusy] = useState(false);
  const [unfolded, setUnfolded] = useState(false);
  const { agents, agentId, unsure } = useAskChat(workspaceId, replacement || owner);
  const [composer] = useComposers({ agentId: agentId ?? "" });
  const live = useRef<typeof composer | undefined>(composer);
  live.current = composer;
  useEffect(() => () => void (live.current = undefined), []);
  const [sync] = useState(createPinSync);
  const [syncing, setSyncing] = useState(0);
  const now = useRef(open);
  now.current = open;

  const board = boards.length === 1 ? boards[0] : boards.find((b) => b.id === selected);
  const interactive = !target && board?.mode === "interactive" ? board : undefined;
  const measured = (id: string) => geometry[id] && boards.find((b) => b.id === id)?.mode === "interactive";
  // An App shows only some of its blocks, so the source decides which ones are gone.
  const isApp = (id: string) => boards.find((b) => b.id === id)?.mode === "component";
  const misses = savedPins.filter(
    (p) => (measured(p.board) || (isApp(p.board) && geometry[p.board])) && !resolveTarget(geometry[p.board], p),
  );
  const settled = useSettled(
    misses
      .filter((p) => !boards.find((b) => b.id === p.board)?.error)
      .map((p) => p.pin)
      .join(" "),
  );
  const removed = (p: CanvasPin): Gone =>
    isApp(p.board)
      ? p.missing || (misses.includes(p) && settled.includes(String(p.pin)) && "hidden")
      : !measured(p.board)
      ? p.missing
      : misses.includes(p) &&
        (settled.includes(String(p.pin)) || !!boards.find((b) => b.id === p.board)?.error);
  const pins = [...savedPins].sort((a, b) => a.pin - b.pin);
  const waiting = pins.filter((p) => !p.sent).length;

  // The SDK doesn't report a send. The attachment leaves the composer and the chat starts working.
  const held = !!attachedDesign(key, composer);
  const running = useAgent(agentId ?? "", (a) => a.status === "running") ?? false;
  const [left, setLeft] = useState<string>();
  useEffect(() => {
    if (held) setLeft(agentId);
  }, [held, agentId]);
  useEffect(() => {
    if (!held && running) return () => setLeft(undefined);
  }, [held, running]);
  const change = pinChange(key, composer, savedPins);
  const label = askLabel({
    waiting,
    // Say nothing while an update is on its way.
    change: change !== undefined && (busy || syncing) ? 0 : change,
    working: running && left === agentId && !held,
    wide: pane.width >= 800,
  });

  const tell = (message: AskMessage) => show({ kind: "ask", message });
  const onAsk = () => refocus("[data-art-opener=ask]");
  const dismiss = () => {
    onAsk();
    show();
  };
  async function ask() {
    onAsk();
    if (leave(comment, savedPins)) {
      show({ kind: "write", hint: "Add or cancel this pin, then Ask." });
      return;
    }
    if (!agentId || !composer) {
      tell(unsure ? { kind: "problem", ...unsureChat } : { kind: owner ? "closed" : "choose" });
      return;
    }
    const request = (update?: string) =>
      prepare({
        workspaceId,
        key,
        revision,
        agentId,
        target: interactive ? { board: interactive.id } : target,
        update,
      });
    setBusy(true);
    try {
      if (composer.attachments.some((a) => a.item.url.startsWith("paseo-artifacts://"))) {
        // The chat's metadata holds one request, so preparing another would cancel the error's.
        if (attachedError(key, composer)) {
          tell({
            kind: "problem",
            title: "The chat holds an App’s error.",
            detail: "Send it or remove it there, then Ask again.",
          });
          return;
        }
        if (!held) {
          tell({
            kind: "problem",
            title: "The chat holds another artifact.",
            detail: "Remove it there, then Ask again.",
          });
          return;
        }
        if (change !== 0) {
          const updated = await sync({ key, left: true, composer: () => live.current, prepare: request });
          // Removed from the chat meanwhile, so there is nothing true to say about it.
          if (!updated && !attachedDesign(key, live.current)) {
            if (now.current?.kind === "ask") show();
            return;
          }
        }
      } else {
        composer.addAttachment({ sourceId: source.id, item: await request() });
      }
      // Focusing a hidden chat can take a while. The pins are attached either way.
      const hidden = pane.width >= 800;
      tell({ kind: "attached", hidden });
      setBusy(false);
      if (replacement || agentId !== owner) {
        const left = chatPane(layout.get().tabs);
        if (left) layout.focus(left);
      }
      const focused = await focusAttached(composer);
      if (focused) placeChat(layout, agentId);
      else if (!hidden) tell({ kind: "attached", hidden: true });
    } catch (error) {
      tell({ kind: "problem", ...askProblem(error, waiting) });
    } finally {
      setBusy(false);
    }
  }
  // A newly chosen chat has no composer until the next render.
  const [chosen, setChosen] = useState<string>();
  const [choice, setChoice] = useState<string>();
  // oxlint-disable react-hooks/exhaustive-deps -- Ask once, when the chosen chat's composer arrives.
  useEffect(() => {
    if (!chosen || agentId !== chosen || !composer) return;
    setChosen(undefined);
    void ask();
  }, [chosen, agentId, composer]);
  // oxlint-enable react-hooks/exhaustive-deps
  function attachTo(id: string) {
    const old = attachedDesign(key, composer);
    if (old && id !== agentId)
      composer?.removeAttachment({ sourceId: old.sourceId, itemId: old.item.id });
    chooseReplacement(id);
    dismiss();
    setChosen(id);
  }
  useEffect(() => {
    if (open?.kind !== "ask" || open.message.kind !== "attached") return;
    const timer = setTimeout(() => now.current === open && show(), 6000);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Each message gets its own time.
  }, [open]);

  // Sent or removed, the pins are no longer waiting in the chat.
  usePinsLeft(held, busy || !!syncing || !composer, () => {
    if (now.current?.kind === "ask" && now.current.message.kind === "attached") show();
  });

  async function updateAttached(revision: string, left: boolean) {
    if (!agentId) return;
    const quiet = () => !now.current || now.current.kind === "ask";
    setSyncing((n) => n + 1);
    try {
      const updated = await sync({
        key,
        left,
        composer: () => live.current,
        prepare: (update) => prepare({ workspaceId, key, revision, agentId, update }),
      });
      if (updated && quiet()) tell({ kind: "attached", hidden: pane.width >= 800 });
    } catch {
      // The pin is saved. Ask offers the update until it lands.
      if (attachedDesign(key, live.current) && quiet()) tell({ kind: "older" });
    } finally {
      setSyncing((n) => n - 1);
    }
  }
  async function write(action: FeedbackAction) {
    setBusy(true);
    const typed = action.kind === "pin" || action.kind === "amend";
    const from = now.current;
    // The pressed button is about to be disabled or go away, and Escape needs the focus in here.
    refocus("[data-art-popup]" + (typed ? " textarea" : "[role=dialog]"));
    try {
      const save = (revision: string) => post({ workspaceId, key, action, revision });
      await save(revision).catch(async (error) => {
        // An agent that just finished leaves a newer file. A new pin fits that one too, if its element is still there.
        // Or only the reply was lost. The pin's draft keeps it from being saved twice.
        const latest = action.kind === "pin" ? await props.refresh() : undefined;
        if (!latest || latest === revision) throw error;
        return save(latest);
      });
      const next = await props.refresh();
      if (next) {
        saved(next);
        const left =
          action.kind !== "delete" || pins.some((p) => !p.sent && p.pin !== action.pin);
        void updateAttached(next, left);
      }
      update((old) => ({
        ...old,
        ...(action.kind === "pin" ? { target: undefined } : {}),
        ...(typed || (action.kind === "delete" && old.comment?.pin === action.pin)
          ? { comment: undefined }
          : {}),
      }));
      // Something else may have been opened meanwhile.
      if (now.current !== from) return;
      if (action.kind === "amend") show({ kind: "pin", pin: action.pin });
      if (action.kind === "pin" || action.kind === "delete") {
        refocus();
        show();
      }
    } catch {
      const problem = "Couldn’t update the pin. Check the target and connection, then retry.";
      await props.refresh();
      show(typed ? { kind: "write", problem } : { kind: "pin", pin: action.pin, problem });
    } finally {
      setBusy(false);
    }
  }
  function submit() {
    if (!comment?.text.trim() || busy) return;
    void write(
      comment.pin
        ? { kind: "amend", pin: comment.pin, text: comment.text }
        : { ...comment, kind: "pin" },
    );
  }

  const onBoard = (id: string, el?: ElementInfo) => {
    const b = placed.find((b) => b.id === id);
    if (!b || !el) return;
    const box: Rect = {
      left: view.x + (b.x + el.left) * view.zoom,
      top: view.y + (b.y + el.top) * view.zoom,
      width: el.width * view.zoom,
      height: el.height * view.zoom,
    };
    return { box, tip: markerTip(view, b, el) };
  };
  const find = (p: Pick<CanvasPin, "board" | "element" | "descriptor">) =>
    onBoard(p.board, resolveTarget(geometry[p.board] ?? [], p));
  // A board's title sits above it.
  const title = pane.titled ? 30 : 0;
  const area = (b: Placed): Rect => ({
    left: view.x + b.x * view.zoom,
    top: view.y + b.y * view.zoom - title,
    width: b.width * view.zoom,
    height: b.height * view.zoom + title,
  });
  const at = (id: string, spot: ReturnType<typeof onBoard>) => (card: { width: number; height: number }) => {
    const b = placed.find((b) => b.id === id);
    return place({
      pane,
      card,
      boards: placed.map(area),
      board: b ? area(b) : { left: 8, top: 0, width: 0, height: 0 },
      element: spot?.box,
      marker: spot?.tip,
    });
  };
  function openPin(p: CanvasPin) {
    if (pending) return;
    if (comment?.pin === p.pin && leave(comment, savedPins)) {
      show({ kind: "write" });
      return;
    }
    update((old) => ({ ...old, target: undefined }));
    show({ kind: "pin", pin: p.pin });
  }
  function startPin(next: NonNullable<Editing["target"]>) {
    if (leave(comment, savedPins)) {
      show({ kind: "write", hint: "Add or cancel this pin first." });
      return;
    }
    update((old) => ({ ...old, target: next, comment: { ...next, text: "", draft: Math.random().toString(36).slice(2) } }));
    show({ kind: "write" });
  }

  const draft = leave(comment, savedPins);
  const opened = open?.kind === "pin" ? pins.find((p) => p.pin === open.pin) : undefined;
  const writing = open?.kind === "write" ? comment : undefined;
  const marker = (p: CanvasPin | undefined, tip: { x: number; y: number }, on: boolean): CSSProperties => ({
    ...badge(c, p, false),
    position: "absolute",
    zIndex: on ? 4 : 3,
    // There is no canvas beside an App for the marker of a block at its left edge.
    left: pane.app && tip.x >= 0 ? Math.max(tip.x, MARKER + 7) : tip.x,
    top: tip.y,
    width: MARKER,
    height: MARKER,
    padding: 0,
    transform: "translateX(calc(-100% - 5px))",
    boxShadow: on ? "0 0 0 3px #3984ff88" : "0 1px 5px #0004",
    cursor: "pointer",
  });
  const markers = (
    <>
      {pins.map((p) => {
        const spot = !removed(p) && find(p);
        if (!spot) return null;
        const on = opened === p || writing?.pin === p.pin;
        return (
          <button
            data-art-opener="pin"
            key={p.pin}
            data-art-pin={p.pin}
            aria-label={"Pin " + p.pin}
            aria-description={pinStatus(p).label + ". " + p.text}
            aria-haspopup="dialog"
            aria-expanded={on}
            title={p.text}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => (on ? show() : openPin(p))}
            style={marker(p, spot.tip, on)}
          >
            <span
              aria-hidden
              style={{ position: "absolute", top: 0, right: -6, width: 6, height: 1, background: c.accent }}
            />
            {glyph(c, p)}
          </button>
        );
      })}
      {comment && !comment.pin && (writing || draft) && find(comment) && (
        <button
          data-art-opener="pin"
          data-art-pin="new"
          aria-label="Unsaved pin"
          aria-haspopup="dialog"
          aria-expanded={!!writing}
          title={comment.text || undefined}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => show(writing ? undefined : { kind: "write" })}
          style={marker(undefined, find(comment)!.tip, !!writing)}
        >
          +
        </button>
      )}
    </>
  );

  const alert = (text?: string) =>
    text && (
      <div role="alert" style={{ color: c.statusDanger, fontSize: 12 }}>
        {text}
      </div>
    );
  const limit = Math.max(120, (pane.height - 60) / 2);
  const cardStyle: CSSProperties = {
    maxWidth: Math.min(264, pane.width - 16),
    padding: "7px 5px 7px 9px",
    display: "grid",
    gap: 6,
  };
  const mark = (p: CanvasPin | undefined, gone: Gone = false): CSSProperties => ({
    ...badge(c, p, gone),
    width: 20,
    height: 20,
  });

  function pinCard(p: CanvasPin) {
    const gone = removed(p);
    const spot = gone ? undefined : find(p);
    // Geometry is still arriving.
    if (!gone && !spot && boards.some((b) => b.id === p.board && b.html && !b.error)) return null;
    const status = pinStatus(p, gone);
    return (
      <Anchored
        key={"pin-" + p.pin}
        at={at(p.board, spot)}
        colors={c}
        role="dialog"
        label={"Pin " + p.pin + (status.tone === "send" ? "" : " · " + status.label)}
        focus
        limit={limit}
        style={cardStyle}
      >
        <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
          <span aria-hidden style={mark(p, gone)}>
            {glyph(c, p)}
          </span>
          <span
            style={{ flex: 1, minWidth: 0, paddingTop: 1, lineHeight: 1.4, overflowWrap: "anywhere", userSelect: "text" }}
          >
            {p.text}
          </span>
          {!p.sent && (
            <span style={{ display: "flex", marginTop: -3 }}>
              <IconButton
                name="Pencil"
                label="Edit pin"
                color={c.foregroundMuted}
                size={14}
                disabled={busy}
                onClick={() => {
                  if (draft) return show({ kind: "write", hint: "Add or cancel this pin first." });
                  const { board, element, descriptor, seen, u, v, text, pin } = p;
                  update((old) => ({ ...old, comment: { board, element, descriptor, seen, u, v, text, pin } }));
                  show({ kind: "write" });
                }}
              />
              <IconButton
                name="Trash2"
                label="Delete pin"
                color={c.foregroundMuted}
                size={14}
                disabled={busy}
                onClick={() => void write({ kind: "delete", pin: p.pin })}
              />
            </span>
          )}
        </div>
        {status.tone !== "send" && (
          <div style={{ display: "grid", gap: 5, justifyItems: "start", padding: "0 4px 0 28px", lineHeight: 1.4 }}>
            <Status pin={p} removed={gone} colors={c} />
            {status.detail && <span style={ui.muted}>{status.detail}</span>}
            {status.agent && (
              <span
                style={{
                  ...ui.muted,
                  borderLeft: "2px solid " + c.border,
                  paddingLeft: 7,
                  overflowWrap: "anywhere",
                  userSelect: "text",
                }}
              >
                <strong style={{ color: c.foreground, fontWeight: 600 }}>Agent</strong> · {status.agent}
              </span>
            )}
            {p.sent && (
              <button
                style={ui.control}
                disabled={busy}
                onClick={() => void write({ kind: "reopen", pin: p.pin })}
              >
                Reopen
              </button>
            )}
          </div>
        )}
        {alert(open?.kind === "pin" ? open.problem : undefined)}
      </Anchored>
    );
  }

  function writeCard(note: NonNullable<Editing["comment"]>) {
    const info = resolveTarget(geometry[note.board] ?? [], note);
    const name = elementLabel(info && note.seen !== undefined ? { ...info, text: note.seen } : info, note.descriptor);
    const hint = open?.kind === "write" ? open.hint : undefined;
    return (
      <Anchored
        key={"write-" + (note.pin ?? note.board + note.element)}
        at={at(note.board, find(note))}
        colors={c}
        role="dialog"
        label={(note.pin ? "Edit pin " + note.pin : "New pin") + " · " + name}
        limit={limit}
        style={{ ...cardStyle, width: cardStyle.maxWidth, padding: 8 }}
      >
        <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
          <span aria-hidden style={mark(undefined)}>
            {note.pin ?? "+"}
          </span>
          <textarea
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- Pin opens the card to type.
            autoFocus
            aria-label="Pin comment"
            placeholder="What should change?"
            rows={2}
            value={note.text}
            maxLength={2000}
            readOnly={busy}
            onFocus={(e) => e.target.setSelectionRange(note.text.length, note.text.length)}
            onChange={(e) =>
              update((old) =>
                old.comment
                  ? { ...old, comment: { ...old.comment, text: e.target.value.replace(/\s*\n\s*/g, " ") } }
                  : old,
              )
            }
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              submit();
            }}
            style={
              {
                flex: 1,
                minWidth: 0,
                boxSizing: "border-box",
                resize: "none",
                fieldSizing: "content",
                minHeight: 46,
                maxHeight: 140,
                font: "inherit",
                lineHeight: 1.4,
                padding: "4px 7px",
                borderRadius: 6,
                border: "1px solid " + c.border,
                background: c.surface0,
                color: c.foreground,
              } as CSSProperties
            }
          />
        </div>
        {hint && (
          <div role="status" style={ui.muted}>
            {hint}
          </div>
        )}
        {alert(open?.kind === "write" ? open.problem : undefined)}
        <div style={{ ...ui.row, flexWrap: "nowrap" }}>
          <span style={{ ...ui.muted, flex: 1, paddingLeft: 2, whiteSpace: "nowrap" }}>
            {note.pin ? "Enter to save" : "Enter to add"}
          </span>
          <button
            style={ui.quiet}
            disabled={busy}
            onClick={() => {
              update((old) => ({ ...old, comment: undefined }));
              refocus();
              show(note.pin ? { kind: "pin", pin: note.pin } : undefined);
            }}
          >
            Cancel
          </button>
          <button
            style={{ ...ui.primary, opacity: busy || !note.text.trim() ? 0.5 : 1 }}
            disabled={busy || !note.text.trim()}
            onClick={submit}
          >
            {note.pin ? "Save pin" : "Add pin"}
          </button>
        </div>
      </Anchored>
    );
  }

  const rowStyle: CSSProperties = {
    display: "flex",
    gap: 8,
    alignItems: "center",
    width: "100%",
    height: 30,
    padding: "0 8px",
    border: 0,
    borderRadius: 7,
    background: "transparent",
    color: c.foreground,
    font: "inherit",
    textAlign: "left",
    cursor: "pointer",
  };
  const clip: CSSProperties = {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  };
  function list() {
    const { groups, done } = listPins(pins, [...boards, ...(props.apps ?? [])]);
    const line = (p: CanvasPin) => {
      const gone = removed(p);
      return (
        <button
          key={p.pin}
          className="artifacts-pin-row"
          style={rowStyle}
          title={p.text}
          onClick={() => {
            openPin(p);
            reveal(p.board, gone ? undefined : find(p)?.tip, p.element, p.pin);
          }}
        >
          <span style={mark(p, gone)}>{glyph(c, p)}</span>
          <span style={clip}>{p.text}</span>
          {pinStatus(p, gone).tone !== "send" && <Status pin={p} removed={gone} colors={c} />}
        </button>
      );
    };
    return (
      <div
        {...popup}
        ref={focusInside}
        role="dialog"
        aria-label="Pins list"
        tabIndex={-1}
        style={{
          ...ui.surface,
          top: 8,
          ...(pane.app ? { right: 8 } : { left: 8 }),
          width: Math.min(272, pane.width - 16),
          maxHeight: pane.height / 3,
          overflowY: "auto",
          padding: 4,
          outline: "none",
        }}
      >
        {draft && (
          <button
            className="artifacts-pin-row"
            style={rowStyle}
            onClick={() => {
              show({ kind: "write" });
              reveal(draft.board, find(draft)?.tip, draft.element, draft.pin);
            }}
          >
            <span style={mark(undefined)}>{draft.pin ?? "+"}</span>
            <span style={clip}>{draft.text}</span>
            <span style={ui.muted}>Unsaved</span>
          </button>
        )}
        {!pins.length && !draft && (
          <div style={{ ...ui.muted, padding: "6px 8px" }}>{pane.app ? "No pins yet. Choose Comment, then click a part of the App." : "No pins yet. Select an element, then choose Pin."}</div>
        )}
        {groups.map((group) => (
          <div key={group.id} role="group" aria-label={group.title}>
            {group.title && (
              <div style={{ ...ui.muted, fontSize: 11, fontWeight: 600, padding: "6px 8px 2px", ...clip }}>
                {group.title}
              </div>
            )}
            {group.pins.map(line)}
          </div>
        ))}
        {!!done.length && (
          <div style={{ borderTop: groups.length ? "1px solid " + c.border : 0, marginTop: groups.length ? 3 : 0 }}>
            <button
              className="artifacts-pin-row"
              style={{ ...rowStyle, color: c.foregroundMuted }}
              aria-expanded={unfolded}
              onClick={() => setUnfolded(!unfolded)}
            >
              <span aria-hidden style={{ ...mark(done[0]), color: c.foregroundMuted }}>
                ✓
              </span>
              <span style={clip}>{done.length} done</span>
              <Icon name={unfolded ? "ChevronDown" : "ChevronRight"} size={15} color={c.foregroundMuted} />
            </button>
            {unfolded && done.map(line)}
          </div>
        )}
      </div>
    );
  }

  function message(m: AskMessage) {
    const others = agents.some((a) => a.id !== agentId);
    const change = (name: string) => (
      <button style={ui.control} onClick={() => tell({ kind: "choose" })}>
        {name}
      </button>
    );
    const picked = choice && agents.some((a) => a.id === choice) ? choice : (agentId ?? agents[0]?.id);
    const body = {
      attached: () => ({
        title: waiting
          ? waiting + (waiting === 1 ? " pin is" : " pins are") + " in the chat."
          : "This is in the chat.",
        detail:
          m.kind === "attached" && m.hidden
            ? "Can’t see it? Choose Restore pane. Then press Send there."
            : "Nothing is sent until you press Send there.",
        action: replacement && others && change("Change chat"),
      }),
      problem: () => ({
        title: m.kind === "problem" && m.title,
        detail: m.kind === "problem" && m.detail,
        action: others && change("Choose another chat"),
      }),
      closed: () => ({
        title: "The original chat is closed.",
        detail: "You can keep editing here.",
        action: change("Choose a chat"),
      }),
      older: () => ({
        title: "The chat has an older set of pins.",
        detail: "Your changes are saved here.",
        action: (
          <button style={{ ...ui.primary, opacity: busy ? 0.5 : 1 }} disabled={busy} onClick={() => void ask()}>
            Update the chat
          </button>
        ),
      }),
      choose: () => ({
        title: !agents.length
          ? "No chat is open here."
          : waiting
            ? "Which chat should get " + (waiting === 1 ? "this pin?" : "these " + waiting + " pins?")
            : "Which chat should get this?",
        detail: agents.length ? undefined : "Start a chat in this workspace, then Ask again.",
        action: !!agents.length && (
          <>
            <div role="radiogroup" aria-label="Chat" style={{ width: "100%", maxHeight: 112, overflowY: "auto" }}>
              {agents.map((a) => (
                <Choice key={a.id} id={a.id} checked={a.id === picked} onChange={() => setChoice(a.id)} />
              ))}
            </div>
            <span style={{ flex: 1 }} />
            <button style={ui.quiet} onClick={dismiss}>
              Cancel
            </button>
            <button
              style={{ ...ui.primary, opacity: picked ? 1 : 0.5 }}
              disabled={!picked}
              onClick={() => picked && attachTo(picked)}
            >
              Attach
            </button>
          </>
        ),
      }),
    }[m.kind]();
    const bad = m.kind === "problem";
    const choosing = m.kind === "choose" && !!agents.length;
    return (
      <div
        {...popup}
        key={m.kind}
        ref={choosing ? focusInside : undefined}
        tabIndex={choosing ? -1 : undefined}
        role={choosing ? "dialog" : bad || m.kind === "older" ? "alert" : "status"}
        aria-label={choosing ? "Choose a chat" : undefined}
        style={{
          ...ui.surface,
          right: 8,
          top: 8,
          width: Math.min(m.kind === "attached" && m.hidden ? 340 : 264, pane.width - 16),
          padding: "7px 6px 8px 10px",
          lineHeight: 1.4,
          outline: "none",
          ...(bad && { borderColor: c.statusDanger }),
        }}
      >
        <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <strong style={{ fontWeight: 600, color: bad ? c.statusDanger : c.foreground }}>{body.title}</strong>
            {body.detail && <div style={ui.muted}>{body.detail}</div>}
          </div>
          {!choosing && (
            <IconButton name="X" label="Dismiss" color={c.foregroundMuted} size={14} onClick={dismiss} />
          )}
        </div>
        {body.action && (
          <div style={{ ...ui.row, justifyContent: "flex-end", margin: "6px 4px 0 0" }}>{body.action}</div>
        )}
      </div>
    );
  }

  const bare = label === "Ask";
  const attached = label.startsWith("Attached");
  const filled = !bare && !attached && label !== "Chat is working";
  const blocked = pending?.phase === "saving"
    ? "Ask is available after saving."
    : pending && "Save or discard your edit before using Ask.";
  return {
    markers,
    interactive,
    busy,
    startPin,
    // The element a card is about.
    focus: opened ? (removed(opened) ? undefined : find(opened)?.box) : writing && find(writing)?.box,
    popups: (live: boolean) => (
      <>
        {!live && opened && pinCard(opened)}
        {!live && writing && writeCard(writing)}
        {open?.kind === "list" && list()}
        {open?.kind === "ask" && message(open.message)}
      </>
    ),
    count: pins.length,
    announcement: [bare ? "" : label, summary(pins)].filter(Boolean).join(". "),
    ask: (
      <button
        data-art-opener="ask"
        style={{
          ...(filled ? ui.primary : ui.quiet),
          display: "flex",
          flex: "none",
          alignItems: "center",
          gap: 5,
          height: pane.compact ? 26 : 28,
          padding: filled ? "0 10px" : "0 7px",
          ...(attached && { color: c.accent, fontWeight: 600 }),
          ...(label === "Chat is working" && { color: c.foregroundMuted }),
          opacity: busy || pending ? 0.55 : 1,
        }}
        title={
          blocked ||
          (!owner && !agentId
            ? "No chat yet. Choose a chat with Ask."
            : bare
              ? "Ask about selection"
              : attached
                ? "Go to the chat"
                : "Attach your pins to the chat")
        }
        aria-label={label}
        data-filled={filled || undefined}
        // Disabling it while it works would drop the focus, and Escape with it.
        aria-disabled={busy}
        disabled={!!pending}
        onClick={() => busy || void ask()}
      >
        {attached && pane.width >= 800 && <Icon name="Check" size={15} color={c.accent} />}
        <span>{label}</span>
      </button>
    ),
  };
}

// Sits against Comment, which adds what this lists.
export function PinsButton({
  count,
  open,
  disabled,
  colors: c,
  onClick,
}: {
  count: number;
  open: boolean;
  disabled?: boolean;
  colors: Colors;
  onClick: () => void;
}) {
  return (
    <button
      data-art-opener="list"
      aria-label={"Pins, " + count}
      title="All pins"
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={disabled}
      onClick={onClick}
      style={{
        display: "flex",
        flex: "none",
        alignItems: "center",
        justifyContent: "center",
        gap: 2,
        height: 28,
        minWidth: 24,
        padding: "0 4px",
        border: 0,
        borderRadius: 7,
        font: "inherit",
        fontSize: 12,
        fontWeight: 600,
        color: c.foreground,
        background: open ? c.surface2 : "transparent",
        cursor: disabled ? "default" : "pointer",
        opacity: disabled ? 0.45 : 1,
      }}
    >
      {count > 0 && count}
      <Icon name="ChevronDown" size={13} color={c.foregroundMuted} />
    </button>
  );
}
