import { useState } from "react";
import { useRpc, useWorkspace, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import { listGallery } from "../shared/gallery";
import { storageMessage } from "../shared/storage";
import { displayFormat, fileTitle, formats, listArtifacts, type Format } from "../shared/library";
import { ago, duplicateDetails } from "./artifact-labels";
import { projectless, projectNeeded } from "./destinations";
import { chooserRows } from "./workspace";

type Props = Pick<PluginWorkspacePanelProps, "theme" | "host" | "workspaceId"> & {
  select: (type: Format, key: string) => void;
  create: () => void;
};

const icons = { design: "Layers", document: "FileText", spreadsheet: "Table" } as const;

export function Chooser({ theme, host, workspaceId, select, create }: Props) {
  const list = useRpc(listArtifacts);
  const history = useRpc(listGallery);
  const barred = useWorkspace(workspaceId, projectless);
  const files = useQuery({
    queryKey: ["paseo-artifacts", host.id, "chooser", workspaceId],
    queryFn: async () => {
      // Prefer the list's format-specific guidance if both scans fail.
      const [live, visits] = await Promise.allSettled([list({ workspaceId }), history({ workspaceId })]);
      if (live.status === "rejected") throw live.reason;
      if (visits.status === "rejected") throw visits.reason;
      return chooserRows(live.value, visits.value);
    },
    enabled: !barred,
    retry: false,
  });
  const { colors: c, fontSize } = theme;
  const text = { color: c.foreground, fontSize: fontSize?.base ?? 14 };
  const muted = { color: c.foregroundMuted, fontSize: fontSize?.sm ?? 13 };
  const [now] = useState(() => Date.now());
  const [hover, setHover] = useState<string>();
  const [focus, setFocus] = useState<string>();
  const rows = files.data ?? [];
  const duplicates = duplicateDetails(rows, now);
  const empty = !files.isError && !files.isPending && !rows.length;
  const centered = barred || files.isError || files.isPending || empty;
  const action = (label: string, onPress: () => void, add = false) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        marginTop: 12,
        paddingHorizontal: 12,
        paddingVertical: 9,
        borderRadius: 6,
        borderColor: c.border,
        borderWidth: 1,
        backgroundColor: pressed ? c.surface2 : c.surface0,
      })}
    >
      {add && <Icon name="Plus" size={15} color={c.foreground} />}
      <Text style={text}>{label}</Text>
    </Pressable>
  );
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.surface0 }}
      contentContainerStyle={{
        flexGrow: 1,
        alignItems: "center",
        justifyContent: centered ? "center" : "flex-start",
      }}
    >
      <View
        style={{
          width: "100%",
          maxWidth: 460,
          paddingHorizontal: 16,
          paddingVertical: 28,
          alignItems: centered ? "center" : "flex-start",
        }}
      >
        {barred ? (
          <Text style={{ ...text, textAlign: "center" }}>{projectNeeded}</Text>
        ) : files.isError ? (
          <>
            <Text accessibilityRole="alert" style={{ ...text, color: c.statusDanger }}>
              Couldn’t load this workspace’s artifacts.
            </Text>
            <Text style={{ ...muted, textAlign: "center", marginTop: 6 }}>
              {storageMessage(files.error) ??
                files.error.message.match(/Check artifacts\/.+?\.(?=\s|$)|Workspace unavailable\./)?.[0] ??
                "Check workspace access and your connection, then retry."}
            </Text>
            {action("Retry", () => void files.refetch())}
          </>
        ) : files.isPending ? (
          <Text style={muted}>Loading artifacts…</Text>
        ) : empty ? (
          <Text style={text}>No artifacts in this workspace yet.</Text>
        ) : (
          <>
            <Text
              accessibilityRole="header"
              style={{ ...text, fontSize: fontSize?.lg ?? 15, fontWeight: "600" }}
            >
              Open an artifact
            </Text>
            <Text style={{ ...muted, marginTop: 2, marginBottom: 14 }}>
              From this workspace, most recent first.
            </Text>
            {rows.map((item, index) => {
              const id = item.type + ":" + item.key;
              const title = fileTitle(item.key, item.title);
              const details = [
                index === 0 && item.openedAt && "Last open",
                formats[displayFormat(item)],
                duplicates.get(item) ?? ago(item.openedAt ?? item.edited, now),
              ]
                .filter(Boolean)
                .join(" · ");
              return (
                <Pressable
                  key={id}
                  onHoverIn={() => setHover(id)}
                  onHoverOut={() => setHover(undefined)}
                  onFocus={() => setFocus(id)}
                  onBlur={() => setFocus(undefined)}
                  accessibilityRole="button"
                  accessibilityLabel={title + " · " + details}
                  onPress={() => select(item.type, item.key)}
                  style={({ pressed }) => ({
                    width: "100%",
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    padding: 8,
                    borderRadius: 6,
                    backgroundColor:
                      pressed || focus === id || hover === id ? c.surface2 : c.surface0,
                  })}
                >
                  <View
                    style={{
                      width: 52,
                      height: 36,
                      borderRadius: 4,
                      backgroundColor: c.surface2,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Icon name={icons[item.type]} size={18} color={c.foregroundMuted} />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text numberOfLines={1} style={text}>
                      {title}
                    </Text>
                    <Text style={muted}>{details}</Text>
                  </View>
                </Pressable>
              );
            })}
          </>
        )}
        {Platform.OS === "web" &&
          (barred || (!files.isPending && !files.isError)) &&
          action("New artifact", create, true)}
      </View>
    </ScrollView>
  );
}
