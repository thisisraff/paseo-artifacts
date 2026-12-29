import {
  useAgent,
  useComposers,
  useRpc,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { attachedHint, focusAttached } from "./ask-failure";
import { prepareAsk, source } from "../shared/feedback";
import { notesLimit } from "../shared/slides";
import type { Edit } from "../shared/edit";
import type { Page, CanvasProps } from "./canvas-types";
import { BarMenu } from "./bar-menu.web";
import { IconButton } from "./popover.web";
import { usePresentation } from "./presentation.web";
import { SlideStill, SlideStage } from "./slide-still.web";
import { SlideParts } from "./slide-parts.web";
import { askTarget, keepsPart, slideParts, type SlidePart } from "./slide-parts";
import type { ElementInfo } from "../shared/runtime-protocol";
import { useDeckExport } from "./slide-export.web";
import { Poster, StillImage } from "./poster.web";
import { chatPane, placeChat, unsureChat, useAskChat } from "./workspace";

function Picture({ page, studio }: { page: Page; studio: CanvasProps }) {
  const { html, width, height } = page;
  const capture = useMemo(() => (html ? { html, width, height } : null), [html, width, height]);
  const missing = <span>Slide unavailable</span>;
  if (!capture) return missing;
  if (page.mode === "interactive")
    return (
      <Poster
        height="100%"
        address={{
          hostId: studio.hostId,
          workspaceId: studio.workspaceId,
          key: studio.fileKey,
          board: page.id,
        }}
        revision={page.sourceRevision}
      >
        No saved still
      </Poster>
    );
  return <StillImage capture={capture} height="100%">{missing}</StillImage>;
}

const row: CSSProperties = { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" };
function control({ theme: { colors: c } }: CanvasProps): CSSProperties {
  return {
    color: c.foreground,
    background: c.surface1,
    border: "1px solid " + c.border,
    borderRadius: 7,
    padding: "6px 9px",
    font: "inherit",
    minWidth: 0,
    maxWidth: "100%",
    cursor: "pointer",
  };
}

function Chat({ id }: { id: string }) {
  const label = useAgent(id, (a) => a.title || a.provider);
  return <option value={id}>{label || id}</option>;
}

function SlideAsk({
  studio,
  page,
  part,
  hint: clickable,
  disabled,
}: {
  studio: CanvasProps;
  page: Page;
  part?: { element: string; label: string };
  hint: boolean;
  disabled: boolean;
}) {
  const {
    owner,
    replacement,
    workspaceId,
    fileKey,
    revision,
    theme: { colors: c },
  } = studio;
  const [message, report] = useState("");
  const [busy, setBusy] = useState(false);
  const layout = useWorkspaceLayout(workspaceId);
  const prepare = useRpc(prepareAsk);
  const { agents, agentId, unsure } = useAskChat(workspaceId, replacement || owner);
  const [composer] = useComposers({ agentId: agentId ?? "" });
  const attached = composer?.attachments.find((a) => a.item.url.startsWith("paseo-artifacts://"));
  const hint = attachedHint(fileKey, attached?.item.url);
  const button = control(studio);
  const unavailable = !composer || !!hint || disabled || busy || !page.html;
  async function ask() {
    if (!agentId || !composer) return;
    if (attached) {
      report("Finish or remove the current attachment in chat first.");
      return;
    }
    setBusy(true);
    try {
      const item = await prepare({
        workspaceId,
        key: fileKey,
        agentId,
        revision,
        target: askTarget(page.id, part?.element),
      });
      composer.addAttachment({ sourceId: source.id, item });
      if (replacement || agentId !== owner) {
        const pane = chatPane(layout.get().tabs);
        if (pane) layout.focus(pane);
      }
      if (await focusAttached(composer)) placeChat(layout, agentId);
      report("");
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      report(
        reason.includes("Wait for this chat to finish")
          ? "Wait for this chat to finish. Then retry Ask. Your notes are saved."
          : reason.includes("Choose an available chat")
            ? "Choose an available chat in this workspace. Your notes are saved."
            : "Check the slide and chat, then try Ask again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div style={row}>
      {unsure && <span role="status">{unsureChat.title}</span>}
      {!agentId &&
        (agents.length ? (
          <select
            aria-label="Choose a chat"
            style={button}
            value=""
            onChange={(e) => studio.chooseReplacement(e.target.value)}
          >
            <option value="">Choose a chat…</option>
            {agents.map((a) => (
              <Chat key={a.id} id={a.id} />
            ))}
          </select>
        ) : (
          <span>Open a chat here to ask.</span>
        ))}
      <span
        role="status"
        title={part?.label}
        style={{ maxWidth: 230, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
      >
        Ask about: <strong>{part?.label ?? "whole slide"}</strong>
      </span>
      <button
        style={{
          ...button,
          background: unavailable ? c.surface1 : c.accent,
          color: unavailable ? c.foregroundMuted : c.accentForeground,
          cursor: unavailable ? "default" : "pointer",
          fontWeight: 600,
        }}
        title={!agentId ? "Choose a chat to ask about this slide" : undefined}
        disabled={unavailable}
        onClick={ask}
      >
        Ask
      </button>
      {clickable && (
        <span style={{ color: c.foregroundMuted }}>Click part of the slide to ask about it</span>
      )}
      {hint && !message && <span role="status">{hint}</span>}
      {message && <span role="alert">{message}</span>}
    </div>
  );
}

// Mount only the visible thumbnails, especially on long decks.
function Thumbnail({ page, studio }: { page: Page; studio: CanvasProps }) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, show] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => show(entry.isIntersecting), {
      rootMargin: "180px",
    });
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={box} style={{ width: 112, height: 63, overflow: "hidden", borderRadius: 5 }}>
      {visible && <Picture page={page} studio={studio} />}
    </div>
  );
}

type Draft = { text: string; base: string };
export function Slides(studio: CanvasProps) {
  const {
    boards,
    revision,
    initial,
    theme: { colors: c },
  } = studio;
  const notesId = useId();
  const [selected, setSelected] = useState(initial?.selected);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [message, report] = useState("");
  const [busy, setBusy] = useState(false);
  const [notesShown, showNotes] = useState(false);
  const focused = useRef<HTMLButtonElement>(null);
  const runStill = useRef<HTMLButtonElement>(null);
  const dragged = useRef<string | undefined>(undefined);
  const page = boards.find((b) => b.id === selected) ?? boards[0];
  const at = boards.indexOf(page);
  const [picked, pick] = useState<{ board: string; element: string }>();
  const [measured, measure] = useState<{ board: string; elements: ElementInfo[] }>();
  // A new slide or a revision without this part returns Ask to the whole slide.
  if (picked && !keepsPart(picked, page)) pick(undefined);
  const parts: SlidePart[] =
    measured?.board === page.id && page.mode !== "interactive"
      ? slideParts(measured.elements, page)
      : [];
  const part = parts.find((p) => p.element === picked?.element);
  const draft = Object.hasOwn(drafts, page.id) ? drafts[page.id] : undefined;
  const notes = page.notes ?? "";
  const changed = draft && draft.base !== notes;
  const button = control(studio);
  useEffect(() => {
    focused.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [at, page.id]);
  function choose(id: string) {
    setSelected(id);
    studio.remember({ selected: id, history: [] });
    report("");
  }
  function update(text: string) {
    setDrafts((old) => {
      const next = { ...old };
      if (text === notes) delete next[page.id];
      else next[page.id] = { text, base: old[page.id]?.base ?? notes };
      return next;
    });
  }
  async function save(action: Edit) {
    setBusy(true);
    report("");
    try {
      const result = await studio.edit(action, revision);
      if (result.status !== "saved") report(result.message);
      else if (action.kind === "slide" && action.change.op === "notes") update(notes);
    } catch {
      report("Couldn’t save. Check your connection and retry.");
    } finally {
      setBusy(false);
    }
  }
  function move(id: string, to: number) {
    if (busy || to < 0 || to >= boards.length || boards[to].id === id) return;
    choose(id);
    void save({ kind: "slide", board: id, change: { op: "moveSlide", to: to + 1 } });
  }
  const line = "1px solid " + c.border;
  // Unsaved notes stay in sight.
  const notesOpen = notesShown || !!draft;
  const { action, presentation } = usePresentation(studio, at, button);
  const exporter = useDeckExport({
    studio,
    button,
    busy,
    draft: Object.keys(drafts).length > 0,
    selectStill: (id) => {
      choose(id);
      requestAnimationFrame(() => runStill.current?.focus());
    },
  });
  const editor = (
    <div
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !part || (e.target as Element).closest("textarea,select,dialog")) return;
        e.preventDefault();
        e.stopPropagation();
        pick(undefined);
      }}
      style={{
        display: presentation ? "none" : "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
        overflow: "auto",
        color: c.foreground,
        background: c.surface0,
        fontSize: 13,
      }}
    >
      <div style={{ ...row, padding: "7px 12px", borderBottom: line }}>
        <div style={{ flex: "1 1 120px", minWidth: 0 }}>{studio.picker}</div>
        {(["undo", "redo"] as const).map((kind) => (
          <IconButton
            key={kind}
            name={kind === "undo" ? "Undo2" : "Redo2"}
            label={kind === "undo" ? "Undo" : "Redo"}
            color={c.foreground}
            disabled={busy || !!draft || !studio[kind]}
            onClick={() => void save({ kind })}
          />
        ))}
        {action}
        <BarMenu
          label="Artifact actions"
          theme={studio.theme}
          items={[
            exporter.item,
            {
              key: "notes",
              label: notesOpen ? "Hide speaker notes" : "Show speaker notes",
              icon: "StickyNote",
              disabled: !!draft,
              press: () => showNotes(!notesOpen),
            },
            {
              key: "earlier",
              label: "Move slide earlier",
              icon: "ArrowLeft",
              disabled: busy || at === 0,
              press: () => move(page.id, at - 1),
            },
            {
              key: "later",
              label: "Move slide later",
              icon: "ArrowRight",
              disabled: busy || at === boards.length - 1,
              press: () => move(page.id, at + 1),
            },
          ]}
        />
        {exporter.notice}
      </div>
      <div
        role="group"
        aria-label="Slide order"
        style={{
          display: "flex",
          flexShrink: 0,
          gap: 7,
          overflowX: "auto",
          padding: "9px 12px",
          background: c.surface1,
          borderBottom: line,
        }}
      >
        {boards.map((b, index) => (
          <button
            key={b.id}
            ref={page === b ? focused : null}
            style={{
              ...button,
              padding: 3,
              flexShrink: 0,
              border: "2px solid " + (page === b ? c.accent : "transparent"),
              cursor: "grab",
              background: c.surface0,
            }}
            aria-label={"Slide " + (index + 1) + " · " + (b.title || b.id)}
            aria-current={page === b}
            title="Drag or use Alt + Left or Right to reorder"
            aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
            onClick={() => choose(b.id)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              const next = index + (e.key === "ArrowLeft" ? -1 : 1);
              if (e.altKey) move(b.id, next);
              else if (boards[next]) {
                choose(boards[next].id);
                const peer =
                  next > index
                    ? e.currentTarget.nextElementSibling
                    : e.currentTarget.previousElementSibling;
                if (peer instanceof HTMLElement) peer.focus();
              }
            }}
            draggable={!busy}
            onDragStart={(e) => {
              dragged.current = b.id;
              e.dataTransfer.setData("text/plain", b.id);
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragEnd={() => (dragged.current = undefined)}
            onDragOver={(e) => {
              if (dragged.current) e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragged.current) move(dragged.current, index);
            }}
          >
            <Thumbnail page={b} studio={studio} />
            <div
              style={{
                width: 112,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                textAlign: "left",
                fontSize: 12,
                marginTop: 4,
              }}
            >
              {index + 1} · {b.title || b.id}
            </div>
          </button>
        ))}
      </div>
      <div style={{ ...row, padding: "9px 12px", justifyContent: "space-between" }}>
        <strong>
          Slide {at + 1} of {boards.length}
        </strong>
        <SlideAsk
          key={page.id}
          studio={studio}
          page={page}
          part={part}
          hint={parts.length > 0}
          disabled={busy || !!draft}
        />
      </div>
      {!presentation && page.mode === "interactive" && page.html && page.sourceRevision ? (
        <SlideStill
          key={page.id + page.sourceRevision}
          studio={studio}
          page={page}
          button={button}
          trigger={runStill}
        >
          <Picture studio={studio} page={page} />
        </SlideStill>
      ) : (
        <SlideStage>
          <Picture studio={studio} page={page} />
          {page.html && page.mode !== "interactive" && !!page.sourceIds?.length && (
            <SlideParts
              key={page.id}
              page={page}
              html={page.html}
              parts={parts}
              selected={part?.element}
              measure={(elements) => measure({ board: page.id, elements })}
              select={(element) => pick(element ? { board: page.id, element } : undefined)}
            />
          )}
        </SlideStage>
      )}
      {notesOpen && (
      <div style={{ padding: 12, display: "grid", gap: 6 }}>
        <div style={row}>
          <label htmlFor={notesId} style={{ fontWeight: 600, marginRight: "auto" }}>
            Speaker notes
          </label>
          <span style={{ color: c.foregroundMuted }}>
            {(draft?.text ?? notes).length} / {notesLimit}
          </span>
          {draft && (
            <button style={button} disabled={busy} onClick={() => update(notes)}>
              Discard
            </button>
          )}
          {draft && (
            <button
              style={button}
              disabled={busy}
              onClick={() =>
                save({ kind: "slide", board: page.id, change: { op: "notes", text: draft.text } })
              }
            >
              {changed ? "Replace notes" : "Save notes"}
            </button>
          )}
        </div>
        {changed && (
          <span role="alert">Notes changed elsewhere. Current notes: {notes || "(empty)"}</span>
        )}
        <textarea
          id={notesId}
          rows={3}
          style={{
            ...button,
            boxSizing: "border-box",
            width: "100%",
            resize: "vertical",
            cursor: "text",
            lineHeight: 1.5,
          }}
          maxLength={notesLimit}
          disabled={busy}
          placeholder="Add a cue for this slide…"
          value={draft?.text ?? notes}
          onChange={(e) => update(e.target.value)}
        />
      </div>
      )}
      {message && <div role="alert" style={{ padding: "6px 12px 12px" }}>{message}</div>}
      {studio.status}
    </div>
  );
  return <>{editor}{presentation}</>;
}
