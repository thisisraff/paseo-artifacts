import { storageMessage } from "../shared/storage";
import { BoardReader } from "./board-reader";
import { fileTitle, formatKeys, formats, type Format } from "../shared/library";
import { projectless, projectNeeded } from "./destinations";
import { designStatus } from "./design-status";
import { Loader } from "./loader";
import { editDesign } from "../shared/edit";
import { chatForDesign, type CanvasState, type Target } from "./workspace";
import { Select } from "@getpaseo/plugin/client/ui";
import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useRpc, useWorkspace, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import type { CanvasProps, PickerProps, PosterRef } from "./canvas-types";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type ComponentType } from "react";
import { Platform, Text, View, Pressable, TextInput } from "react-native";

import { createArtifact, readDesign, reposition } from "../shared/creation";
import { DispatchFailure, newKey } from "../shared/new-artifact";
import { artifactsIcon } from "../shared/icon";

// Keep the browser implementation out of the native module graph at runtime.
const web: {
  Canvas: ComponentType<CanvasProps>;
  WebPicker: ComponentType<PickerProps>;
  Poster: ComponentType<{ address: PosterRef; height: number; children?: React.ReactNode }>;
} | null = Platform.OS === "web" ? require("./canvas.web") : null;
const Canvas = web?.Canvas;
const Apps: typeof Canvas = Platform.OS === "web" ? require("./app.web").Apps : undefined;
const Slides: typeof Canvas = Platform.OS === "web" ? require("./slides.web").Slides : undefined;
export const LibraryPoster = web?.Poster;
export function FilePicker({ theme, value, options, onSelect }: PickerProps) {
  return web ? (
    <web.WebPicker theme={theme} value={value} options={options} onSelect={onSelect} />
  ) : (
    <Select
      title="Artifact file"
      icon={artifactsIcon}
      value={value}
      options={options}
      onValueChange={({ value }) => onSelect(value)}
    />
  );
}
type BriefProps = {
  format: Format;
  onFormat: (format: Format) => void;
  draft: string;
  onDraft: (text: string) => void;
  theme: PluginTheme;
  workspaceId: string;
  agentId?: string;
  onCreated: (
    agentId: string,
    key: string,
    workspaceId: string,
    submitted: string,
    format: Format,
  ) => void;
};
export function Brief({
  format,
  onFormat,
  theme,
  workspaceId,
  agentId,
  onCreated,
  draft: brief,
  onDraft: setBrief,
}: BriefProps) {
  const create = useRpc(createArtifact);
  const barred = useWorkspace(workspaceId, projectless);
  // One artifact, however often its brief is sent. The next one gets its own.
  const [key, renew] = useState(newKey);
  const submit = useMutation({
    mutationFn: async ({ brief, format }: { brief: string; format: Format }) => {
      const result = await create({ workspaceId, key, brief, format, agentId });
      if (result.status === "failed") throw new DispatchFailure(result.reason);
      return result;
    },
    onSuccess: ({ agentId, key }, submitted) => {
      renew(newKey);
      onCreated(agentId, key, workspaceId, submitted.brief, submitted.format);
    },
  });
  const { colors, fontSize } = theme;
  const text = { color: colors.foreground, fontSize: fontSize?.base ?? 14 };
  const disabled = !brief.trim() || submit.isPending || !agentId || !!barred;
  return (
    <View style={{ gap: 10 }}>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignSelf: "flex-start",
          gap: 2,
          padding: 3,
          backgroundColor: colors.surface2,
          borderRadius: 9,
        }}
      >
        {formatKeys.map((type) => (
          <Pressable
            key={type}
            accessibilityRole="radio"
            aria-checked={format === type}
            accessibilityState={{ checked: format === type }}
            disabled={submit.isPending}
            onPress={() => onFormat(type)}
            style={{
              borderRadius: 7,
              backgroundColor: type === format ? colors.surface0 : "transparent",
              paddingHorizontal: 14,
              paddingVertical: 5,
            }}
          >
            <Text
              style={{
                ...text,
                color: type === format ? colors.foreground : colors.foregroundMuted,
                fontWeight: type === format ? "600" : "400",
              }}
            >
              {formats[type]}
            </Text>
          </Pressable>
        ))}
      </View>
      <TextInput
        accessibilityLabel={formats[format] + " brief"}
        placeholder={"Describe the " + formats[format].toLowerCase() + " you want…"}
        placeholderTextColor={colors.foregroundMuted}
        value={brief}
        onChangeText={setBrief}
        maxLength={8000}
        multiline
        editable={!submit.isPending}
        style={{
          ...text,
          minHeight: 92,
          padding: 14,
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: 12,
          textAlignVertical: "top",
        }}
      />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <Pressable
          accessibilityRole="button"
          disabled={disabled}
          onPress={() => submit.mutate({ brief, format })}
          style={{
            borderRadius: 8,
            paddingHorizontal: 16,
            paddingVertical: 10,
            backgroundColor: disabled ? colors.surface2 : colors.accent,
          }}
        >
          <Text
            style={{
              ...text,
              fontWeight: "600",
              color: disabled ? colors.foregroundMuted : colors.accentForeground,
            }}
          >
            {submit.isPending ? "Starting…" : "Create " + format}
          </Text>
        </Pressable>
        <Text style={{ color: colors.foregroundMuted, fontSize: fontSize?.sm ?? 13, flexShrink: 1 }}>
          {barred ? projectNeeded : agentId ? "Uses this chat" : "Starts a new chat"}
        </Text>
      </View>
      {submit.isError && (
        <Text accessibilityRole="alert" style={{ ...text, color: colors.statusDanger }}>
          {submit.error instanceof DispatchFailure
            ? submit.error.message
            : `Couldn’t start the ${format}. Check your model, tool settings and workspace access, then retry when idle.`}
        </Text>
      )}
    </View>
  );
}

type EditorProps = PluginWorkspacePanelProps<Target> &
  Pick<CanvasProps, "replacement" | "chooseReplacement"> & {
    agentId?: string;
    initial?: CanvasState;
    remember: (state: CanvasState) => void;
    files: PickerProps["options"];
    listError: boolean;
    selectFile: (value: string) => void;
    draft: string;
    onDraft: (text: string) => void;
    format: Format;
    onFormat: BriefProps["onFormat"];
    onCreated: BriefProps["onCreated"];
  };
export function Editor({
  replacement,
  chooseReplacement,
  agentId,
  theme,
  params,
  workspaceId,
  host,
  navigation,
  layout,
  initial,
  remember,
  files,
  listError,
  selectFile,
  draft,
  onDraft,
  format,
  onFormat,
  onCreated,
}: EditorProps) {
  const key = params.design;
  const move = useRpc(reposition);
  const edit = useRpc(editDesign);
  const read = useRpc(readDesign);

  const running = useAgent(replacement ?? agentId ?? "", (a) => a.status === "running");
  const board = useQuery({
    queryKey: ["paseo-artifacts", host.id, workspaceId, key],
    enabled: !!Canvas && !!key,
    queryFn: () => read({ workspaceId, key: key! }),
    // Never start an old program from the query cache when reopening a file.
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      running ||
      query.state.data?.status === "working" ||
      query.state.data?.status === "approval" ||
      query.state.error
        ? 1500
        : 5000,
  });
  const { colors, fontSize } = theme;
  const text = { color: colors.foreground, fontSize: fontSize?.base ?? 14 };

  const data = board.data;
  const chatId = chatForDesign(agentId, replacement, data);
  const agent = useAgent(chatId ?? "", (a) =>
    a.workspaceId === workspaceId ? { title: a.title || a.provider, status: a.status } : null,
  );
  const pages = data?.boards.filter((b) => b.html || b.error || b.source) ?? [];
  const error = board.isError
    ? storageMessage(board.error) ?? "Couldn’t read the design. Check design.json. Retrying automatically."
    : (data?.error ?? null);
  const value = key ?? "brief:" + agentId;
  const options = files.map((f) =>
    !f.disabled && f.value === key && data?.title ? { ...f, label: fileTitle(f.value, data.title) } : f,
  );
  if (!options.some((f) => f.value === value))
    options.unshift({ value, label: key ? fileTitle(key, data?.title ?? key) : "New design" });
  const filePicker = { theme, value, options, onSelect: selectFile };
  const picker = <FilePicker {...filePicker} />;
  if (!Canvas)
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
        <View style={{ paddingHorizontal: 12, paddingVertical: 8 }}>{picker}</View>
        {key ? (
          <BoardReader
            key={key}
            file={key}
            workspaceId={workspaceId}
            hostId={host.id}
            theme={theme}
          />
        ) : (
          <Text style={{ ...text, padding: 12 }}>Choose a file to view in Artifacts.</Text>
        )}
      </View>
    );
  const Surface =
    data?.kind === "deck" ? Slides : pages.some((b) => b.mode === "component") ? Apps : Canvas;
  const approval = data?.status === "approval";
  const waiting = !!key && !error && !pages.length && (!data || data.status === "working");
  const status = (listError ||
    error ||
    data?.status !== "ready" ||
    !pages.length ||
    (layout.compact && agent)) && (
    <View
      style={{
        paddingHorizontal: 12,
        paddingVertical: 5,
        gap: 6,
        borderTopWidth: 1,
        borderColor: colors.border,
      }}
    >
      {listError && (
        <Text accessibilityRole="alert" style={{ ...text, color: colors.statusDanger }}>
          Couldn’t list files. Retrying automatically.
        </Text>
      )}
      {key && error && (
        <Text accessibilityRole="alert" style={{ ...text, color: colors.statusDanger }}>
          {error}
        </Text>
      )}
      {approval && (
        <Text accessibilityRole="alert" style={{ ...text, fontWeight: "600" }}>
          Approval needed. Review the tool request in chat.
        </Text>
      )}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 24 }}>
        {key && !error && !approval && !waiting && (
          <Text style={{ fontSize: 12, color: colors.foregroundMuted, flexShrink: 1 }}>
            {designStatus(data, pages.length)}
          </Text>
        )}
        <View style={{ flex: 1 }} />
        {chatId && (
          <Text
            numberOfLines={1}
            style={{ color: colors.foregroundMuted, fontSize: 12, flexShrink: 1 }}
          >
            {agent ? agent.title : "Chat unavailable"}
          </Text>
        )}
        {chatId &&
          agent &&
          navigation &&
          (approval || layout.compact || data?.status === "interrupted") && (
            <Pressable
              accessibilityRole="button"
              onPress={() => navigation.openAgent({ agentId: chatId })}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 7,
                backgroundColor: colors.accent,
              }}
            >
              <Text style={{ fontSize: 13, color: colors.accentForeground }}>Open chat</Text>
            </Pressable>
          )}
      </View>
    </View>
  );
  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      {Surface && key && data && pages.length ? (
        <Surface
          hostId={host.id}
          key={key}
          picker={picker}
          status={status}
          initial={initial}
          remember={remember}
          boards={pages}
          theme={theme}
          revision={data.revision}
          owner={data.owner ?? agentId}
          replacement={replacement}
          chooseReplacement={chooseReplacement}
          changeSource={data.changeSource}
          workspaceId={workspaceId}
          fileKey={key}
          pins={data.pins}
          refresh={async () => (await board.refetch()).data?.revision}
          undoAgent={data.undoAgent}
          redoAgent={data.redoAgent}
          controls={data.controls}
          undo={data.undo}
          redo={data.redo}
          edit={async (action, revision) => {
            const result = await edit({ workspaceId, key, revision, edit: action });
            const refreshed = await board.refetch();
            return { ...result, revision: refreshed.data?.revision };
          }}
          save={async (position, revision) => {
            try {
              await move({ workspaceId, key, revision, ...position });
            } finally {
              await board.refetch();
            }
          }}
        />
      ) : (
        <>
          <View style={{ flex: 1, padding: 12, gap: 14 }}>
            {picker}
            {!key && agentId ? (
              <Brief
                key={agentId}
                workspaceId={workspaceId}
                agentId={agentId}
                theme={theme}
                format={format}
                onFormat={onFormat}
                draft={draft}
                onDraft={onDraft}
                onCreated={onCreated}
              />
            ) : null}
            {waiting && (
              // Until the design is read, a busy chat is the sign that it is being made.
              <Loader theme={theme} text={data ? designStatus(data, 0) : running ? "" : undefined} />
            )}
          </View>
          {status}
        </>
      )}
    </View>
  );
}
