import { askFailure } from "./ask-failure";
import { useState, useEffect } from "react";
import {
  useAgent,
  useAgents,
  useComposers,
  useRpc,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { source } from "../shared/feedback";
import { askDocument } from "../shared/document";
import { askChat, chatPane, placeChat } from "./workspace";
import type { AskProps } from "./document";

function Choice({ id }: { id: string }) {
  const name = useAgent(id, (a) => a.title || a.provider);
  return (
    <option value={id}>
      {name} · {id.slice(-8)}
    </option>
  );
}
type Range = { start: number; end: number };
export function Ask({
  theme,
  workspaceId,
  name,
  agentId,
  view,
  remember,
  revision,
  text,
  disabled,
}: AskProps) {
  const agents = useAgents({
    where: (a) =>
      a.workspaceId === workspaceId &&
      !a.background &&
      a.status !== "closed" &&
      a.status !== "error",
  });
  const id = askChat(agents, view.replacement || agentId);
  const [composer] = useComposers({ agentId: id ?? "" });
  const layout = useWorkspaceLayout(workspaceId);
  const prepare = useRpc(askDocument);
  const [notice, setNotice] = useState("");
  const [choosing, choose] = useState(false);
  const [pending, setPending] = useState(false);
  const [selection, select] = useState<Range | null>();
  const markdown = text.replace(/\r\n?/g, "\n");
  // Preview has no source offsets. Only infer a range for an unambiguous
  // excerpt. Never silently attach the wrong occurrence or the whole file.
  useEffect(() => {
    select(undefined);
    if (view.mode !== "preview") return;
    function capture() {
      const s = window.getSelection();
      const node = s?.anchorNode;
      if (!node?.parentElement?.closest('[data-testid="document-scroll"]')) return;
      const excerpt = s?.toString().trim();
      if (!excerpt) {
        select(undefined);
        return;
      }
      const start = markdown.indexOf(excerpt);
      select(
        start < 0 || start !== markdown.lastIndexOf(excerpt)
          ? null
          : { start, end: start + excerpt.length },
      );
    }
    document.addEventListener("selectionchange", capture);
    return () => document.removeEventListener("selectionchange", capture);
  }, [markdown, view.mode]);
  const range = view.mode === "source" ? view.selection : selection;
  const { start, end } = range ?? { start: 0, end: 0 };
  const line = (at: number) => markdown.slice(0, at).split("\n").length;
  const label =
    line(start) === line(end - 1)
      ? "Line " + line(start)
      : "Lines " + line(start) + "–" + line(end - 1);
  const c = theme.colors;
  const control = {
    background: c.surface2,
    color: c.foreground,
    border: 0,
    borderRadius: 7,
    padding: "6px 10px",
    fontSize: 12,
    cursor: "pointer",
    maxWidth: "100%",
  };
  async function ask() {
    setNotice("");
    if (range === null || end > markdown.length || end - start > 12000) {
      setNotice("Select a shorter, exact excerpt in Source, then choose Ask.");
      return;
    }
    if (!id || !composer) {
      choose(true);
      return;
    }
    setPending(true);
    try {
      const existing = composer.attachments.find((a) =>
        a.item.url.startsWith("paseo-artifacts://"),
      );
      if (existing) {
        setNotice(
          "An artifact is already attached. Send it or remove it in chat before asking again.",
        );
      } else {
        const item = await prepare({
          workspaceId,
          key: name,
          agentId: id,
          base: revision,
          start,
          end,
        });
        composer.addAttachment({ sourceId: source.id, item });
      }
      if (view.replacement || id !== agentId) {
        const left = chatPane(layout.get().tabs);
        if (left) layout.focus(left);
      }
      await composer.focus();
      placeChat(layout, id);
    } catch (error) {
      const failure = askFailure(error);
      setNotice(failure.notice);
      if (failure.choose) choose(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <button
        style={{
          ...control,
          background: c.accent,
          color: c.accentForeground,
          opacity: disabled ? 0.55 : 1,
        }}
        disabled={pending || disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void ask()}
      >
        Ask
      </button>
      {!disabled && start !== end && (
        <span style={{ color: c.foregroundMuted, fontSize: 12 }}>{label}</span>
      )}
      {notice && (
        <span role="status" style={{ color: c.foreground, fontSize: 12 }}>
          {notice}
        </span>
      )}
      {choosing && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            flexWrap: "wrap",
            width: "100%",
            color: c.foreground,
            fontSize: 12,
          }}
        >
          <strong>Choose a chat in this workspace</strong>
          <select
            aria-label="Document agent"
            style={control}
            value={id ?? ""}
            onChange={(e) => {
              if (!e.target.value) return;
              remember({ replacement: e.target.value });
              choose(false);
              setNotice("Chat selected. Choose Ask to prepare the request.");
            }}
          >
            <option value="">Choose agent…</option>
            {agents.map((a) => (
              <Choice key={a.id} id={a.id} />
            ))}
          </select>
          {!agents.length && <span>Start a chat in this workspace, then return to Ask.</span>}
          <button style={control} onClick={() => choose(false)}>
            Cancel
          </button>
        </div>
      )}
    </>
  );
}
