import { readingOffset } from "./phone";
import { storageMessage } from "../shared/storage";
import { useAgents, useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { exportDocument, readDocument, saveDocument, reconcileDocument, wordPath } from "../shared/document";
import { diffLines } from "../shared/document-diff";
import { DocumentMarkdown } from "./document-markdown";
import { useCopyPath } from "./copy-path";
import { BarMenu } from "./bar-menu";
import { Loader } from "./loader";
import { afterSave, documentStatus, editsDocument, type DocumentView, type DocumentPatch } from "./workspace";

type Props = Pick<
  PluginWorkspacePanelProps,
  "workspaceId" | "theme" | "host" | "navigation" | "layout"
> & {
  phone?: boolean;
  name: string;
  picker: ReactNode;
  view: DocumentView;
  remember: (patch: DocumentPatch) => void;
  published: (key: string) => void;
  listError: boolean;
};
export type SourceProps = Pick<Props, "view" | "remember" | "theme"> & {
  text: string;
  edit: (text: string) => void;
  save: () => void;
  busy: boolean;
};
export type AskProps = Pick<Props, "theme" | "workspaceId" | "name" | "view" | "remember"> & {
  text: string;
  agentId?: string;
  revision: string;
  disabled: boolean;
};
const Ask: ComponentType<AskProps> | null =
  Platform.OS === "web" ? require("./document-ask.web").Ask : null;
const Source: ComponentType<SourceProps> | null =
  Platform.OS === "web" ? require("./document.web").Source : null;


export function DocumentEditor({
  phone,
  name,
  workspaceId,
  host,
  theme,
  picker,
  view: restored,
  remember,
  published,
  navigation,
  layout,
  listError,
}: Props) {
  // A restored desktop draft must not activate conflict writes on a phone.
  const view: DocumentView = Source
    ? restored
    : { mode: "preview", source: 0, preview: restored.preview };
  const read = useRpc(readDocument);
  const write = useRpc(saveDocument);
  const reconcile = useRpc(reconcileDocument);
  const toWord = useRpc(exportDocument);
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<{
    base: string;
    failed: boolean;
    message: string;
    path?: string;
  }>();
  const copyPath = useCopyPath();
  const cache = useQueryClient();
  const queryKey = ["paseo-artifacts", host.id, workspaceId, "document", name];
  const query = useQuery({
    queryKey,
    queryFn: () => read({ workspaceId, key: name }),
    retry: false,
    refetchInterval: 1500,
  });
  const data = query.data;
  const redirected = useRef(false);
  useEffect(() => {
    if (data && data.key !== name && !redirected.current) {
      redirected.current = true;
      // It is already read, so the tab for its final name starts with it.
      cache.setQueryData(["paseo-artifacts", host.id, workspaceId, "document", data.key], data);
      published(data.key);
    }
  }, [data, name, published, cache, host.id, workspaceId]);
  const [busy, setBusy] = useState(false);
  const [dismissed, dismiss] = useState("");
  const [confirm, setConfirm] = useState("");
  const [compare, setCompare] = useState(false);
  const [note, setNote] = useState("");
  const previous = useRef<string | null>(null);
  const revision = data?.revision;
  const conflict = !!(view.draft && revision && view.draft.base !== revision);
  const showConflict = conflict && dismissed !== revision;
  useEffect(() => {
    if (!revision) return;
    const prior = previous.current;
    previous.current = revision;
    if (prior && prior !== revision && !view.draft && !busy) {
      setNote(
        data?.changeSource === "agent"
          ? "Updated by agent"
          : data?.changeSource === "disk"
            ? "Updated from disk"
            : "",
      );
      void cache.invalidateQueries({ queryKey: ["paseo-artifacts", host.id, "list", workspaceId] });
    }
  }, [revision, view.draft, busy, data?.changeSource, cache, host.id, workspaceId]);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(""), 3500);
    return () => clearTimeout(timer);
  }, [note]);
  useEffect(() => {
    if (!conflict) {
      setCompare(false);
      dismiss("");
      setConfirm("");
    }
  }, [conflict]);
  const { draft, failure } = view;
  const text = draft?.text ?? data?.markdown;
  const ready = typeof text === "string" && (!data || data.key === name);
  const exported = !draft && exportNote?.base === revision ? exportNote : undefined;
  async function exportSaved() {
    if (!revision || draft || busy || exporting) return;
    setExporting(true);
    setExportNote(undefined);
    try {
      const result = await toWord({ workspaceId, key: name, base: revision });
      setExportNote({
        base: revision,
        failed: result.status === "failed",
        message:
          result.status === "failed"
            ? result.message
            : ["Exported " + wordPath(result.file) + ".", ...result.warnings].join(" "),
        path: result.status === "failed" ? undefined : wordPath(result.file),
      });
    } catch {
      setExportNote({
        base: revision,
        failed: true,
        message: "Couldn’t export Word. Check the daemon connection and retry.",
      });
    } finally {
      setExporting(false);
    }
  }
  const edit = (value: string) => {
    setExportNote(undefined);
    const base = draft?.base ?? data?.revision;
    if (!base) return;
    setConfirm("");
    setNote("");
    const clean = data?.revision === base && value === data.markdown;
    remember({
      draft: clean ? undefined : { base, text: value },
      failure: clean ? undefined : failure,
    });
  };
  type Action = "save" | "undo" | "redo" | "take" | "keep";
  async function save(action: Action = "save") {
    if (busy) return;
    dismiss("");
    setConfirm("");
    setNote("");
    if (action === "save" && (!draft || conflict)) return;
    if (action !== "save" && !revision) return;
    if (action === "keep" && confirm !== revision) return;
    const key = name;
    const base = revision!;
    setBusy(true);
    remember({ failure: undefined });
    try {
      const result =
        action === "save"
          ? await write({ workspaceId, key, base: draft!.base, markdown: draft!.text })
          : action === "take" || action === "keep"
            ? await reconcile({ workspaceId, key, base, action, markdown: draft!.text })
            : await reconcile({ workspaceId, key, base, action });
      if (result.status !== "saved") {
        remember({ failure: result });
        if (result.status === "conflict") await query.refetch();
        return;
      }
      previous.current = result.revision;
      await cache.cancelQueries({ queryKey });
      if (data && draft && action !== "take")
        cache.setQueryData(queryKey, { ...data, markdown: draft.text, revision: result.revision });
      if (draft) remember((current) => afterSave(current, draft, result.revision));
      void cache.invalidateQueries({ queryKey: ["paseo-artifacts", host.id, "list", workspaceId] });
      const next = await query.refetch();
      if (next.isError) setNote("Saved. Reconnect to refresh the document.");
      else if (action === "take") setNote("Draft saved in history. Undo restores it.");
    } catch {
      remember({
        failure: {
          status: "failed",
          message: "Couldn’t confirm the change. Check the host connection and retry.",
        },
      });
    } finally {
      setBusy(false);
    }
  }
  const { colors } = theme;
  const muted = { color: colors.foregroundMuted, fontSize: 12 };
  const error = busy
    ? null
    : ((conflict && failure?.status === "conflict" ? null : failure?.message) ??
      (query.isError
        ? storageMessage(query.error) ?? (query.error.message.includes("Document file too large")
          ? "Document file too large. Reduce it to 2 MB or less."
          : "Couldn’t read this document. Check the file and workspace access.")
        : data?.error));
  const chat = view.replacement ?? data?.agentId;
  const waiting = data?.status === "approval";
  const editing = useAgents({ where: (a) => editsDocument(a, workspaceId, name) }).length > 0;
  const status =
    ready && Source ? (
      <Text style={{ ...muted, color: draft ? colors.foreground : colors.foregroundMuted }}>
        {documentStatus({ busy, conflict: !!conflict, draft: !!draft, editing })}
      </Text>
    ) : null;
  const [narrow, setNarrow] = useState(false);
  const compact = layout.compact || narrow;
  const actionButton = (label: string, press: () => void, disabled = false, danger = false) => (
    <Pressable
      accessibilityRole="button"
      disabled={disabled || busy}
      onPress={press}
      style={{
        paddingVertical: 6,
        paddingHorizontal: 9,
        borderRadius: 7,
        backgroundColor: colors.surface2,
        opacity: disabled || busy ? 0.55 : 1,
      }}
    >
      <Text
        style={{
          fontSize: 12,
          color: danger ? colors.statusDanger : colors.foreground,
          fontWeight: "600",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
  const historyButton = (kind: "undo" | "redo", disabled: boolean) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={kind === "undo" ? "Undo" : "Redo"}
      disabled={disabled || busy}
      onPress={() => void save(kind)}
      style={{ padding: 6, borderRadius: 7, opacity: disabled || busy ? 0.45 : 1 }}
    >
      <Icon name={kind === "undo" ? "Undo2" : "Redo2"} size={15} color={colors.foreground} />
    </Pressable>
  );
  return (
    <View
      onLayout={(e) => setNarrow(e.nativeEvent.layout.width < 490)}
      style={{ flex: 1, backgroundColor: colors.surface0 }}
    >
      <View style={{ padding: 10, gap: 8, borderBottomWidth: 1, borderColor: colors.border }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          {picker}
          <View style={{ flex: 1 }} />
          {status}
          {ready && Ask && (
            <>
              {historyButton("undo", !!draft || !data?.undo)}
              {historyButton("redo", !!draft || !data?.redo)}
            </>
          )}
          {view.mode === "source" && actionButton("Preview", () => remember({ mode: "preview" }))}
          {ready && !phone && Ask && revision && (
            <Ask
              {...{ theme, workspaceId, name, view, remember, revision, text }}
              agentId={data?.agentId}
              disabled={busy || !!draft}
            />
          )}
          {ready && Source && draft && (
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => void save()}
              style={{
                paddingHorizontal: 11,
                paddingVertical: 6,
                borderRadius: 7,
                backgroundColor: colors.accent,
              }}
            >
              <Text style={{ ...muted, fontWeight: "600", color: colors.accentForeground }}>
                {conflict ? "Review" : failure ? "Retry" : "Save"}
              </Text>
            </Pressable>
          )}
          {BarMenu && (
            <BarMenu
              label="Artifact actions"
              theme={theme}
              items={[
                view.mode === "source"
                  ? { key: "mode", label: "Show preview", icon: "Eye", press: () => remember({ mode: "preview" }) }
                  : { key: "mode", label: "Edit source", icon: "Pencil", press: () => remember({ mode: "source" }) },
                {
                  key: "export",
                  label: "Export to Word",
                  icon: "Download",
                  disabled: busy || exporting || !revision || !!draft,
                  press: () => void exportSaved(),
                },
              ]}
            />
          )}
        </View>
        {(exporting || (!!note && !draft)) && (
          <Text accessibilityLiveRegion="polite" style={muted}>
            {exporting ? "Exporting…" : note}
          </Text>
        )}
        {exported && (
          <Text
            accessibilityRole={exported.failed ? "alert" : undefined}
            accessibilityLiveRegion="polite"
            selectable
            style={{ ...muted, color: exported.failed ? colors.statusDanger : colors.foreground }}
          >
            {exported.message}
          </Text>
        )}
        {exported?.failed && (
          <View style={{ flexDirection: "row" }}>
            {actionButton("Retry export", () => void exportSaved(), exporting)}
          </View>
        )}
        {exported?.path && (
          <View style={{ flexDirection: "row" }}>
            {actionButton(copyPath.label, () => copyPath.copy(exported.path!))}
          </View>
        )}
        {!!draft && !conflict && (
          <Text style={muted}>
            Unsaved edits keep this tab open. Save to use Ask or export to Word.
          </Text>
        )}
        {showConflict && (
          <View style={{ gap: 6, padding: 8, borderRadius: 8, backgroundColor: colors.surface1 }}>
            <Text
              accessibilityRole="alert"
              style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}
            >
              {data?.changeSource === "agent"
                ? "The agent changed this document."
                : data?.changeSource === "studio"
                  ? "This document was changed in Paseo."
                  : "File changed on disk."}{" "}
              Your draft is still here.
            </Text>
            <Text style={muted}>
              {confirm === revision
                ? "Replace the current version with your draft?"
                : "Take theirs keeps your draft in history. Undo can restore it."}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {actionButton(compare ? "Hide comparison" : "Compare", () => setCompare(!compare))}
              {confirm === revision ? (
                <>
                  {actionButton("Confirm overwrite", () => void save("keep"), false, true)}
                  {actionButton("Cancel", () => setConfirm(""))}
                </>
              ) : (
                <>
                  {actionButton("Keep mine", () => setConfirm(revision!))}
                  {actionButton("Take theirs", () => void save("take"))}
                </>
              )}
              {actionButton("Keep editing", () => {
                dismiss(revision!);
                setCompare(false);
                setConfirm("");
                remember({ mode: "source" });
              })}
            </View>
          </View>
        )}
        {error && (
          <View style={{ gap: 8, padding: 4 }}>
            <Text accessibilityRole="alert" style={{ fontSize: 13, color: colors.statusDanger }}>
              {error}
            </Text>
            {failure && !draft && actionButton("Dismiss", () => remember({ failure: undefined }))}
            {!failure && query.isError && (
              <Pressable accessibilityRole="button" onPress={() => void query.refetch()}>
                <Text style={{ color: colors.accent }}>Retry</Text>
              </Pressable>
            )}
          </View>
        )}
      </View>
      {showConflict && compare && draft && data?.markdown != null ? (
        <Comparison draft={draft.text} disk={data.markdown} theme={theme} compact={compact} />
      ) : ready ? (
        <>
          {Source && <Source {...{ text, view, remember, theme, edit, save, busy }} />}
          {(view.mode === "preview" || !Source) && (
            <Page key={view.mode} {...{ view, remember, theme, layout, phone }} markdown={text} />
          )}
        </>
      ) : (
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: 20 }}>
          {waiting ? (
            <Text style={{ color: colors.foreground }}>
              Approval needed. Review the document request in chat.
            </Text>
          ) : (
            !error && (
              <Loader
                theme={theme}
                text={
                  data?.status === "working" || (!data && name.startsWith("pending-"))
                    ? "Writing document…"
                    : undefined
                }
              />
            )
          )}
        </View>
      )}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          padding: 12,
          borderTopWidth: 1,
          borderColor: colors.border,
        }}
      >
        <Text style={{ ...muted, flex: 1 }} numberOfLines={1}>
          {listError
            ? "Couldn’t refresh file list"
            : !ready && name.startsWith("pending-")
              ? (data?.title ?? "New document")
              : name}
        </Text>
        {chat && navigation && (layout.compact || waiting || error) ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => navigation.openAgent({ agentId: chat })}
          >
            <Text style={{ ...muted, color: colors.accent }}>Open chat</Text>
          </Pressable>
        ) : (
          <Text style={muted}>{Source ? "Markdown" : "Read only"}</Text>
        )}
      </View>
    </View>
  );
}

function Comparison({
  draft,
  disk,
  theme,
  compact,
}: Pick<Props, "theme"> & { draft: string; disk: string; compact: boolean }) {
  const diff = useMemo(() => diffLines(draft, disk), [draft, disk]);
  const { colors } = theme;
  const code = { color: colors.foreground, fontFamily: "monospace", fontSize: 13, lineHeight: 20 };
  const muted = { color: colors.foregroundMuted, fontSize: 12 };
  const marks = {
    added: { sign: "+", label: "Added", color: colors.statusSuccess },
    removed: { sign: "−", label: "Removed", color: colors.statusDanger },
    changed: { sign: "~", label: "Changed", color: colors.statusWarning },
  };
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12, padding: 10 }}>
        {diff.note && (
          <Text accessibilityLiveRegion="polite" style={{ fontSize: 13, color: colors.foreground }}>
            {diff.note}
          </Text>
        )}
        {"tooLarge" in diff ? (
          <Text accessibilityLiveRegion="polite" style={muted}>
            Too large to highlight changes. Both versions are shown in full.
          </Text>
        ) : !diff.note && (
          <>
            <Text style={muted}>Changes on disk</Text>
            {Object.values(marks).map(({ sign, label, color }) => (
              <Text key={label} style={{ fontSize: 12, color: colors.foreground }}>
                <Text style={{ color, fontWeight: "700" }}>{sign}</Text> {label}
              </Text>
            ))}
          </>
        )}
      </View>
      <View style={{
        flex: 1, flexDirection: compact ? "column" : "row", gap: 1, backgroundColor: colors.border,
      }}>
        {(["draft", "disk"] as const).map(side => (
          <View key={side} style={{ flex: 1, padding: 10, gap: 8, backgroundColor: colors.surface0 }}>
            <Text accessibilityRole="header" style={{ ...muted, fontWeight: "600" }}>
              {side === "draft" ? "Your draft" : "On disk"}
            </Text>
            <ScrollView style={{ flex: 1 }}>
              {"tooLarge" in diff ? (
                <Text selectable style={code}>{side === "draft" ? draft : disk}</Text>
              ) : diff.rows.map((row, index) => {
                const value = row[side];
                if (value === null) return compact ? null : <View key={index} style={{ height: 20 }} />;
                const mark = row.kind === "same" ? undefined : marks[row.kind];
                const hint = row.hint?.[side];
                return (
                  <View
                    key={index}
                    role={mark && "group"}
                    accessibilityLabel={mark && mark.label + " on disk" + (value ? "" : ", blank line") +
                      (hint ? ", " + hint : "")}
                    style={{ flexDirection: "row", minHeight: 20 }}
                  >
                    {mark && (
                      <View style={{
                        position: "absolute", top: 0, bottom: 0, left: 0, right: 0,
                        backgroundColor: mark.color, opacity: 0.12,
                      }} />
                    )}
                    <Text aria-hidden selectable={false} style={{
                      ...code, width: 22, textAlign: "center", fontWeight: "700",
                    }}>
                      {mark?.sign}
                    </Text>
                    <View style={{ flex: 1 }}>
                      <Text selectable style={code}>{value}</Text>
                      {hint && <Text selectable={false} style={{ ...muted, lineHeight: 20 }}>{hint}</Text>}
                    </View>
                  </View>
                );
              })}
            </ScrollView>
          </View>
        ))}
      </View>
    </View>
  );
}

function Page({
  view,
  remember,
  theme,
  markdown,
  layout,
  phone,
}: Pick<Props, "view" | "remember" | "theme" | "layout" | "phone"> & { markdown: string }) {
  const scroll = useRef<ScrollView>(null);
  const restore = useRef(view[view.mode]);
  const last = useRef({ width: 0, height: 0, y: 0 });
  return (
    <ScrollView
      ref={scroll}
      testID="document-scroll"
      // The browser can anchor to an intermediate narrow layout while
      // Paseo moves its sidebar. Keep one reading position across the change.
      style={{ flex: 1, ...(phone && Platform.OS === "web" && { overflowAnchor: "none" }) }}
      scrollEventThrottle={80}
      onContentSizeChange={(width, height) => {
        if (!width || !height) return;
        const old = last.current;
        // Rotation may lay out several intermediate widths before a scroll
        // event arrives. Advance the offset with each measurement.
        const resized = phone && Platform.OS !== "web" && old.width && old.width !== width;
        const y = resized ? readingOffset(old.y, old.height, height) : old.y;
        last.current = { width, height, y };
        if (resized) scroll.current?.scrollTo({ y, animated: false });
        if (restore.current > 0) {
          scroll.current?.scrollTo({ y: restore.current, animated: false });
          restore.current = 0;
        }
      }}
      onScroll={(event) => {
        const y = Math.max(0, event.nativeEvent.contentOffset.y);
        last.current.y = y;
        if (y !== view[view.mode]) remember({ [view.mode]: y });
      }}
      contentContainerStyle={{
        width: "100%",
        maxWidth: 800,
        alignSelf: "center",
        padding: layout.compact ? 18 : 32,
        paddingBottom: 64,
      }}
    >
      {view.mode === "preview" ? (
        <DocumentMarkdown theme={theme}>{markdown}</DocumentMarkdown>
      ) : (
        <Text
          selectable
          style={{
            color: theme.colors.foreground,
            fontFamily: "monospace",
            fontSize: 14,
            lineHeight: 22,
          }}
        >
          {markdown}
        </Text>
      )}
    </ScrollView>
  );
}
