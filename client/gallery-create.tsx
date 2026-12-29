import { useAgent, useAgents, useRpc, useWorkspace, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { useMutation, useMutationState, useQueryClient, type MutationCache } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, Text, TextInput, View } from "react-native";
import { createArtifact } from "../shared/creation";
import { displayFormat, formatKeys, formatTable, formats, type Format } from "../shared/library";
import type { Card } from "../shared/gallery";
import { inspectVersion } from "../shared/quick-look";
import { Examples } from "./gallery-examples";
import { YourWork } from "./gallery-work";
import {
  chooseProject,
  DispatchFailure,
  dropSource,
  retarget,
  startIn,
  submitBrief,
  output,
  sourceOf,
  tryExample,
  restoreDraft,
  newKey,
  sending,
  type DraftOptions,
  type BriefState,
} from "../shared/new-artifact";
import { arrive, useOnScreen } from "./arrival";
import { projectless, useDestinations } from "./destinations";
import { Working } from "./loader";
import { Menu, type MenuItem, type MenuProps } from "./menu";
import { useLibraryModel } from "./models";
import { steady } from "./steady";
import { canAsk } from "./workspace";

type Theme = PluginScreenProps["theme"];
export type Notice = {
  text: string;
  bad?: boolean;
  action?: { label: string; press: () => void };
};
type SheetImport = (props: {
  workspaceId?: string;
  theme: Theme;
  compact: boolean;
  busy: boolean;
  imported: (workspaceId: string, key: string, open: boolean) => void;
}) => { pending: boolean; step?: string; button: ReactNode; notice?: Notice };
// Picking a local file needs the browser; native clients import through an agent.
const useSheetImport: SheetImport =
  Platform.OS === "web"
    ? require("./spreadsheet-import.web").useSheetImport
    : () => ({ pending: false, button: null });
type Props = {
  host: string;
  theme: Theme;
  compact: boolean;
  // The whole page of an empty Library, not a window over the gallery.
  inline: boolean;
  cards: Card[];
  version: number;
  members: string[];
  // The workspace this was opened from, or the one saved with the draft.
  from?: string;
  // The open workspace chosen here, or nothing for a new one.
  select: (id?: string) => void;
  draft: string;
  change: (value: string) => void;
  registration: object;
  close?: () => void;
  // The slot that holds this draft.
  owner: string;
  // known is false when Paseo still hasn't heard of the new chat, so it can't be opened, and
  // undefined when the person has gone elsewhere.
  created: (result: Awaited<ReturnType<typeof submitBrief>> & { known?: boolean }) => void;
  imported: (workspaceId: string, key: string, open: boolean) => void;
  storageError: boolean;
  retryStorage: () => void;
};

// Keep explicit choices when the host remounts the screen for a width change.
type Session = DraftOptions & { from?: string };
const sessions = new WeakMap<object, Map<string, Session>>();

// One Create at a time for each host, whichever way its form was opened. The draft slot it sends
// from is kept until it succeeds or its failure is dismissed.
const createKey = (host: string) => ["paseo-artifacts", "create", host];
export function unfinishedCreate(mutations: MutationCache, host: string) {
  const last = mutations.findAll({ mutationKey: createKey(host) }).at(-1)?.state;
  return last?.status === "pending" || last?.status === "error" ? (last.variables as string) : undefined;
}

// The window is 664 px tall, of which Paseo's title and borders take 67.
const BODY = 597;
const BODY_COMPACT = 590;

export function NewArtifact({
  host,
  theme,
  compact,
  inline,
  cards,
  version,
  members,
  from,
  select,
  draft,
  change,
  registration,
  close,
  owner,
  created,
  imported,
  storageError,
  retryStorage,
}: Props) {
  const [menu, show] = useState<string>();
  const sessionsForHost = sessions.get(registration) ?? new Map<string, Session>();
  sessions.set(registration, sessionsForHost);
  const [target, setTarget] = useState<Session>(() => {
    const kept = { key: newKey(), ...sessionsForHost.get(host) };
    if (!from || kept.from === from) return kept;
    return { ...retarget({ ...kept, brief: "" }, from), from };
  });
  // Opened from a workspace without a project: start with nothing chosen.
  const barred = useWorkspace(target.workspaceId ?? "", projectless);
  const state: BriefState = {
    ...target,
    ...(barred && { project: undefined, workspaceId: undefined }),
    brief: draft,
  };
  const { agentId, attachment, newWorkspace } = state;
  const copy = attachment?.mode === "copy";
  const choice = output(state);
  const [picking, pick] = useState(false);
  const [checking, check] = useState(false);
  const verify = useRpc(inspectVersion);
  const input = useRef<TextInput>(null);
  const fields = {
    project: useRef<View>(null),
    workspace: useRef<View>(null),
    chat: useRef<View>(null),
    agent: useRef<View>(null),
    note: useRef<View>(null),
  };
  const open = state.workspaceId ?? newWorkspace?.made;
  const places = useDestinations(host, members, open);
  const listed = places.projects?.find((p) => p.workspaces.some((w) => w.id === open));
  // Paseo can list a workspace a moment before or after its own state has it.
  const workspace = places.current?.workspace ?? listed?.workspaces.find((w) => w.id === open);
  const projectId = places.current?.project.id ?? listed?.id ?? state.project;
  const project =
    places.projects?.find((p) => p.id === projectId) ??
    (places.current && { ...places.current.project, workspaces: [places.current.workspace] });
  const gone = !!state.workspaceId && !workspace && !!places.projects;
  const workspaceId = gone ? undefined : state.workspaceId;
  const placed = !!workspaceId || !!newWorkspace;
  const chats = useAgents({
    where: (a) => !!open && canAsk(a, open),
    orderBy: ["lastActivityAt", "desc"],
    // One group per chat: the list then follows its title too.
    groupBy: (a) => ({ key: a.id, title: a.title || "Untitled chat" }),
  });
  const working = useAgents({ where: (a) => a.status === "running" });
  const chat = useAgent(agentId ?? "");
  const chosen = chats.find((a) => a.key === agentId);
  // With nothing chosen yet, any project can say which agents there are.
  const anywhere = projectId ?? places.projects?.[0]?.id;
  const model = useLibraryModel(
    host,
    workspaceId ?? (anywhere ? { project: anywhere } : undefined),
    // Before a choice, the models for the first type. They only differ when a provider lacks some tools.
    choice ?? formatKeys[0],
  );
  const create = useRpc(createArtifact);
  function keep(state: BriefState) {
    const { brief: _, ...next } = state;
    sessionsForHost.set(host, next);
    setTarget(next);
  }
  const onScreen = useOnScreen(host, { keep, created });
  const send = steady(async () => {
    const result = await submitBrief(state, model.model, create, (next) =>
      (onScreen()?.keep ?? keep)({ ...state, newWorkspace: next }),
    );
    return { ...result, known: await arrive(onScreen, result.workspaceId, result.agentId) };
  });
  // Read from the cache, so the form that replaces this one still shows the work and its failure.
  const mutationKey = createKey(host);
  const client = useQueryClient();
  const mutations = client.getMutationCache();
  const last = useMutationState({ filters: { mutationKey } }).at(-1);
  const pending = last?.status === "pending";
  const error = last?.status === "error" ? last.error : undefined;
  const forget = () => mutations.findAll({ mutationKey }).forEach((m) => mutations.remove(m));
  const submit = useMutation({
    mutationKey,
    mutationFn: (_owner: string) => send(),
    retry: false,
    onSuccess: (result) => {
      const here = onScreen();
      // The next artifact gets its own key.
      (here?.keep ?? keep)({ key: newKey(), workspaceId: result.workspaceId, brief: "" });
      sessionsForHost.delete(host);
      (here?.created ?? created)({ ...result, known: here && result.known });
    },
    onError: (error) => {
      const made = error instanceof DispatchFailure ? error.workspaceId : undefined;
      const { newWorkspace } = sessionsForHost.get(host) ?? state;
      if (made && newWorkspace)
        (onScreen()?.keep ?? keep)({ ...state, newWorkspace: { ...newWorkspace, made } });
      if (!agentId) model.retry();
    },
  });
  const sheet = useSheetImport({
    workspaceId,
    theme,
    compact,
    busy: pending || checking,
    imported,
  });
  const busy = pending || checking || sheet.pending;
  const importing = choice === "spreadsheet" && !attachment;
  function update(next: BriefState) {
    if (next.brief !== draft) change(next.brief);
    keep(next);
    forget();
    show(undefined);
  }
  function example(type: Format, prompt: string) {
    update(tryExample(state, type, prompt));
    input.current?.focus();
  }
  async function destination(next: BriefState) {
    let reachable = true;
    show(undefined);
    if (attachment) {
      check(true);
      try {
        await verify({ source: sourceOf(attachment.card), previous: false, board: 0 });
      } catch {
        reachable = false;
      } finally {
        check(false);
      }
    }
    update(reachable ? next : dropSource(next));
    select(next.workspaceId);
  }
  const { colors: c, fontSize } = theme;
  const text = { color: c.foreground, fontSize: fontSize?.base ?? 14 };
  const muted = { color: c.foregroundMuted, fontSize: fontSize?.sm ?? 13 };
  const row = { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 };
  const running = chat?.status === "running" && !pending;
  const stuck = placed && !agentId && model.stuck;
  const disabled = busy || !draft.trim() || !choice || !placed || (agentId ? !chosen || running : !model.model);

  // One line, above Create, for whatever needs saying. The most urgent wins.
  const failure =
    error &&
    (error instanceof DispatchFailure
      ? error.message
      : "Couldn’t start this artifact. Check the connection, workspace access and agent availability, then retry.");
  function say(): Notice | undefined {
    if (failure)
      return {
        bad: true,
        text: [
          newWorkspace?.made && "The workspace was created, but its chat didn’t start.",
          failure,
          !agentId && !stuck && model.problem,
        ]
          .filter(Boolean)
          .join(" "),
      };
    if (importing && sheet.notice) return sheet.notice;
    if (storageError)
      return {
        bad: true,
        text: "Couldn’t save your draft on this device.",
        action: { label: "Retry saving", press: retryStorage },
      };
    if (places.isError)
      return {
        bad: true,
        text: "Couldn’t load projects and workspaces. Check your host connection.",
        action: { label: "Retry", press: () => void places.refetch() },
      };
    if (gone) return { bad: true, text: "That workspace is no longer open. Choose another." };
    if (agentId && !chosen)
      return { bad: true, text: "Choose an available chat in this workspace." };
    if (agentId && running)
      return { bad: true, text: "Wait for this chat to finish or choose another." };
    if (state.notice) return { text: state.notice };
    if (places.projects && !places.projects.length)
      return { text: "Add a project in Paseo to create an artifact." };
    if (!choice) return { text: "Choose a type to create." };
    if (!projectId) return { text: "Choose a project and a workspace to create." };
    if (!placed) return { text: "Choose a workspace to create." };
    if (!agentId && model.problem) return { text: model.problem, bad: model.failed };
    if (newWorkspace && !newWorkspace.made)
      return {
        text:
          (copy
            ? `The workspace is named after “${attachment.card.title}”.`
            : "The workspace is named after your description.") +
          (importing ? " To import a file, choose an open one." : " You can rename it later."),
      };
  }
  const note = say();
  const long = !!note && note.text.length > (compact ? 100 : 155);

  function link(label: string, onPress: () => void) {
    return (
      <Pressable key={label} accessibilityRole="button" onPress={onPress} disabled={busy} hitSlop={6}>
        <Text numberOfLines={1} style={{ ...muted, color: c.accent, fontWeight: "500" }}>
          {label}
        </Text>
      </Pressable>
    );
  }
  function field(
    name: "project" | "workspace" | "chat",
    label: string,
    value: string | undefined,
    empty: string,
    { off = false, locked = off }: { off?: boolean; locked?: boolean } = {},
  ) {
    const on = menu === name;
    // A control that started work isn't disabled for it: the dialog would move its focus to Close.
    const still = locked || pending || sheet.pending;
    return (
      <View
        style={{
          opacity: off ? 0.45 : 1,
          ...(compact
            ? {
                ...row,
                gap: 0,
                height: 44,
                borderTopWidth: name === "project" ? 0 : 1,
                borderColor: c.border,
              }
            : { flex: 1, minWidth: 0, gap: 4 }),
        }}
      >
        <Text
          style={
            compact
              ? { ...muted, width: 92 }
              : { ...muted, fontSize: muted.fontSize - 2, fontWeight: "600", marginLeft: 2 }
          }
        >
          {label}
        </Text>
        <Pressable
          ref={fields[name]}
          accessibilityRole="button"
          accessibilityLabel={label + ", " + (value ?? empty)}
          accessibilityState={{ expanded: on, disabled: still }}
          aria-haspopup="menu"
          disabled={still}
          onPress={() => !checking && show(on ? undefined : name)}
          style={{
            ...row,
            gap: 4,
            ...(compact
              ? { flex: 1, minWidth: 0, height: 43 }
              : {
                  height: 36,
                  paddingHorizontal: 8,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: on ? c.accent : "transparent",
                  backgroundColor: on ? c.surface0 : c.surface1,
                  boxShadow: on ? `0 0 0 2px ${c.accent}33` : undefined,
                }),
          }}
        >
          <Text
            numberOfLines={1}
            style={{ ...(value ? text : muted), flex: 1, minWidth: 0 }}
          >
            {value ?? empty}
          </Text>
          {!locked && <Icon name="ChevronDown" size={14} color={c.foregroundMuted} />}
        </Pressable>
      </View>
    );
  }

  const agentLabel = agentId
    ? chosen
      ? ["Uses this chat’s agent", model.describe(chat?.provider, chat?.model)].filter(Boolean).join(" · ")
      : "Agent unavailable"
    : model.current
      ? [model.current.providerLabel, model.current.label, model.effort && model.effort + " effort"]
          .filter(Boolean)
          .join(" · ")
      : model.loading
        ? "Loading models…"
        : "Choose agent";

  // A setting opens its own list in the same menu, then comes back.
  function agentMenu(): Pick<MenuProps, "title" | "sections" | "note"> {
    const setting = model.settings.find((s) => menu === "agent/" + s.label);
    if (setting)
      return {
        title: setting.label,
        sections: [
          {
            items: [
              { key: "back", label: "Agent settings", icon: "ChevronLeft", press: () => show("agent") },
            ],
          },
          {
            title: setting.label,
            items: setting.options.map(({ value, label }) => ({
              key: value || "none",
              label,
              selected: value === setting.value,
              press: () => {
                setting.choose(value);
                show("agent");
              },
            })),
          },
        ],
      };
    const items: MenuItem[] = model.settings.map((s) => ({
      key: s.label,
      label: s.label,
      detail: s.options.find((o) => o.value === s.value)?.label ?? "Choose…",
      more: true,
      press: () => show("agent/" + s.label),
    }));
    if (!model.loading && (model.empty || model.failed))
      items.push({ key: "retry", label: "Retry models", icon: "RefreshCw", press: model.retry });
    return {
      title: "Agent settings",
      sections: [{ items }],
      note: model.unsaved
        ? "Couldn’t remember your choices. They still apply to this brief."
        : model.empty
          ? model.loading
            ? "Loading models…"
            : model.problem
          : undefined,
    };
  }
  function openMenu(): (Pick<MenuProps, "title" | "sections" | "note" | "align"> & { anchor: keyof typeof fields }) | undefined {
    if (menu === "project")
      return {
        anchor: "project",
        title: "Project",
        sections: [
          {
            empty: places.projects ? "No projects yet. Add one in Paseo." : "Loading projects…",
            items: (places.projects ?? []).map(({ id, label }) => ({
              key: id,
              label,
              selected: id === projectId,
              press: () => {
                if (id === projectId && !gone) return show(undefined);
                update(chooseProject({ ...state, project: undefined }, id));
                select();
              },
            })),
          },
        ],
      };
    if (menu === "workspace" && project)
      return {
        anchor: "workspace",
        title: "Workspace",
        sections: [
          {
            items: [
              {
                key: "new",
                label: "New workspace",
                icon: "FolderPlus",
                selected: !!newWorkspace && !newWorkspace.made,
                press: () => void destination(startIn(state, project.id)),
              },
            ],
          },
          {
            title: "In " + project.label,
            empty: places.projects ? "No open workspaces" : "Loading workspaces…",
            items: project.workspaces.map(({ id, label }) => ({
              key: id,
              label,
              selected: id === open,
              press: () => {
                if (id === open) return show(undefined);
                void destination(retarget({ ...state, project: project.id }, id));
              },
            })),
          },
        ],
      };
    if (menu === "chat" && workspace)
      return {
        anchor: "chat",
        align: "end",
        title: "Chat",
        sections: [
          {
            items: [
              {
                key: "new",
                label: "New chat",
                icon: "MessageSquarePlus",
                selected: !agentId,
                press: () => update({ ...state, agentId: undefined }),
              },
            ],
          },
          {
            title: "In " + workspace.label,
            empty: "No other chats in this workspace",
            items: chats.map(({ key: id, title }) => {
              const busy = working.some((a) => a.id === id);
              return {
                key: id,
                label: title!,
                // Chats made here share a name until someone renames them.
                detail: chats.some((a) => a.key !== id && a.title === title) ? id.slice(-6) : undefined,
                selected: id === agentId,
                disabled: busy,
                tag: busy ? "Working" : undefined,
                // A workspace with a chat to pick is an open one like any other.
                press: () => update({ ...retarget(state, open!), agentId: id }),
              };
            }),
          },
        ],
      };
    if (menu?.startsWith("agent") && !agentId) return { anchor: "agent", ...agentMenu() };
    if (menu === "note" && note) return { anchor: "note", title: "Details", sections: [], note: note.text };
  }
  const opened = openMenu();
  const heading = (title: string) => (
    <Text
      accessibilityRole="header"
      style={{ ...text, flex: 1, fontWeight: "600", fontSize: inline ? 24 : text.fontSize + 1 }}
    >
      {title}
    </Text>
  );
  function dismiss() {
    // The next visit starts from where it is opened, with the same draft.
    sessionsForHost.set(host, { ...target, from: undefined });
    forget();
    close?.();
  }

  const source = attachment && (
    <>
      <View
        style={{ ...row, paddingVertical: 8, paddingLeft: 12, backgroundColor: c.surface1, borderRadius: 9 }}
      >
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={1} style={{ ...text, fontWeight: "600" }}>
            {attachment.card.title}
          </Text>
          <Text numberOfLines={1} style={muted}>
            {copy ? "Separate copy" : "Read-only reference"} · {attachment.card.label}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Remove source"
          disabled={busy}
          onPress={() => update({ ...state, attachment: undefined })}
          style={{ padding: 10 }}
        >
          <Icon name="X" color={c.foreground} size={17} />
        </Pressable>
      </View>
      {!copy && (
        <View style={{ ...row, gap: 16 }}>
          {formatKeys
            .filter((type) => type !== displayFormat(attachment.card))
            .map((type) => {
              const entry = formatTable[type];
              if (!("transformation" in entry)) return null;
              const { label, prompt } = entry.transformation;
              return link(label, () => example(type, prompt));
            })}
        </View>
      )}
    </>
  );

  const form = (
    <>
      <View
        style={{
          flexGrow: 1,
          flexBasis: 0,
          minHeight: 150,
          borderColor: c.border,
          borderWidth: 1,
          borderRadius: 12,
          padding: 12,
          gap: 10,
        }}
      >
        <TextInput
          accessibilityLabel="Describe your artifact"
          autoFocus
          ref={input}
          placeholder={
            copy
              ? "What would you like to change?"
              : choice
                ? formatTable[choice].placeholder
                : "Describe your idea…"
          }
          placeholderTextColor={c.foregroundMuted}
          value={draft}
          onChangeText={(value) => {
            change(value);
            if (error) forget();
          }}
          maxLength={8000}
          multiline
          editable={!busy}
          style={{
            ...text,
            fontSize: 16,
            flex: 1,
            minHeight: 60,
            paddingVertical: 4,
            paddingHorizontal: 8,
            textAlignVertical: "top",
            // Like Paseo's composer: the caret shows the focus.
            outlineWidth: 0,
          }}
        />
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel="Type"
          style={{
            ...row,
            gap: 5,
            alignContent: "flex-start",
            // A phone needs two rows for all types. Keep both, whatever they hold.
            ...(compact ? { flexWrap: "wrap", height: 69 } : { height: 32 }),
          }}
        >
          {(copy && choice ? [choice] : formatKeys).map((key) => (
            <Pressable
              key={key}
              accessibilityRole="radio"
              accessibilityLabel={formats[key]}
              aria-checked={choice === key}
              accessibilityState={{ checked: choice === key }}
              disabled={busy || copy}
              onPress={() => update({ ...state, choice: key })}
              style={{
                height: 32,
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: choice === key ? c.foregroundMuted : c.border,
                backgroundColor: choice === key ? c.surface2 : "transparent",
              }}
            >
              <Icon name={formatTable[key].icon} size={14} color={choice === key ? c.foreground : c.foregroundMuted} />
              <Text
                numberOfLines={1}
                style={{
                  ...muted,
                  color: choice === key ? c.foreground : c.foregroundMuted,
                  fontWeight: choice === key ? "600" : "400",
                }}
              >
                {formats[key]}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
      <View
        style={
          compact
            ? { borderColor: c.border, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12 }
            : { flexDirection: "row", gap: 8 }
        }
      >
        {field("project", "Project", project?.label, "Choose a project")}
        {field(
          "workspace",
          "Workspace",
          workspace?.label ?? (newWorkspace && "New workspace"),
          "Choose a workspace",
          { off: !project },
        )}
        {field(
          "chat",
          "Chat",
          placed ? (agentId ? (chosen?.title ?? "Unavailable chat") : "New chat") : undefined,
          "—",
          { off: !placed || (!!newWorkspace && !workspace) },
        )}
      </View>
      {/* Two lines fit in the space around one, so no message moves anything. */}
      <View
        ref={fields.note}
        accessibilityLiveRegion="polite"
        style={{ ...row, height: 38, marginVertical: -14, gap: 12 }}
      >
        {note && (
          <Text
            accessibilityRole={note.bad ? "alert" : undefined}
            numberOfLines={2}
            style={{
              ...muted,
              lineHeight: Math.min(19, muted.fontSize + 5),
              flexShrink: 1,
              color: note.bad ? c.statusDanger : c.foregroundMuted,
            }}
          >
            {note.text}
          </Text>
        )}
        {long && link("More", () => show("note"))}
        {note?.action && link(note.action.label, note.action.press)}
        {stuck && link("Retry models", model.retry)}
      </View>
      <View style={{ ...row, height: 40 }}>
        <Pressable
          ref={fields.agent}
          accessibilityRole="button"
          accessibilityLabel={agentId ? agentLabel : "Agent settings"}
          accessibilityState={{ expanded: !!menu?.startsWith("agent"), disabled: busy || !!agentId }}
          aria-haspopup={agentId ? undefined : "menu"}
          disabled={busy || !!agentId}
          onPress={() => show("agent")}
          style={{ ...row, gap: 6, flexShrink: 1, minWidth: 0, height: 36 }}
        >
          <View style={{ flexShrink: 0 }}>
            <Icon name={agentId ? "Lock" : "Bot"} size={16} color={c.foregroundMuted} />
          </View>
          <Text numberOfLines={1} style={{ ...muted, flexShrink: 1 }}>
            {agentLabel}
          </Text>
          {!agentId && (
            <View style={{ flexShrink: 0 }}>
              <Icon name="ChevronDown" size={14} color={c.foregroundMuted} />
            </View>
          )}
        </Pressable>
        <View style={{ flex: 1 }} />
        {importing && sheet.button}
        <Pressable
          accessibilityRole="button"
          aria-busy={pending}
          disabled={disabled && !pending}
          onPress={() => {
            // A second press can come before this form shows the first.
            if (busy || client.isMutating({ mutationKey })) return;
            keep(state);
            submit.mutate(owner);
          }}
          style={{
            backgroundColor: c.accent,
            opacity: disabled && !pending ? 0.4 : 1,
            // Holds “Creating…”, the longest label.
            minWidth: 7 * text.fontSize,
            height: 40,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: 14,
            borderRadius: 9,
          }}
        >
          <Text numberOfLines={1} style={{ ...text, fontWeight: "600", color: c.accentForeground }}>
            {checking
              ? "Checking…"
              : pending
                ? "Creating…"
                : error
                  ? "Retry"
                  : "Create"}
          </Text>
        </Pressable>
      </View>
      <View style={{ height: 138, gap: 9 }}>
        <View style={{ ...row, gap: 16, height: 20 }}>
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            style={{ ...muted, flex: 1, color: c.foreground, fontWeight: "600" }}
          >
            {attachment ? "From your work" : choice ? formats[choice] + " examples" : "Examples"}
          </Text>
          {state.restore && link("Restore draft", () => update(restoreDraft(state)))}
          {!!cards.length && link("Use your work…", () => pick(true))}
        </View>
        {source ?? (
          <Examples theme={theme} choice={choice} compact={compact} disabled={busy} choose={example} />
        )}
      </View>
      {opened && (
        <Menu
          {...opened}
          anchor={fields[opened.anchor]}
          compact={compact}
          theme={theme}
          close={() => show(undefined)}
        />
      )}
    </>
  );
  const body = (
    <View
      style={{
        flexGrow: 1,
        minHeight: compact ? BODY_COMPACT : BODY,
        ...(inline ? {} : compact ? { paddingTop: 12 } : { paddingTop: 16, padding: 18 }),
        gap: 14,
      }}
    >
      {picking ? (
        <YourWork
          theme={theme}
          host={host}
          cards={cards}
          version={version}
          close={() => pick(false)}
          attach={(card, mode) => {
            update({ ...state, attachment: { card, mode }, notice: undefined });
            pick(false);
          }}
        />
      ) : (
        <Working
          theme={theme}
          gap={14}
          text={pending ? sending(state, chosen?.title ?? undefined) : sheet.pending ? sheet.step : undefined}
        >
          {form}
        </Working>
      )}
    </View>
  );
  // On a phone the page takes the whole screen. Paseo's dialog would open as a half-height sheet.
  if (inline || compact)
    return (
      <View
        style={{
          flexGrow: 1,
          width: "100%",
          ...(compact ? {} : { flexGrow: 0, maxWidth: 560, alignSelf: "center", paddingVertical: 36, gap: 16 }),
        }}
      >
        <View style={{ ...row, minHeight: 40 }}>
          {heading(inline ? "What would you like to make?" : "New artifact")}
          {close && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close"
              disabled={busy}
              onPress={dismiss}
              style={{ padding: 10, marginRight: -10 }}
            >
              <Icon name="X" size={18} color={c.foregroundMuted} />
            </Pressable>
          )}
        </View>
        {body}
      </View>
    );
  return (
    <Modal
      title="New artifact"
      open
      onOpenChange={(open) => {
        if (open) return;
        // Escape reaches the dialog first. It closes what is on top.
        if (menu) show(undefined);
        else if (!busy) dismiss();
      }}
    >
      <Modal.Content contentContainerStyle={{ padding: 0, gap: 0 }}>{body}</Modal.Content>
    </Modal>
  );
}
