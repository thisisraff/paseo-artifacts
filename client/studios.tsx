import { isPhone, phoneScreen } from "./phone";
import { useGalleryOpen } from "./gallery-open";
import type { PluginClientContext, PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { ComposerPill, Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import {
  useWorkspace,
  useWorkspaceLayout,
  useAgent,
  type PluginChatFooterItemProps,
  useRpc,
  useSettings,
  useTabState,
} from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { type ComponentType, useCallback, useEffect, useLayoutEffect, useState } from "react";
import { creating } from "../shared/settings";
import { displayFormat, fileTitle, formats, formatTable, listArtifacts, storedFormat, type StoredFormat } from "../shared/library";
import {
  chatArtifact,
  pillTarget,
  fileTarget,
  changeBrief,
  changeDocument,
  changeFile,
  changeSheet,
  panel,
  reveal,
  besideChat,
  reuseChooser,
  sessionSchema,
  showing,
  type OpenStudio,
  type Target,
  type CanvasState,
} from "./workspace";
import { projectless } from "./destinations";
import { Editor, FilePicker, LibraryPoster } from "./editor";
import { DocumentEditor } from "./document";
import { Chooser } from "./chooser";
import { SpreadsheetEditor } from "./spreadsheet";
import { artifactsIcon } from "../shared/icon";

const editors = {
  design: Editor,
  document: DocumentEditor,
  spreadsheet: SpreadsheetEditor,
} satisfies Record<
  StoredFormat,
  ComponentType<never>
>;

export function studios(client: PluginClientContext) {
  let cancel: (() => void) | undefined;
  const open: OpenStudio = (workspace, target) => {
    cancel?.();
    cancel = reveal(client.workspaceLayout(workspace), target, async () => {
      const { entries } = await client.paseo.agents.list({
        filter: { workspaceId: workspace, includeArchived: false },
        includeBackground: false,
        page: { limit: 1 },
      });
      return entries.length > 0;
    });
  };
  const removeCard = client.addChatFooterItem({
    id: "artifact-card",
    Component: (props) => <ChatCard {...props} open={open} />,
  });
  const dispose = client.addWorkspacePanel({
    ...panel,
    Component: (props) => (
      <Workspace
        {...props}
        key={JSON.stringify([props.host.id, props.workspaceId, props.tab.id])}
        open={open}
      />
    ),
  });
  return {
    open,
    dispose: () => {
      cancel?.();
      removeCard();
      dispose();
    },
  };
}

export function ArtifactPill({
  workspaceId,
  agentId,
  open,
}: {
  workspaceId: string;
  agentId: string;
  open: OpenStudio;
}) {
  const settings = useSettings(creating);
  const link = useAgent(agentId, (a) => a.metadata["paseo-artifacts.latest"]);
  const list = useRpc(listArtifacts);
  if (settings.status !== "ready" || !settings.values.pill) return null;
  return (
    <ComposerPill
      icon={artifactsIcon}
      label="Artifact"
      title="Create an artifact"
      onPress={() => {
        // An unreadable list still opens a brief for this chat.
        const files = link ? list({ workspaceId }).catch(() => []) : Promise.resolve([]);
        void files.then((items) => open(workspaceId, pillTarget(link, workspaceId, agentId, items)));
      }}
    />
  );
}

function ChatCard({
  layout,
  openScreen,
  agentId,
  host,
  theme,
  open,
}: PluginChatFooterItemProps & { open: OpenStudio }) {
  const agent = useAgent(agentId, (a) => ({
    workspaceId: a.workspaceId,
    link: a.metadata["paseo-artifacts.latest"],
    running: a.status === "running",
  }));
  const workspaceId = agent?.workspaceId ?? "";
  const project = useWorkspace(workspaceId, (w) => w.projectDisplayName);
  const list = useRpc(listArtifacts);
  const files = useQuery({
    queryKey: ["paseo-artifacts", host.id, "list", workspaceId],
    enabled: !!agent?.link && !!workspaceId,
    queryFn: () => list({ workspaceId }),
    retry: false,
    refetchInterval: agent?.running ? 5000 : false,
  });
  const file = chatArtifact(agent?.link, workspaceId, agentId, files.data ?? []);
  const shown = useWorkspaceLayout(workspaceId, (layout) => !!file && showing(layout, file.type, file.key));
  const phone = isPhone(layout);
  if (!file || files.isError || (shown && !phone)) return null;
  const c = theme.colors;
  const badge = (
    <View
      style={{
        width: 78,
        height: 52,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 6,
        backgroundColor: c.surface2,
      }}
    >
      <Icon
        name={formatTable[displayFormat(file)].icon}
        size={22}
        color={c.foregroundMuted}
      />
    </View>
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={"Open artifact " + file.title}
      onPress={() => phone
        ? openScreen(phoneScreen(workspaceId, file.type, file.key, file.title, agentId))
        : open(workspaceId, fileTarget(file.type, file.key, agentId))}
      style={({ pressed }) => ({
        maxWidth: 400,
        width: "100%",
        // Paseo leaves room below this, but none above.
        marginTop: 16,
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderWidth: 1,
        borderColor: c.border,
        borderRadius: 14,
        backgroundColor: pressed ? c.surface2 : c.surface1,
      })}
    >
      {file.poster && LibraryPoster ? (
        <LibraryPoster
          address={{ hostId: host.id, workspaceId, key: file.key, board: file.poster }}
          height={52}
        >
          {badge}
        </LibraryPoster>
      ) : (
        badge
      )}
      <View style={{ flex: 1, gap: 4 }}>
        <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, fontWeight: "600" }}>
          {file.title}
        </Text>
        <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12 }}>
          {project ? project + "   ·   " : ""}Open artifact
        </Text>
      </View>
      <Icon name="Maximize" size={15} color={c.foreground} />
    </Pressable>
  );
}

const empty = sessionSchema.parse({});
function Workspace(props: PluginWorkspacePanelProps<Target> & { open: OpenStudio }) {
  const { params, tab, workspaceId, host, open } = props;
  const { design, document, spreadsheet, chat } = params;
  const choosing = !design && !document && !spreadsheet && !chat;
  useGalleryOpen(workspaceId, design, document, props.revision, spreadsheet);
  const [restored, write] = useTabState(tab, sessionSchema, empty);
  // Functional updates keep a late save or brief completion scoped to its own key.
  const [session, update] = useState(restored);
  const layout = useWorkspaceLayout(workspaceId);
  const { setModified, setTitle, id, state } = tab;
  const { compact } = props.layout;
  useLayoutEffect(() => {
    if (choosing && reuseChooser(layout, { id, state })) return;
    if (choosing && !compact) besideChat(layout, { id, state });
    write(session);
    setModified(
      Object.keys(session.briefs).length > 0 ||
        Object.values(session.documents).some((doc) => !!doc.draft) ||
        Object.values(session.sheets).some((sheet) => !!sheet.draft) ||
        Object.values(session.files).some(({ canvas }) => {
          const pending = canvas?.editing?.pending;
          const refused =
            pending?.phase === "conflict" && ["undo", "redo"].includes(pending.action.kind);
          return !!(canvas?.draft || canvas?.editing?.comment || (pending && !refused));
        }),
    );
  }, [session, write, setModified, choosing, compact, layout, id, state]);
  useEffect(() => {
    if (design && chat) update((old) => changeFile(old, design, { chat }));
  }, [design, chat]);
  const remember = useCallback(
    (canvas: CanvasState) => {
      if (design) update((old) => changeFile(old, design, { canvas }));
    },
    [design],
  );
  const list = useRpc(listArtifacts);
  const barred = useWorkspace(workspaceId, projectless);
  const files = useQuery({
    queryKey: ["paseo-artifacts", host.id, "list", workspaceId],
    queryFn: () => list({ workspaceId }),
    retry: false,
    enabled: !choosing && !barred,
    refetchInterval: 5000,
  });
  const shown = files.data?.find((f) => f.key === (design ?? document ?? spreadsheet));
  const title = shown && !shown.broken ? fileTitle(shown.key, shown.title) : null;
  useEffect(() => setTitle(title), [setTitle, title]);
  if (choosing)
    return (
      <Chooser
        {...props}
        select={(type, key, title) => isPhone(props.layout)
          ? props.openScreen(phoneScreen(workspaceId, storedFormat(type), key, title))
          : open(workspaceId, fileTarget(type, key))}
        create={() => props.openScreen({ screenId: "artifacts-library", params: { createIn: workspaceId } })}
      />
    );
  const options = (files.data ?? [])
    .filter((f) => !f.broken || f.type === "design")
    .map((f) => ({
      value: f.key,
      ...(f.broken ? { disabled: true } : {}),
      ...(f.poster
        ? { poster: { hostId: host.id, workspaceId, key: f.key, board: f.poster } }
        : {}),
      label: f.broken
        ? f.key + " · " + (f.newer ? "Made with a newer Artifacts" : "Broken design")
        : f.type === "design" ? fileTitle(f.key, f.title) : f.title + " · " + formats[f.type],
    }));
  // Even a removed or unreadable document must remain reachable while dirty.
  for (const [key, document] of Object.entries(session.documents)) {
    if (!document.draft) continue;
    const item = options.find((o) => o.value === key);
    if (item) item.label = "● " + item.label;
    else options.push({ value: key, label: "● " + key });
  }
  // A brief is scoped to its own conversation even when several chats have drafts.
  for (const id of new Set([
    ...Object.keys(session.briefs),
    ...(!design && !document && !spreadsheet && chat ? [chat] : []),
  ])) {
    options.push({
      value: "brief:" + id,
      label: "New " + (session.briefFormats[id] ?? "design") + " · " + id.slice(-8),
    });
  }
  function selectFile(value: string) {
    if (options.some((option) => option.value === value && option.disabled)) return;
    if (value.startsWith("brief:")) open(workspaceId, { chat: value.slice(6) });
    else {
      const item = files.data?.find((entry) => entry.key === value);
      if (item) open(workspaceId, fileTarget(item.type, value));
      else if (session.documents[value]?.draft) open(workspaceId, { document: value });
    }
  }
  if (spreadsheet) {
    if (!options.some((f) => f.value === spreadsheet))
      options.unshift({ value: spreadsheet, label: spreadsheet });
    const view = session.sheets[spreadsheet] ?? {};
    return (
      <editors.spreadsheet
        {...props}
        key={spreadsheet}
        name={spreadsheet}
        view={view}
        agentId={chat ?? view.chat}
        listError={files.isError}
        picker={
          <FilePicker
            theme={props.theme}
            value={spreadsheet}
            options={options}
            onSelect={selectFile}
          />
        }
        remember={(patch) =>
          update((old) =>
            changeSheet(
              old,
              spreadsheet,
              typeof patch === "function" ? patch(old.sheets[spreadsheet] ?? {}) : patch,
            ),
          )
        }
      />
    );
  }
  if (document) {
    if (!options.some((f) => f.value === document))
      options.unshift({
        value: document,
        label: /^pending-[a-f0-9]{8}\.md$/.test(document) ? "New document" : document,
      });
    const view = session.documents[document] ?? { mode: "preview", source: 0, preview: 0 };
    return (
      <editors.document
        {...props}
        key={document}
        name={document}
        view={view}
        listError={files.isError}
        picker={
          <FilePicker
            theme={props.theme}
            value={document}
            options={options}
            onSelect={selectFile}
          />
        }
        published={(key) => {
          void files.refetch();
          open(workspaceId, { document: key, chat });
        }}
        remember={(patch) =>
          update((old) => {
            const current = old.documents[document] ?? view;
            return {
              ...old,
              documents: { ...old.documents, [document]: changeDocument(current, patch) },
            };
          })
        }
      />
    );
  }
  const file = design ? session.files[design] : undefined;
  return (
    <editors.design
      {...props}
      agentId={chat ?? file?.chat}
      initial={file?.canvas}
      replacement={file?.replacement}
      chooseReplacement={(id) => {
        if (design) update((old) => changeFile(old, design, { replacement: id || undefined }));
      }}
      remember={remember}
      files={options}
      listError={files.isError}
      selectFile={selectFile}
      format={chat ? (session.briefFormats[chat] ?? "design") : "design"}
      onFormat={(format) => {
        if (chat)
          update((old) => ({ ...old, briefFormats: { ...old.briefFormats, [chat]: format } }));
      }}
      draft={chat ? (session.briefs[chat] ?? "") : ""}
      onDraft={(text) => {
        if (chat) update((old) => changeBrief(old, chat, text));
      }}
      onCreated={(agentId, key, _workspace, submitted, format) => {
        update((old) => {
          const next = old.briefs[agentId] === submitted ? changeBrief(old, agentId, "") : old;
          return storedFormat(format) === "design"
            ? changeFile(next, key, { chat: agentId })
            : format === "spreadsheet"
              ? changeSheet(next, key, { chat: agentId })
              : next;
        });
        void files.refetch();
        open(workspaceId, fileTarget(format, key, agentId));
      }}
    />
  );
}
