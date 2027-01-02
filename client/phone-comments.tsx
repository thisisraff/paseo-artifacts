import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, useRpc } from "@getpaseo/plugin/client";
import { useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  useWindowDimensions,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import type { ReaderComments } from "../shared/board-view";
import { feedback, sendComments, type FeedbackAction, type Pin } from "../shared/feedback";
import { storageMessage } from "../shared/storage";
import { saveComment } from "./phone";
import { pinStatus } from "./pins";
import type { Picked } from "./reader-picks";
import { chatForDesign, useAskChat } from "./workspace";

export type Selection = { revision: string } & (
  | { target: Picked | null }
  | { pin: number; generation?: number }
);
export type CommentDraft = { selection: Selection; text: string; id: string };
type Props = {
  drafts?: CommentDraft[];
  remember: (drafts: CommentDraft[]) => void;
  offset: number;
  theme: PluginTheme;
  workspaceId: string;
  file: string;
  chat?: string;
  data?: ReaderComments;
  offline: boolean;
  preview: () => void;
  selection?: Selection;
  select: (selection?: Selection) => void;
  refresh: (edit?: Extract<Selection, { pin: number }>) => Promise<string | undefined>;
};

function Button({
  theme,
  label,
  press,
  disabled,
  danger,
}: {
  theme: PluginTheme;
  label: string;
  press: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  const c = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={press}
      style={{
        paddingHorizontal: 12,
        minHeight: 44,
        justifyContent: "center",
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text style={{ color: danger ? c.statusDanger : c.accent, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

function Chat({ id, theme, press }: { id: string; theme: PluginTheme; press: () => void }) {
  const name = useAgent(id, (a) => a.title || a.provider);
  return <Button theme={theme} label={(name || "Chat") + " · " + id.slice(-8)} press={press} />;
}

function sameTarget(a: Selection, b: Selection) {
  if ("pin" in a || "pin" in b) return "pin" in a && "pin" in b && a.pin === b.pin;
  return (
    !!a.target &&
    !!b.target &&
    a.target.board === b.target.board &&
    a.target.element === b.target.element &&
    JSON.stringify(a.target.descriptor) === JSON.stringify(b.target.descriptor)
  );
}

export function PhoneComments(props: Props) {
  const drafts = props.drafts ?? [];
  const { theme, data, workspaceId, file, chat, offline, preview, selection } = props;
  const c = theme.colors;
  const [replacement, choose] = useState<string>();
  const { agents, agentId, unsure } = useAskChat(
    workspaceId,
    chatForDesign(
      chat,
      replacement,
      data && {
        status: data.status ?? "ready",
        owner: data.owner,
        generationAgentId: data.generationAgentId,
      },
    ),
  );
  const busy = useAgent(
    agentId ?? "",
    (a) =>
      a.status === "running" || a.status === "initializing" || a.attentionReason === "permission",
  );
  const send = useRpc(sendComments);
  const [sending, setSending] = useState(false);
  const [sent, delivered] = useState<string>();
  const [error, fail] = useState<string>();
  const count = data?.pins.filter((p) => !p.sent).length ?? 0;
  const waiting = !!data && sent === data.revision;
  const disabled = !agentId || !count || !!busy || offline || sending || waiting;
  async function submit() {
    if (!agentId || !data || disabled) return;
    setSending(true);
    fail(undefined);
    try {
      await send({ workspaceId, key: file, agentId, revision: data.revision });
      delivered(data.revision);
    } catch (e) {
      fail(storageMessage(e) ?? "Couldn’t send. Check the chat and try again.");
    } finally {
      setSending(false);
      void props.refresh();
    }
  }
  const pending = selection && drafts.find((d) => sameTarget(d.selection, selection));
  const resume = drafts.find(({ selection: saved }) =>
    "pin" in saved
      ? data?.pins.some((p) => p.pin === saved.pin && p.board === data.board)
      : !data || saved.target?.board === data.board,
  );
  const missing = selection && "target" in selection && !selection.target;
  const notice =
    error ??
    (missing
      ? "Tap an element on this board."
      : waiting
        ? "Sent to chat."
        : busy
          ? "Wait for this chat to finish."
          : count && !agentId
            ? unsure
              ? "Open the linked chat in Paseo or choose another chat."
              : agents.length
                ? "Choose a chat to send comments."
                : "Start a chat in this workspace, then return to Comments."
            : undefined);
  const pin =
    selection && "pin" in selection ? data?.pins.find((p) => p.pin === selection.pin) : undefined;
  return (
    <>
      <View style={{ backgroundColor: c.surface0, borderTopWidth: 1, borderColor: c.border }}>
        {!!notice && (
          <Text
            style={{ color: c.foreground, paddingTop: 6, paddingHorizontal: 12, fontSize: 13 }}
            accessibilityLiveRegion="polite"
          >
            {notice}
          </Text>
        )}
        {count > 0 && !agentId && agents.length > 0 && (
          <ScrollView horizontal style={{ maxHeight: 44 }}>
            {agents.map(({ id }) => (
              <Chat
                key={id}
                id={id}
                theme={theme}
                press={() => {
                  choose(id);
                  fail(undefined);
                }}
              />
            ))}
          </ScrollView>
        )}
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Button theme={theme} label="Preview" press={preview} disabled={sending} />
          <View style={{ flex: 1 }} />
          {resume && !selection && (
            <Button theme={theme} label="Draft" press={() => props.select(resume.selection)} />
          )}
          <Button
            theme={theme}
            label={sending ? "Sending…" : `Send ${count} comment${count === 1 ? "" : "s"}`}
            press={submit}
            disabled={disabled}
          />
        </View>
      </View>
      {selection && !missing && !sending && (
        <Composer
          {...props}
          selection={pending?.selection ?? selection}
          pending={pending}
          pin={pin}
        />
      )}
    </>
  );
}

function Composer({
  pending,
  drafts = [],
  remember,
  offset,
  selection,
  pin,
  select,
  workspaceId,
  file,
  theme,
  offline,
  refresh,
}: Props & { selection: Selection; pin?: Pin; pending?: CommentDraft }) {
  function keep(value?: CommentDraft) {
    const rest = drafts.filter((d) => !sameTarget(d.selection, selection));
    remember(value ? [value, ...rest] : rest);
  }
  const c = theme.colors;
  const { width, height } = useWindowDimensions();
  const compact = width > height;
  const change = useRpc(feedback);
  const [draft] = useState(() => pending?.id ?? Math.random().toString(36).slice(2));
  const [text, write] = useState(pending?.text ?? pin?.text ?? "");
  const [error, fail] = useState<string>();
  const [saving, setSaving] = useState(false);
  const disabled = offline || saving;
  const removed = "pin" in selection && !pin;
  const status = pin && pinStatus(pin);
  async function save(action: FeedbackAction) {
    if (disabled) return;
    setSaving(true);
    fail(undefined);
    try {
      const result = await saveComment(
        action.kind,
        selection.revision,
        (revision) => change({ workspaceId, key: file, revision, action }),
        () => refresh("pin" in selection ? selection : undefined),
      );
      if (!result.saved) throw Error();
      keep();
      await refresh();
      select();
    } catch (e) {
      fail(storageMessage(e) ?? "Couldn’t save. Check the board and try again.");
      setSaving(false);
    }
  }
  const saveText = () => {
    if (pin) void save({ kind: "amend", pin: pin.pin, text });
    else if ("target" in selection && selection.target)
      void save({ kind: "pin", ...selection.target, text, draft });
  };
  const sheet = (
    <KeyboardAvoidingView
      keyboardVerticalOffset={Platform.OS === "android" ? 0 : offset}
      behavior={Platform.OS === "web" ? undefined : "padding"}
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        top: 0,
        backgroundColor: "rgba(0,0,0,0.25)",
        justifyContent: "flex-end",
      }}
    >
      <View
        style={{
          backgroundColor: c.surface0,
          borderTopLeftRadius: 20,
          borderTopRightRadius: 20,
          padding: compact ? 6 : 12,
          gap: compact ? 2 : 6,
        }}
      >
        <Text style={{ color: c.foreground, fontWeight: "600", paddingHorizontal: 4 }}>
          {pin ? `Pin ${pin.pin} · ${status?.label}` : "New comment"}
        </Text>
        {removed ? (
          <Text style={{ color: c.foreground }}>This pin is no longer available.</Text>
        ) : (
          <TextInput
            accessibilityLabel="Comment text"
            placeholder="Add a comment"
            placeholderTextColor={c.foregroundMuted}
            autoFocus={!pin}
            editable={!saving && !pin?.sent}
            multiline
            maxLength={2000}
            style={{
              color: c.foreground,
              backgroundColor: c.surface1,
              fontSize: 16,
              padding: 10,
              borderRadius: 10,
              height: compact ? 44 : 76,
              textAlignVertical: "top",
            }}
            value={text}
            onChangeText={(value) => {
              write(value);
              keep(
                value && value !== pin?.text ? { text: value, id: draft, selection } : undefined,
              );
            }}
          />
        )}
        {!!status?.agent && (
          <Text numberOfLines={2} style={{ color: c.foregroundMuted }}>
            {status.agent}
          </Text>
        )}
        {(offline || error) && (
          <Text style={{ color: c.statusDanger }}>
            {offline ? "Reconnect to save this comment." : error}
          </Text>
        )}
        <View style={{ flexDirection: "row", alignItems: "center" }}>
          {pin && !pin.sent && (
            <Button
              label="Delete"
              danger
              theme={theme}
              disabled={disabled}
              press={() => void save({ kind: "delete", pin: pin.pin })}
            />
          )}
          <View style={{ flex: 1 }} />
          <Button label="Cancel" theme={theme} disabled={saving} press={() => select()} />
          {!removed &&
            (pin?.sent ? (
              <Button
                label="Reopen"
                theme={theme}
                disabled={disabled}
                press={() => void save({ kind: "reopen", pin: pin.pin })}
              />
            ) : (
              <Button
                label={saving ? "Saving…" : "Save"}
                theme={theme}
                disabled={disabled || !text.trim() || text === pin?.text}
                press={saveText}
              />
            ))}
        </View>
      </View>
    </KeyboardAvoidingView>
  );
  // A native modal owns Android Back before the workspace navigator.
  return Platform.OS === "android" ? (
    <Modal
      transparent
      visible
      onRequestClose={() => {
        if (!saving) select();
      }}
    >
      {sheet}
    </Modal>
  ) : (
    sheet
  );
}
