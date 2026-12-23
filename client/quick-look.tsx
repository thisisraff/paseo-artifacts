import { useRpc } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { Modal, Platform, Pressable, ScrollView, View, Text } from "react-native";
import { DocumentMarkdown } from "./document-markdown";
import { sourceOf } from "../shared/new-artifact";
import type { Card } from "../shared/gallery";
import { displayFormat, formats } from "../shared/library";
import { inspectVersion } from "../shared/quick-look";
import type { Snapshot } from "../shared/poster";

const Still: ComponentType<{ height: string; capture: Snapshot; children: ReactNode }> | null =
  Platform.OS === "web" ? require("./poster.web").StillImage : null;
const keys:
  | ((
      active: boolean,
      show: (id: string) => void,
      step: (delta: number) => void,
      close: () => void,
    ) => () => void)
  | undefined = Platform.OS === "web" ? require("./gallery-search.web").previewKeys : undefined;

export function QuickLook({
  items,
  selected,
  select,
  theme,
  host,
  compact,
  open,
  chat,
  project,
}: {
  items: Card[];
  selected?: string;
  select: (id?: string) => void;
  theme: PluginTheme;
  host: string;
  compact: boolean;
  open: (card: Card) => void;
  chat: (agentId: string) => void;
  project: (id: string) => string | undefined;
}) {
  const index = items.findIndex((item) => item.artifactId === selected);
  const item = items[index];
  function step(delta: number) {
    const next = items[index + delta];
    if (next) select(next.artifactId);
  }
  useEffect(() => keys?.(!!item, select, step, () => select()));
  if (!item) return null;
  const c = theme.colors;
  return (
    <Modal visible transparent onRequestClose={() => select()}>
      <View
        style={{
          flex: 1,
          backgroundColor: "rgba(0,0,0,0.55)",
          padding: compact ? 10 : 32,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Pressable
          accessible={false}
          onPress={() => select()}
          style={{ position: "absolute", inset: 0 }}
        />
        <View
          accessibilityViewIsModal
          style={{
            backgroundColor: c.surface0,
            width: "100%",
            maxWidth: 980,
            maxHeight: "100%",
            borderRadius: 16,
            borderWidth: 1,
            borderColor: c.border,
            overflow: "hidden",
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              paddingHorizontal: 16,
              paddingVertical: 8,
              borderBottomWidth: 1,
              borderColor: c.border,
              gap: 8,
            }}
          >
            <Text style={{ fontWeight: "600", color: c.foreground, flex: 1 }}>Quick look</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Previous artifact"
              disabled={index === 0}
              onPress={() => step(-1)}
              style={{ padding: 8, opacity: index === 0 ? 0.35 : 1 }}
            >
              <Icon name="ChevronLeft" color={c.foreground} size={17} />
            </Pressable>
            <Text style={{ color: c.foregroundMuted }}>
              {index + 1} of {items.length}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Next artifact"
              disabled={index === items.length - 1}
              onPress={() => step(1)}
              style={{ padding: 8, opacity: index === items.length - 1 ? 0.35 : 1 }}
            >
              <Icon name="ChevronRight" color={c.foreground} size={17} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close quick look"
              onPress={() => select()}
              style={{ padding: 8 }}
            >
              <Icon name="X" size={18} color={c.foreground} />
            </Pressable>
          </View>
          <Details
            key={item.artifactId}
            item={item}
            host={host}
            theme={theme}
            compact={compact}
            open={() => open(item)}
            chat={chat}
            project={item.archive ? project(item.archive.project) : undefined}
          />
        </View>
      </View>
    </Modal>
  );
}

function Details({
  item,
  theme,
  host,
  compact,
  open,
  chat,
  project,
}: {
  item: Card;
  theme: PluginTheme;
  host: string;
  compact: boolean;
  open: () => void;
  chat: (id: string) => void;
  project?: string;
}) {
  const [board, select] = useState(0);
  const [compare, setCompare] = useState(false);
  const [previous, setPrevious] = useState(false);
  const query = useVersion(host, item, board, previous);
  const { data } = query;
  const c = theme.colors;
  const text = { color: c.foreground, fontSize: theme.fontSize?.base ?? 14 };
  const muted = { color: c.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 };
  function button(
    label: string,
    press: () => void,
    selected = false,
    disabled = false,
    key = label,
  ) {
    return (
      <Pressable
        key={key}
        accessibilityRole="button"
        accessibilityState={{ disabled, selected }}
        disabled={disabled}
        onPress={press}
        style={{
          backgroundColor: selected ? c.accent : c.surface1,
          borderRadius: 8,
          paddingHorizontal: 12,
          paddingVertical: 10,
          opacity: disabled ? 0.6 : 1,
        }}
      >
        <Text
          style={{
            ...text,
            color: selected ? c.accentForeground : c.foreground,
            fontWeight: "500",
          }}
        >
          {label}
        </Text>
      </Pressable>
    );
  }
  function choose(value: boolean) {
    setPrevious(value);
    select(0);
  }
  return (
    <ScrollView
      style={{ flexShrink: 1 }}
      contentContainerStyle={{ padding: compact ? 14 : 24, gap: 12 }}
    >
      <Text
        accessibilityRole="header"
        style={{ ...text, fontWeight: "600", fontSize: compact ? 20 : 24 }}
      >
        {item.title}
      </Text>
      <Text style={muted}>
        {[formats[displayFormat(item)], project, item.label].filter(Boolean).join(" · ")}
      </Text>
      {compare && (
        <View style={{ flexDirection: "row", gap: 8 }}>
          {button("Previous", () => choose(true), previous)}
          {button("Latest", () => choose(false), !previous)}
        </View>
      )}
      {query.isError ? (
        <View style={{ gap: 6 }}>
          <Text style={muted}>Preview unavailable. Check the files or saved revision.</Text>
          {button("Retry", () => void query.refetch())}
        </View>
      ) : !data ? (
        <Text style={muted}>Loading preview…</Text>
      ) : (
        <>
          <VersionPreview theme={theme} data={data} compact={compact} />
          {!!data.labels && data.labels.length > 1 && (
            <ScrollView horizontal contentContainerStyle={{ gap: 6 }}>
              {data.labels.map((label, i) =>
                button(label, () => select(i), board === i, false, String(i)),
              )}
            </ScrollView>
          )}
          <View style={{ gap: 5 }}>
            <Text style={muted}>
              {previous ? "Previous change" : "Latest change"} ·{" "}
              {new Date(data.at ?? item.edited).toLocaleString()}
            </Text>
            <Text style={{ ...text, fontWeight: "600" }}>{data.summary}</Text>
            <Text style={muted}>{[data.agent, data.reason].filter(Boolean).join(" · ")}</Text>
          </View>
        </>
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {!item.broken && button(item.archive ? "Continue in…" : "Open current", open, true)}
        {data &&
          button("Show chat", () => data.agentId && chat(data.agentId), false, !data.agentId)}
        {data?.compare && !compare && button("Compare versions", () => setCompare(true))}
      </View>
    </ScrollView>
  );
}

export function useVersion(host: string, item: Card, board: number, previous = false) {
  const read = useRpc(inspectVersion);
  const cache = useQueryClient();
  const source = sourceOf(item);
  return useQuery({
    queryKey: ["paseo-artifacts", host, "preview", source, previous, board],
    queryFn: () => read({ source, previous, board }).catch(error => {
      if (item.archive) void cache.invalidateQueries({ queryKey: ["paseo-artifacts", host, "archive"] });
      throw error;
    }),
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
}

export function VersionPreview({
  theme,
  data,
  compact,
}: {
  theme: PluginTheme;
  data: NonNullable<ReturnType<typeof useVersion>["data"]>;
  compact: boolean;
}) {
  const c = theme.colors;
  const muted = { color: c.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 };
  const missing = <Text style={{ ...muted, padding: 18 }}>No still available for this board.</Text>;
  return (
    <View
      style={{
        height: compact ? 222 : 398,
        backgroundColor: c.surface1,
        borderRadius: 10,
        overflow: "hidden",
        justifyContent: "center",
        alignItems: "center",
        borderColor: c.border,
        borderWidth: 1,
      }}
    >
      {data.markdown !== undefined ? (
        <ScrollView style={{ width: "100%" }} contentContainerStyle={{ padding: 16 }}>
          {data.markdown.trim() ? (
            <DocumentMarkdown theme={theme}>{data.markdown}</DocumentMarkdown>
          ) : (
            <Text style={muted}>Empty document</Text>
          )}
        </ScrollView>
      ) : data.capture && Still ? (
        <Still height="100%" capture={data.capture}>{missing}</Still>
      ) : (
        missing
      )}
    </View>
  );
}
