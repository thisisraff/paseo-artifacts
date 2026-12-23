import { newerMessage } from "../shared/storage";
import type { Hit } from "../shared/gallery-search";
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ComponentType, ReactNode } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { ArchivePreview, historySize } from "./library-actions";
import type { Card } from "../shared/gallery";
import { displayFormat, fileTitle, formats } from "../shared/library";
import { LibraryPoster } from "./editor";
import { Still } from "./sheet-still";
import { ago } from "./artifact-labels";
import type { Shown } from "../shared/one-library";

const RemotePoster: ComponentType<{ item: Shown; height: number; children?: ReactNode }> | undefined =
  Platform.OS === "web" ? require("./remote-poster.web").RemotePoster : undefined;

export function GalleryCard({
  item,
  hit,
  hostId,
  width,
  theme,
  now,
  detail,
  onOpen,
  onRetry,
  onManage,
  onPreview,
  onStar,
  starError,
  pending,
}: {
  item: Card & Partial<Shown>;
  hit?: Hit;
  hostId: string;
  width: number;
  theme: PluginTheme;
  now: number;
  detail?: string;
  onOpen: () => void;
  onRetry: () => void;
  onManage: () => void;
  onPreview: () => void;
  onStar: () => void;
  starError?: string;
  pending: boolean;
}) {
  const { colors: c, fontSize } = theme;
  const title = fileTitle(item.key, item.title);
  const { computer } = item;
  const remote = !!computer && computer.id !== hostId;
  // Last known cards of a computer that can't be reached now.
  const away = !!computer && !computer.live;
  const place = computer &&
    "on " + computer.label + (computer.seen ? " · last seen " + ago(computer.seen, now) : "");
  const label = title + " " + item.label + (detail ? " " + detail : "");
  const web = Platform.OS === "web";
  // Star, Quick look and Manage work on this computer's files only, while it is on.
  const tools = web && !remote && !away;
  const design = item.type === "design";
  const app = displayFormat(item) === "app";
  const icon = app ? "AppWindow" : design ? "Layers" : item.type === "spreadsheet" ? "Table" : "FileText";
  const multiple = (item.boards ?? 0) > 1;
  const height = Math.round((width * 9) / 16);
  const small = width < 235;
  const separateRows = small || !!detail;
  const muted = { color: c.foregroundMuted, fontSize: small ? 11 : (fontSize?.sm ?? 13) };
  const damage = item.archive?.damage;
  if (damage) {
    const manage = web && !damage.blocked;
    return (
      <View style={{ width, gap: 6 }}>
        <View style={{ borderColor: c.border, borderWidth: 1, borderRadius: 10, backgroundColor: c.surface1,
          padding: small ? 10 : 16, gap: 6, minHeight: height }}>
          <Text style={{ ...muted, color: c.statusWarning, fontWeight: "600" }}>Damaged archived copy</Text>
          <Text style={{ ...muted, color: c.foreground }}>{damage.reason}</Text>
          <Text style={muted}>{historySize(damage.bytes)}</Text>
        </View>
        <Text style={{ color: c.foreground, fontSize: small ? 13 : 15, fontWeight: "600" }}>{title}</Text>
        <Text style={muted}>{item.label}</Text>
        {damage.blocked && damage.blocked !== damage.reason && <Text style={muted}>{damage.blocked}</Text>}
        {manage && (
          <Pressable accessibilityRole="button" accessibilityLabel={"Manage damaged copy " + label}
            onPress={onManage} style={{ alignSelf: "flex-start", paddingVertical: 8 }}>
            <Text style={{ ...muted, color: c.accent, fontWeight: "600" }}>Manage copy…</Text>
          </Pressable>
        )}
      </View>
    );
  }
  const placeholder = (
    <View
      testID={item.interactive ? "interactive-placeholder" : "gallery-placeholder"}
      style={{ alignItems: "center", gap: 5 }}
    >
      <Icon name={icon} color={c.foregroundMuted} size={22} />
      <Text style={muted}>
        {app ? "App" : item.interactive ? "Interactive" : web ? "No preview" : formats[item.type]}
      </Text>
    </View>
  );
  const meta = [
    app && formats.app,
    design && item.boards && (!app || multiple) ? item.boards + (item.kind ? " slide" : " board") + (multiple ? "s" : "") : null,
    detail ?? ago(item.edited, now),
  ]
    .filter(Boolean)
    .join(small && detail ? "\n" : " · ");
  return (
    <View style={{ width, gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          formats[displayFormat(item)] +
          " " +
          title +
          " " +
          item.label +
          " " +
          meta +
          (place ? " " + place : "") +
          (item.updated ? " Updated since last open" : "") +
          (hit ? " " + hit.field + " " + hit.snippet : "")
        }
        testID={remote ? "computer-card" : "gallery-preview-" + item.artifactId}
        disabled={item.broken || away}
        onPress={onOpen}
        style={({ pressed }) => ({ gap: 5, opacity: away ? 0.45 : pressed ? 0.7 : 1 })}
      >
        <View
          style={{
            height,
            marginBottom: 5,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 10,
            backgroundColor: c.surface1,
            overflow: "hidden",
            borderWidth: 1,
            borderColor: c.border,
          }}
        >
          {web && item.archive && design ? (
            <ArchivePreview item={item.archive} host={hostId} theme={theme} cover />
          ) : remote && item.poster && RemotePoster ? (
            <RemotePoster item={item as Shown} height={Math.max(height - 2, 1)}>
              {placeholder}
            </RemotePoster>
          ) : web && item.poster && LibraryPoster ? (
            <LibraryPoster
              height={Math.max(height - 2, 1)}
              address={{ hostId, workspaceId: item.id, key: item.key, board: item.poster }}
            >
              {placeholder}
            </LibraryPoster>
          ) : item.still?.length ? (
            <Still rows={item.still} theme={theme} />
          ) : item.excerpt ? (
            <View
              style={{
                width: "100%",
                height: "100%",
                padding: small ? 10 : 18,
                backgroundColor: c.surface0,
                gap: 6,
              }}
            >
              <Text
                numberOfLines={1}
                style={{
                  color: c.foreground,
                  flexShrink: 0,
                  fontWeight: "600",
                  fontSize: small ? 12 : 16,
                }}
              >
                {title}
              </Text>
              <Text
                numberOfLines={Math.max(
                  1,
                  Math.floor((height - (small ? 44 : 68)) / (muted.fontSize * 1.35)),
                )}
                style={muted}
              >
                {item.excerpt}
              </Text>
            </View>
          ) : (
            placeholder
          )}
        </View>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingRight: tools ? (small || item.broken ? 64 : 96) : 0,
          }}
        >
          <Icon name={icon} size={small ? 14 : 16} color={c.foregroundMuted} />
          {item.updated && (
            <View
              accessible={false}
              style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.accent }}
            />
          )}
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              color: c.foreground,
              fontSize: small ? 13 : (fontSize?.base ?? 14),
              fontWeight: "600",
            }}
          >
            {title}
          </Text>
        </View>
        <View
          style={{
            flexDirection: separateRows ? "column" : "row",
            paddingRight: small && tools && !item.broken ? 32 : 0,
            alignItems: separateRows ? "flex-start" : "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            columnGap: 8,
            rowGap: 3,
          }}
        >
          <Text
            numberOfLines={item.archive ? 2 : 1}
            ellipsizeMode="middle"
            style={{ ...muted, maxWidth: "100%" }}
          >
            {item.label}
          </Text>
          <Text style={muted}>{meta}</Text>
        </View>
        {place && <Text numberOfLines={1} style={muted}>{place}</Text>}
        {hit && (
          <Text numberOfLines={3} style={muted}>
            <Text style={{ color: c.accent, fontWeight: "600" }}>{hit.field} · </Text>
            {hit.snippet}
          </Text>
        )}
      </Pressable>
      {tools && !item.broken && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={"Quick look " + label}
          onPress={onPreview}
          style={{
            position: "absolute",
            right: small ? 0 : 64,
            top: small ? height + 32 : height,
            padding: 8,
          }}
        >
          <Icon name="Eye" size={16} color={c.foregroundMuted} />
        </Pressable>
      )}
      {tools && item.artifactId && (
        <Pressable
          accessibilityRole="button"
          disabled={pending}
          accessibilityLabel={(item.starred ? "Unstar " : "Star ") + label}
          accessibilityState={{ selected: !!item.starred, disabled: pending }}
          onPress={onStar}
          style={{
            position: "absolute",
            top: height,
            right: item.broken ? 0 : 32,
            width: 32,
            height: 32,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {item.starred ? (
            <Text style={{ fontSize: 20, color: c.accent }}>★</Text>
          ) : (
            <Icon name="Star" size={16} color={c.foregroundMuted} />
          )}
        </Pressable>
      )}
      {tools && !item.newer && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={"Manage " + label}
          onPress={onManage}
          style={{ position: "absolute", top: height, right: 0, padding: 8 }}
        >
          <Icon name="MoreHorizontal" size={16} color={c.foregroundMuted} />
        </Pressable>
      )}
      {starError && (
        <Text accessibilityRole="alert" style={{ ...muted, color: c.statusDanger }}>
          {starError}
        </Text>
      )}
      {item.broken && (
        <View style={{ gap: 5 }}>
          <Text accessibilityRole="alert" style={{ ...muted, color: c.statusDanger }}>
            {item.newer
              ? newerMessage
              : `Broken ${item.type} · Check ${item.key}${design ? "/design.json" : item.type === "spreadsheet" ? "/spreadsheet.json" : ""}`}
          </Text>
          <Pressable accessibilityRole="button" onPress={onRetry}>
            <Text style={{ color: c.accent }}>Retry</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}
