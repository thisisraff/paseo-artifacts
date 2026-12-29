import { storageMessage } from "../shared/storage";
import {
  useAgent,
  useComposers,
  useRpc,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { isAmount } from "../shared/amount";
import { source } from "../shared/feedback";
import {
  askNotice,
  askSheet,
  columnLetters,
  editCell,
  exportSheet,
  parseCell,
  readSheet,
  resizeColumn,
  undoSheet,
  widthLimits,
  type SheetSaveResult,
} from "../shared/spreadsheet";
import {
  columnPixels,
  dragWidth,
  historyKey,
  rebaseCell,
  settleCell,
  sheetStatus,
  typedWidth,
  type CellDraft,
} from "./sheet-state";
import type { SheetProps } from "./spreadsheet";
import { chatPane, placeChat, unsureChat, useAskChat, type SheetView } from "./workspace";
import { useCopyPath } from "./copy-path";
import { useCatchingUp } from "./caught-up";
import { Floating } from "./loader";
import { BarMenu } from "./bar-menu.web";
import { IconButton } from "./popover.web";

const ROW = 26;
const HEADER = 26;
const GUTTER = 52;
const CHUNK = 100;
const OVERSCAN = 8;

type Resize = NonNullable<SheetView["resize"]>;

function range(anchor: string, focus: string) {
  const a = parseCell(anchor);
  const b = parseCell(focus);
  const top = Math.min(a.row, b.row);
  const left = Math.min(a.column, b.column);
  const bottom = Math.max(a.row, b.row);
  const right = Math.max(a.column, b.column);
  const start = columnLetters(left) + top;
  const end = columnLetters(right) + bottom;
  return { top, left, bottom, right, text: start === end ? start : start + ":" + end };
}

export function SpreadsheetGrid({
  name,
  workspaceId,
  host,
  theme,
  picker,
  view,
  agentId,
  remember,
  listError,
  navigation,
  layout,
}: SheetProps) {
  const read = useRpc(readSheet);
  const write = useRpc(editCell);
  const history = useRpc(undoSheet);
  const sizer = useRpc(resizeColumn);
  const exporter = useRpc(exportSheet);
  const copyPath = useCopyPath();
  const cache = useQueryClient();
  const chat = view.replacement ?? agentId;
  const running = useAgent(chat ?? "", (a) => a.status === "running");

  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [port, setPort] = useState({ top: 0, height: 600 });
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setPort({ top: el.scrollTop, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const first = Math.max(1, Math.floor(port.top / ROW) + 1 - OVERSCAN);
  const last = first + Math.ceil(port.height / ROW) + OVERSCAN * 2;
  // Fetch aligned windows so scrolling a few rows reuses the same request.
  const fromRow = Math.max(1, (Math.floor((first - 1) / CHUNK) - 1) * CHUNK + 1);
  const toRow = fromRow + CHUNK * 4 - 1;

  const sheet = view.sheet;
  const queryKey = ["paseo-artifacts", host.id, workspaceId, "spreadsheet", name, sheet ?? ""];
  const query = useQuery({
    queryKey: [...queryKey, fromRow],
    queryFn: () => read({ workspaceId, key: name, sheet, fromRow, toRow }),
    placeholderData: (previous) => previous,
    retry: false,
    refetchInterval: (q) => (running || q.state.error ? 1500 : 4000),
  });
  const data = query.data;
  const working = useCatchingUp(!!running, query.refetch);
  const cells = new Map(data?.rows.map((r) => [r.row, r.cells]));
  const info = data?.sheets.find((s) => s.name === data.sheet);
  const rowCount = Math.max(50, (info?.lastRow ?? 0) + 20);
  const columnCount = Math.min(702, Math.max(8, (info?.lastColumn ?? 0) + 2));
  // A width being dragged or saved, or one that failed to save.
  const [sizing, setSizing] = useState<Resize>();
  const resizing = sizing ?? view.resize;
  let total = GUTTER;
  const columns: { letters: string; left: number; width: number }[] = [];
  for (let i = 0; i < columnCount; i++) {
    const letters = columnLetters(i + 1);
    const held = resizing?.sheet === data?.sheet && resizing?.column === letters && resizing.width;
    const size = columnPixels(held || data?.widths[letters]);
    columns.push({ letters, left: total, width: size });
    total += size;
  }

  const anchor = view.anchor ?? "A1";
  const focus = view.focus ?? anchor;
  const selection = range(anchor, focus);
  const draft = view.draft?.sheet === data?.sheet ? view.draft : undefined;
  const at = parseCell(anchor);
  const current = cells.get(at.row)?.[columnLetters(at.column)];
  const text = draft && draft.cell === anchor ? draft.text : (current?.input ?? "");

  const [saving, setSaving] = useState(false);
  // Enter, blur and a click elsewhere can all save the same input. Send it once.
  const busy = useRef(false);
  const skipBlur = useRef(false);
  const [note, setNote] = useState("");
  const [historyError, setHistoryError] = useState("");
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!data) return;
    const prior = previous.current;
    previous.current = data.revision;
    if (prior && prior !== data.revision) {
      if (data.changeSource === "agent") setNote("Updated by agent");
      else if (data.changeSource === "disk") setNote("Updated from disk");
      void cache.invalidateQueries({ queryKey: ["paseo-artifacts", host.id, "list", workspaceId] });
    }
  }, [data, cache, host.id, workspaceId]);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(""), 3500);
    return () => clearTimeout(timer);
  }, [note]);

  async function refresh() {
    await cache.invalidateQueries({ queryKey });
  }
  function type(value: string) {
    if (!data) return;
    const base = draft?.cell === anchor ? draft.base : data.revision;
    remember({
      draft:
        value === (current?.input ?? "") && base === data.revision
          ? undefined
          : { sheet: data.sheet, cell: anchor, base, text: value },
    });
  }
  async function save(submitted: CellDraft | undefined = draft) {
    if (!submitted) return "saved";
    if (busy.current) return "busy";
    busy.current = true;
    setSaving(true);
    setNote("");
    let result: SheetSaveResult;
    try {
      const { sheet, cell, base, text: input } = submitted;
      result = await write({ workspaceId, key: name, sheet, cell, base, input });
    } catch {
      result = {
        status: "failed",
        message: "Couldn’t reach the host. Your input is kept. Check the connection and retry.",
      };
    }
    remember((old) => ({ draft: old.draft && settleCell(old.draft, submitted, result) }));
    if (result.status === "saved") previous.current = result.revision;
    // After a conflict, Save again must offer the latest revision.
    await refresh().catch(() => {});
    busy.current = false;
    setSaving(false);
    return result.status;
  }
  function select(cell: string, extend = false, autosave = true) {
    // A failed input stays on its cell until it is saved again or discarded.
    if (draft?.failure && draft.cell !== cell) return;
    if (autosave && draft && draft.cell !== cell) void save(draft);
    remember(extend ? { focus: cell } : { anchor: cell, focus: cell });
  }
  const canSize =
    !!data && !draft && !saving && !view.resize && data.sheets.some((s) => s.lastRow > 0);
  async function resize({ sheet, column, width }: Resize) {
    if (draft || busy.current) return setSizing(undefined);
    busy.current = true;
    setSaving(true);
    setNote("");
    setSizing({ sheet, column, width });
    const result = await sizer({ workspaceId, key: name, sheet, column, width }).catch(() => ({
      status: "failed" as const,
      message: "Couldn’t reach the host. The width is kept. Check the connection and retry.",
    }));
    remember((old) =>
      result.status === "saved"
        ? { resize: undefined, draft: rebaseCell(old.draft, result) }
        : { resize: { sheet, column, width, failure: result.message } },
    );
    await refresh().catch(() => {});
    setSizing(undefined);
    busy.current = false;
    setSaving(false);
  }
  const grip = useRef<{ pointer: number; column: string; x: number; from: number } | undefined>(
    undefined,
  );
  function dragged(e: PointerEvent): Resize | undefined {
    const g = grip.current;
    if (!g || !data || e.pointerId !== g.pointer) return undefined;
    const width = dragWidth(g.from, e.clientX - g.x);
    return width === undefined ? undefined : { sheet: data.sheet, column: g.column, width };
  }
  useEffect(() => {
    const cancel = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !grip.current) return;
      e.stopPropagation();
      grip.current = undefined;
      setSizing(undefined);
    };
    window.addEventListener("keydown", cancel, true);
    return () => window.removeEventListener("keydown", cancel, true);
  }, []);
  // The width box: the way in for touch and the keyboard.
  const header = useRef<HTMLButtonElement>(null);
  const [box, setBox] = useState<{ sheet: string; column: string; was: string; text: string }>();
  function closeBox() {
    setBox(undefined);
    header.current?.focus();
  }
  async function undo(action: "undo" | "redo") {
    if (!data || draft || resizing || busy.current) return;
    busy.current = true;
    setSaving(true);
    setHistoryError("");
    try {
      const result = await history({ workspaceId, key: name, base: data.revision, action });
      if (result.status !== "saved")
        setHistoryError(
          result.status === "conflict"
            ? "The sheet changed. Check the latest values, then try " + action + " again."
            : result.message,
        );
      else previous.current = result.revision;
    } catch {
      setHistoryError("Couldn’t reach the host. Check the connection and retry.");
    } finally {
      busy.current = false;
      setSaving(false);
      await refresh();
    }
  }
  const exportFile = useMutation({
    mutationFn: async () => {
      const result = await exporter({ workspaceId, key: name });
      if (result.status === "failed") throw new Error(result.message);
      return result.file;
    },
  });

  const dragging = useRef(false);
  useEffect(() => {
    const stop = () => (dragging.current = false);
    window.addEventListener("mouseup", stop);
    return () => window.removeEventListener("mouseup", stop);
  }, []);
  function move(rows: number, cols: number, extend: boolean, autosave = true) {
    const from = parseCell(extend ? focus : anchor);
    const row = Math.min(rowCount, Math.max(1, from.row + rows));
    const column = Math.min(columnCount, Math.max(1, from.column + cols));
    const cell = columnLetters(column) + row;
    select(cell, extend, autosave);
    const el = scroller.current;
    if (el) {
      const y = HEADER + (row - 1) * ROW;
      if (y < el.scrollTop + HEADER) el.scrollTop = y - HEADER;
      else if (y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW - el.clientHeight;
    }
  }

  const { colors } = theme;
  const button = (disabled = false): CSSProperties => ({
    background: colors.surface2,
    color: colors.foreground,
    border: 0,
    borderRadius: 7,
    padding: "6px 10px",
    fontSize: 12,
    fontWeight: 600,
    cursor: disabled ? "default" : "pointer",
    opacity: disabled ? 0.55 : 1,
  });
  const muted: CSSProperties = { color: colors.foregroundMuted, fontSize: 12 };
  const compact = layout.compact;
  const making =
    working &&
    !query.isError &&
    (!data || (data.agents.includes(chat!) && !data.sheets.some((s) => s.lastRow)));
  const status = sheetStatus({
    saving,
    draft,
    running: !!running,
    editing: !!chat && !!data?.agents.includes(chat),
    note,
  });
  const readError = query.isError
    ? storageMessage(query.error) ?? (/too large/i.test(query.error.message)
      ? query.error.message
      : "Couldn’t read this spreadsheet. Check spreadsheet.json and the sheet files. Retrying automatically.")
    : null;

  const visible = [];
  for (let row = first; row <= Math.min(last, rowCount); row++) visible.push(row);

  return (
    <div
      style={{
        display: "flex",
        position: "relative",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
        height: "100%",
        background: colors.surface0,
        color: colors.foreground,
        fontSize: 13,
      }}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 6,
          padding: 10,
          borderBottom: `1px solid ${colors.border}`,
        }}
      >
        {picker}
        <div style={{ flex: 1 }} />
        <span role="status" style={muted}>
          {view.resize && !saving && !draft ? "Not saved" : status}
        </span>
        {(["undo", "redo"] as const).map((kind) => (
          <IconButton
            key={kind}
            name={kind === "undo" ? "Undo2" : "Redo2"}
            label={kind === "undo" ? "Undo" : "Redo"}
            color={colors.foreground}
            disabled={!data?.[kind] || !!draft || !!resizing || saving}
            onClick={() => void undo(kind)}
          />
        ))}
        {data && (
          <Ask
            {...{ theme, workspaceId, name, remember }}
            // As with designs: the chat that made it, before the one it was opened from.
            chat={view.replacement ?? data.agentId ?? agentId}
            replacement={view.replacement}
            revision={data.revision}
            sheet={data.sheet}
            range={selection.text}
            disabled={!!draft || saving}
          />
        )}
        <BarMenu
          label="Artifact actions"
          theme={theme}
          items={[
            {
              key: "export",
              label: "Export to Excel",
              icon: "Download",
              disabled: exportFile.isPending || !data,
              press: () => exportFile.mutate(),
            },
          ]}
        />
        {exportFile.isPending && <span role="status" style={muted}>Exporting…</span>}
        {exportFile.isSuccess && (
          <>
            <span style={{ ...muted, overflowWrap: "anywhere" }}>Saved {exportFile.data}</span>
            <button style={button(false)} onClick={() => copyPath.copy(exportFile.data)}>
              {copyPath.label}
            </button>
          </>
        )}
        {exportFile.isError && (
          <span role="alert" style={{ display: "flex", alignItems: "center", gap: 6, color: colors.statusDanger, fontSize: 12 }}>
            {exportFile.error.message.startsWith("Remove") ||
            exportFile.error.message.startsWith("Spreadsheet too large")
              ? exportFile.error.message
              : "Export failed. " + exportFile.error.message}
            <button style={button()} onClick={() => exportFile.mutate()}>
              Retry
            </button>
          </span>
        )}
        {historyError && (
          <span role="alert" style={{ color: colors.statusDanger, fontSize: 12, width: "100%" }}>
            {historyError}
          </span>
        )}
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "6px 10px",
          borderBottom: `1px solid ${colors.border}`,
        }}
      >
        <span
          aria-label="Selected cells"
          style={{ ...muted, minWidth: 64, fontFamily: "monospace", color: colors.foreground }}
        >
          {selection.text}
        </span>
        <span style={{ ...muted, fontStyle: "italic" }}>fx</span>
        <input
          ref={input}
          aria-label="Cell input"
          value={text}
          disabled={!data}
          maxLength={32_767}
          onChange={(e) => type(e.target.value)}
          onBlur={() => {
            if (!skipBlur.current && draft && !draft.failure) void save(draft);
            skipBlur.current = false;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              const submitted = draft;
              skipBlur.current = true;
              scroller.current?.focus();
              // Stay on the cell when the save fails, so its kept input stays in view.
              void save(submitted).then((status) => status === "saved" && move(1, 0, false, false));
            } else if (e.key === "Escape") {
              remember({ draft: undefined });
              skipBlur.current = true;
              scroller.current?.focus();
            }
          }}
          style={{
            flex: 1,
            minWidth: 0,
            background: colors.surface1,
            color: colors.foreground,
            border: `1px solid ${draft?.failure ? colors.statusDanger : colors.border}`,
            borderRadius: 6,
            padding: "5px 8px",
            fontFamily: text.startsWith("=") ? "monospace" : "inherit",
            fontSize: 13,
          }}
        />
      </div>
      {draft?.failure && (
        <div
          role="alert"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 8,
            padding: "6px 10px",
            color: colors.statusDanger,
            fontSize: 12,
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span>
            {draft.cell}: {draft.failure}
          </span>
          {data && (
            <button style={button()} onClick={() => void save({ ...draft, base: data.revision })}>
              {draft.failure.includes("changed") ? "Save again" : "Retry"}
            </button>
          )}
          <button style={button()} onClick={() => remember({ draft: undefined })}>
            Discard
          </button>
        </div>
      )}
      {view.resize && (
        <div
          role="alert"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 8,
            padding: "6px 10px",
            color: colors.statusDanger,
            fontSize: 12,
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <span>
            {view.resize.sheet}, column {view.resize.column},{" "}
            {view.resize.width === null ? "fit content" : view.resize.width + " characters"}:{" "}
            {view.resize.failure}
          </span>
          <button
            style={button(!!draft || saving)}
            disabled={!!draft || saving}
            onClick={() => void resize(view.resize!)}
          >
            Retry
          </button>
          <button
            style={button(saving)}
            disabled={saving}
            onClick={() => remember({ resize: undefined })}
          >
            Discard
          </button>
        </div>
      )}
      {data && box?.sheet === data.sheet && (
        <form
          aria-label={`Column ${box.column} width`}
          onSubmit={(e) => {
            e.preventDefault();
            const width = typedWidth(box.text);
            if (box.text !== box.was && width !== undefined)
              void resize({ sheet: box.sheet, column: box.column, width });
            closeBox();
          }}
          onKeyDown={(e) => e.key === "Escape" && closeBox()}
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 8,
            padding: "6px 10px",
            fontSize: 12,
            borderBottom: `1px solid ${colors.border}`,
          }}
        >
          <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
            Column {box.column} width
            <input
              autoFocus
              inputMode="numeric"
              value={box.text}
              aria-invalid={box.text !== box.was && typedWidth(box.text) === undefined}
              aria-describedby="column-width-limits"
              onFocus={(e) => e.target.select()}
              onChange={(e) => setBox({ ...box, text: e.target.value })}
              style={{
                width: 52,
                background: colors.surface1,
                color: colors.foreground,
                border: `1px solid ${box.text !== box.was && typedWidth(box.text) === undefined ? colors.statusDanger : colors.border}`,
                borderRadius: 6,
                padding: "5px 8px",
                fontSize: 13,
              }}
            />
          </label>
          <span id="column-width-limits" style={muted}>
            {widthLimits.min} to {widthLimits.max} characters
          </span>
          <button
            type="submit"
            style={button(!canSize || (box.text !== box.was && typedWidth(box.text) === undefined))}
            disabled={!canSize || (box.text !== box.was && typedWidth(box.text) === undefined)}
          >
            Save
          </button>
          <button
            type="button"
            style={button(!canSize)}
            disabled={!canSize}
            onClick={() => {
              void resize({ sheet: box.sheet, column: box.column, width: null });
              closeBox();
            }}
          >
            Fit content
          </button>
          <button type="button" style={button()} onClick={closeBox}>
            Cancel
          </button>
        </form>
      )}
      {readError && (
        <div role="alert" style={{ padding: "6px 10px", color: colors.statusDanger, fontSize: 12 }}>
          {readError}
        </div>
      )}

      <div
        ref={scroller}
        tabIndex={0}
        aria-label="Spreadsheet grid"
        onScroll={(e) =>
          setPort({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })
        }
        onKeyDown={(e) => {
          const arrows: Record<string, [number, number]> = {
            ArrowUp: [-1, 0],
            ArrowDown: [1, 0],
            ArrowLeft: [0, -1],
            ArrowRight: [0, 1],
            Tab: [0, e.shiftKey ? -1 : 1],
          };
          const step = arrows[e.key];
          const shortcut = historyKey(e);
          if (shortcut) {
            e.preventDefault();
            if (data?.[shortcut] && !draft && !saving) void undo(shortcut);
          } else if (e.key === "ArrowUp" && !e.shiftKey && at.row === 1) {
            e.preventDefault();
            header.current?.focus();
          } else if (step) {
            e.preventDefault();
            move(step[0], step[1], e.shiftKey && e.key !== "Tab");
          } else if (e.key === "Enter" || e.key === "F2") {
            e.preventDefault();
            input.current?.focus();
          } else if ((e.key === "Backspace" || e.key === "Delete") && data && current) {
            e.preventDefault();
            void save({ sheet: data.sheet, cell: anchor, base: data.revision, text: "" });
          } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && data) {
            e.preventDefault();
            type(e.key);
            input.current?.focus();
          }
        }}
        style={{ flex: 1, minHeight: 0, overflow: "auto", position: "relative", outline: "none" }}
      >
        <div style={{ position: "relative", height: HEADER + rowCount * ROW, width: total }}>
          <div
            style={{
              position: "sticky",
              top: 0,
              zIndex: 2,
              height: HEADER,
              width: total,
              background: colors.surface1,
              borderBottom: `1px solid ${colors.border}`,
            }}
          >
            {columns.map((c, i) => (
              <div
                key={c.letters}
                style={{
                  position: "absolute",
                  left: c.left,
                  width: c.width,
                  height: HEADER,
                  lineHeight: HEADER + "px",
                  textAlign: "center",
                  userSelect: "none",
                  ...muted,
                  fontWeight: i + 1 >= selection.left && i + 1 <= selection.right ? 700 : 400,
                  borderRight: `1px solid ${colors.border}`,
                }}
              >
                {i + 1 === at.column ? (
                  <button
                    ref={header}
                    aria-label={`Change column ${c.letters} width`}
                    title="Change column width"
                    disabled={!data}
                    onClick={() => {
                      const was = String(Math.round((data?.widths[c.letters] ?? 12) * 100) / 100);
                      setBox({ sheet: data!.sheet, column: c.letters, was, text: was });
                    }}
                    onKeyDown={(e) => {
                      // Arrows and Escape go back to the cells. Enter and Space press the button.
                      if (e.key.startsWith("Arrow") || e.key === "Escape") {
                        e.preventDefault();
                        scroller.current?.focus();
                      }
                      if (!historyKey(e) && e.key !== "ArrowLeft" && e.key !== "ArrowRight")
                        e.stopPropagation();
                    }}
                    style={{
                      width: "100%",
                      height: "100%",
                      padding: 0,
                      border: 0,
                      background: "transparent",
                      color: "inherit",
                      font: "inherit",
                      cursor: "pointer",
                      outlineOffset: -2,
                    }}
                  >
                    {c.letters}
                  </button>
                ) : (
                  c.letters
                )}
                {canSize && (
                  <div
                    data-resize={c.letters}
                    // Touch scrolls the grid as usual. Only a hovering pen claims the gesture.
                    onPointerEnter={(e) => {
                      if (e.pointerType === "pen") e.currentTarget.style.touchAction = "none";
                    }}
                    onPointerLeave={(e) => (e.currentTarget.style.touchAction = "")}
                    onPointerDown={(e) => {
                      if (e.pointerType === "touch" || e.button !== 0) return;
                      e.preventDefault();
                      e.currentTarget.setPointerCapture(e.pointerId);
                      grip.current = { pointer: e.pointerId, column: c.letters, x: e.clientX, from: c.width };
                    }}
                    onPointerMove={(e) => grip.current && setSizing(dragged(e))}
                    onPointerUp={(e) => {
                      const next = dragged(e);
                      grip.current = undefined;
                      if (next) void resize(next);
                      else setSizing(undefined);
                    }}
                    onPointerCancel={() => {
                      grip.current = undefined;
                      setSizing(undefined);
                    }}
                    style={{
                      position: "absolute",
                      top: 0,
                      right: i + 1 === columns.length ? 0 : -4,
                      width: 8,
                      height: HEADER,
                      zIndex: 1,
                      cursor: "col-resize",
                    }}
                  />
                )}
              </div>
            ))}
          </div>
          {visible.map((row) => {
            const values = cells.get(row);
            const inRows = row >= selection.top && row <= selection.bottom;
            return (
              <div
                key={row}
                style={{ position: "absolute", top: HEADER + (row - 1) * ROW, height: ROW, width: total }}
              >
                <div
                  style={{
                    position: "sticky",
                    left: 0,
                    zIndex: 1,
                    width: GUTTER,
                    height: ROW,
                    lineHeight: ROW + "px",
                    textAlign: "center",
                    background: colors.surface1,
                    borderRight: `1px solid ${colors.border}`,
                    borderBottom: `1px solid ${colors.border}`,
                    ...muted,
                    fontWeight: inRows ? 700 : 400,
                  }}
                >
                  {row}
                </div>
                {columns.map((c, i) => {
                  const column = i + 1;
                  const ref = c.letters + row;
                  const value = values?.[c.letters];
                  const pending = draft?.cell === ref ? draft : undefined;
                  const selected = inRows && column >= selection.left && column <= selection.right;
                  const isAnchor = ref === anchor;
                  const shown = pending ? pending.text : (value?.value ?? "");
                  return (
                    <div
                      key={ref}
                      data-cell={ref}
                      title={value?.input.startsWith("=") ? value.input : undefined}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        scroller.current?.focus();
                        dragging.current = true;
                        select(ref, e.shiftKey);
                      }}
                      onMouseEnter={() => dragging.current && select(ref, true)}
                      onDoubleClick={() => input.current?.focus()}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: c.left,
                        width: c.width,
                        height: ROW,
                        lineHeight: ROW - 1 + "px",
                        padding: "0 6px",
                        boxSizing: "border-box",
                        overflow: "hidden",
                        whiteSpace: "nowrap",
                        textOverflow: "ellipsis",
                        textAlign: isAmount(shown) && !pending ? "right" : "left",
                        borderRight: `1px solid ${colors.border}`,
                        borderBottom: `1px solid ${colors.border}`,
                        background: selected ? colors.surface2 : "transparent",
                        outline: isAnchor ? `2px solid ${colors.accent}` : undefined,
                        outlineOffset: -2,
                        fontStyle: pending ? "italic" : undefined,
                        color: shown.startsWith("#") ? colors.statusDanger : colors.foreground,
                        cursor: "cell",
                        userSelect: "none",
                      }}
                    >
                      {shown}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Sheets"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 2,
          padding: "4px 8px",
          overflowX: "auto",
          borderTop: `1px solid ${colors.border}`,
          background: colors.surface1,
        }}
      >
        {data?.sheets.map((s) => (
          <button
            key={s.name}
            role="tab"
            aria-selected={s.name === data.sheet}
            onClick={() => {
              if (draft && !draft.failure) void save(draft);
              remember({ sheet: s.name, anchor: "A1", focus: "A1" });
              if (scroller.current) scroller.current.scrollTop = 0;
            }}
            style={{
              ...button(),
              background: s.name === data.sheet ? colors.surface0 : "transparent",
              color: s.name === data.sheet ? colors.foreground : colors.foregroundMuted,
              whiteSpace: "nowrap",
            }}
          >
            {s.name}
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <span style={{ ...muted, whiteSpace: "nowrap" }}>
          {listError ? "Couldn’t refresh file list" : (data?.title ?? name)}
        </span>
        {chat && navigation && compact && (
          <button style={button()} onClick={() => navigation.openAgent({ agentId: chat })}>
            Open chat
          </button>
        )}
      </div>
      <Floating theme={theme} text={making ? (data ? "Creating spreadsheet…" : "") : undefined} />
    </div>
  );
}

function Choice({ id }: { id: string }) {
  const label = useAgent(id, (a) => a.title || a.provider);
  return (
    <option value={id}>
      {label} · {id.slice(-8)}
    </option>
  );
}
function Ask({
  theme,
  workspaceId,
  name,
  chat,
  replacement,
  remember,
  revision,
  sheet,
  range: cells,
  disabled,
}: Pick<SheetProps, "theme" | "workspaceId" | "name" | "remember"> & {
  chat?: string;
  replacement?: string;
  revision: string;
  sheet: string;
  range: string;
  disabled: boolean;
}) {
  const { agents, agentId: id, unsure } = useAskChat(workspaceId, chat);
  const [composer] = useComposers({ agentId: id ?? "" });
  const layout = useWorkspaceLayout(workspaceId);
  const prepare = useRpc(askSheet);
  const [notice, setNotice] = useState("");
  const [choosing, choose] = useState(false);
  const [pending, setPending] = useState(false);
  const c = theme.colors;
  const control: CSSProperties = {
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
    if (!id || !composer) {
      if (unsure) setNotice(unsureChat.title + " " + unsureChat.detail);
      choose(true);
      return;
    }
    setPending(true);
    try {
      if (composer.attachments.some((a) => a.item.url.startsWith("paseo-artifacts://")))
        setNotice("An artifact is already attached. Send it or remove it in chat before asking again.");
      else {
        const item = await prepare({ workspaceId, key: name, base: revision, agentId: id, sheet, range: cells });
        composer.addAttachment({ sourceId: source.id, item });
      }
      if (replacement || id !== chat) {
        const left = chatPane(layout.get().tabs);
        if (left) layout.focus(left);
      }
      await composer.focus();
      placeChat(layout, id);
    } catch (e) {
      setNotice(askNotice(e instanceof Error ? e.message : String(e)));
    } finally {
      setPending(false);
    }
  }
  return (
    <>
      <button
        style={{ ...control, background: c.accent, color: c.accentForeground, fontWeight: 600, opacity: disabled || pending ? 0.55 : 1 }}
        disabled={disabled || pending}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void ask()}
        title={"Ask about " + sheet + "!" + cells}
      >
        Ask · {cells}
      </button>
      {notice && (
        <span role="status" style={{ color: c.foreground, fontSize: 12 }}>
          {notice}
        </span>
      )}
      {choosing && (
        <span style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", width: "100%", fontSize: 12 }}>
          <strong>Choose a chat in this workspace</strong>
          <select
            aria-label="Spreadsheet agent"
            style={control}
            value={id ?? ""}
            onChange={(e) => {
              if (!e.target.value) return;
              remember({ replacement: e.target.value });
              choose(false);
              setNotice("Chat selected. Choose Ask to attach the cells.");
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
        </span>
      )}
    </>
  );
}

