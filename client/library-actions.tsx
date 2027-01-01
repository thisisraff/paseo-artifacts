import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { DocumentMarkdown } from "./document-markdown";
import { Still as SheetStill } from "./sheet-still";
import { copySource, deleteNotice, deletedNotice, removalRequest } from "./workspace";
import { BoardView } from "./board-view";
import { useQuery, useQueryClient, useMutation, keepPreviousData } from "@tanstack/react-query";
import { type ComponentType, type ReactNode, useState } from "react";
import { Platform, Pressable, ScrollView, View, Text } from "react-native";
import {
  inspectArchive,
  continueArtifact,
  prepareRemoval,
  removeArtifact,
  displayFormat,
  formats,
  type ArchiveItem,
  type LibrarySource,
} from "../shared/library";
import type { Card } from "../shared/gallery";
import type { Snapshot } from "../shared/poster";

const Still: ComponentType<{ height: string; capture: Snapshot; children: ReactNode }> | null =
  Platform.OS === "web" ? require("./poster.web").StillImage : null;

export function historySize(bytes?: number) {
  if (bytes === undefined) return "Size unavailable";
  const size = bytes < 1024 ? bytes + " B" : bytes < 1048576
    ? (bytes / 1024).toFixed(1) + " KB" : (bytes / 1048576).toFixed(1) + " MB";
  return "History · " + size;
}

export function ArchivePreview({
  item,
  host,
  theme,
  cover = false,
}: {
  item: ArchiveItem;
  host: string;
  theme: PluginTheme;
  cover?: boolean;
}) {
  const [board, select] = useState(0);
  const read = useRpc(inspectArchive);
  const cache = useQueryClient();
  const preview = useQuery({
    queryKey: [
      "paseo-artifacts",
      host,
      "archived",
      item.artifactId,
      item.workspace,
      item.snapshot,
      board,
      cover,
    ],
    queryFn: () => read({ item, board, cover }).catch(error => {
      void cache.invalidateQueries({ queryKey: ["paseo-artifacts", host, "archive"] });
      throw error;
    }),
    placeholderData: Platform.OS === "web" ? undefined : keepPreviousData,
    retry: false,
    staleTime: cover ? Infinity : 0,
    gcTime: cover ? 60000 : 0,
    refetchOnWindowFocus: false,
  });
  const { data } = preview;
  const c = theme.colors;
  const muted = { color: c.foregroundMuted, fontSize: theme.fontSize?.sm ?? 13 };
  if (preview.isError)
    return cover ? (
      <Text style={muted}>No preview</Text>
    ) : (
      <Pressable accessibilityRole="button" onPress={() => void preview.refetch()}>
        <Text style={{ color: c.statusDanger }}>Snapshot unavailable. Retry</Text>
      </Pressable>
    );
  if (!data) return <Text style={muted}>Loading preview…</Text>;
  if (data.still?.length) return <SheetStill rows={data.still} theme={theme} />;
  if (data.markdown !== undefined) return <DocumentMarkdown theme={theme}>{data.markdown}</DocumentMarkdown>;
  if (!cover && Platform.OS !== "web")
    return (
      <BoardView
        zoom
        theme={theme}
        boards={data.labels ?? []}
        index={board}
        onStep={select}
        // An App that never worked has a still without a picture.
        capture={data.capture?.html ? { ...data.capture, width: data.reader?.width ?? data.capture.width, height: data.reader?.height ?? data.capture.height } : null}
        page={data.reader?.page}
        controls={data.controls}
        loading={preview.isPlaceholderData}
        message="No saved preview for this archived board."
        retry={() => void preview.refetch()}
      />
    );
  const missing = <Text style={muted}>No still available</Text>;
  const picture =
    data.capture && Still ? (
      <Still height="100%" capture={data.capture}>{missing}</Still>
    ) : (
      missing
    );
  if (cover) return picture;
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {data.labels?.map((label, i) => (
          <Pressable
            key={i}
            accessibilityRole="button"
            accessibilityState={{ selected: i === board }}
            onPress={() => select(i)}
            style={{
              padding: 9,
              borderRadius: 7,
              backgroundColor: i === board ? c.surface2 : c.surface1,
            }}
          >
            <Text style={{ color: c.foreground }}>{label}</Text>
          </Pressable>
        ))}
      </View>
      <View
        style={{
          width: "100%",
          aspectRatio: data.capture?.html ? data.capture.width / data.capture.height : 1.6,
          maxHeight: 840,
          backgroundColor: c.surface1,
          justifyContent: "center",
          alignItems: "center",
        }}
      >
        {picture}
      </View>
    </View>
  );
}

export function LibraryActions({
  card,
  choosing,
  theme,
  host,
  options,
  back,
  refresh,
  open,
}: {
  card: Card;
  choosing?: boolean;
  theme: PluginTheme;
  host: string;
  options: { id: string; label: string }[];
  back: () => void;
  refresh: () => void;
  open: (workspaceId: string, key: string) => void;
}) {
  const [step, setStep] = useState<"details" | "choose" | "delete" | "done">(
    choosing ? "choose" : "details",
  );
  const source: LibrarySource = copySource(card);
  const refusal = (error: Error) =>
    error.message.match(/Move “.+?” out of this artifact’s folder, then delete again\./)?.[0];
  const copyRpc = useRpc(continueArtifact);
  const prepareRpc = useRpc(prepareRemoval);
  const removeRpc = useRpc(removeArtifact);
  const damage = card.archive?.damage;
  const onError = () => { if (card.archive) refresh(); };
  const copy = useMutation({
    onError,
    mutationFn: copyRpc,
    onSuccess: (result, input) => {
      refresh();
      if (!result.renamed) open(input.workspaceId, result.key);
    },
  });
  const prepare = useMutation({
    mutationFn: prepareRpc,
    onError,
    onSuccess: () => {
      remove.reset();
      setStep("delete");
    },
  });
  const remove = useMutation({
    mutationFn: removeRpc,
    onError,
    onSuccess: () => {
      refresh();
      setStep("done");
    },
  });
  const busy = copy.isPending || prepare.isPending || remove.isPending;
  const destinations = card.archive ? options : options.filter((option) => option.id !== card.id);
  const c = theme.colors;
  const text = { color: c.foreground, fontSize: theme.fontSize?.base ?? 14 };
  const muted = { ...text, color: c.foregroundMuted };
  function button(label: string, press: () => void, danger = false, disabled = false) {
    return (
      <Pressable
        key={label}
        accessibilityRole="button"
        disabled={busy || disabled}
        onPress={press}
        style={{
          backgroundColor: c.surface1,
          borderWidth: 1,
          borderColor: c.border,
          borderRadius: 8,
          paddingHorizontal: 14,
          paddingVertical: 10,
          opacity: busy || disabled ? 0.5 : 1,
        }}
      >
        <Text style={{ ...text, color: danger ? c.statusDanger : c.foreground, fontWeight: "600" }}>
          {label}
        </Text>
      </Pressable>
    );
  }
  if (Platform.OS !== "web" && card.archive && !damage) {
    const archive = <ArchivePreview item={card.archive} host={host} theme={theme} />;
    return (
      <View style={{ flex: 1, backgroundColor: c.surface0 }}>
        <View style={{ flexDirection: "row", gap: 12, alignItems: "center", padding: 10 }}>
          {button("Back to gallery", back)}
          <Text style={{ ...text, flex: 1, fontWeight: "600" }} numberOfLines={1}>
            {card.title}
          </Text>
        </View>
        {card.type === "document" ? (
          <ScrollView contentContainerStyle={{ padding: 18 }}>{archive}</ScrollView>
        ) : (
          archive
        )}
      </View>
    );
  }
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.surface0 }}
      contentContainerStyle={{ padding: 20 }}
    >
      <View style={{ maxWidth: 960, width: "100%", alignSelf: "center", gap: 16 }}>
        <View style={{ alignSelf: "flex-start" }}>{button("Back to gallery", back)}</View>
        <View style={{ gap: 6 }}>
          <Text
            accessibilityRole="header"
            style={{ ...text, fontWeight: "600", fontSize: theme.fontSize?.["2xl"] ?? 24 }}
          >
            {card.title}
          </Text>
          <Text style={muted}>
            {damage ? "Damaged archived copy" : formats[displayFormat(card)]} · {card.label}
          </Text>
        </View>
        {damage && step !== "done" && (
          <View style={{ gap: 6 }}>
            <Text accessibilityRole="alert" style={text}>{damage.reason}</Text>
            <Text style={muted}>{historySize(damage.bytes)} · Includes any shared history.</Text>
            {damage.blocked && damage.blocked !== damage.reason && <Text style={muted}>{damage.blocked}</Text>}
          </View>
        )}
        {(step === "details" || (step === "choose" && damage)) && (
          <>
            {card.archive && !damage && (
              <Text style={muted}>
                Read only · Editing, Ask and pins are unavailable. Continue in a workspace to make
                changes.
              </Text>
            )}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
              {!card.broken && !damage && button("Continue in…", () => setStep("choose"))}
              {(Platform.OS === "web" || !card.archive) && !damage?.blocked &&
                button("Delete…", () => prepare.mutate(removalRequest(card)), true)}
            </View>
            {prepare.isError && (
              <Text accessibilityRole="alert" style={{ color: c.statusDanger }}>
                {refusal(prepare.error) ?? "Couldn’t verify this copy. Refresh the gallery and try again."}
              </Text>
            )}
            {card.archive && !damage && <ArchivePreview item={card.archive} host={host} theme={theme} />}
          </>
        )}
        {step === "choose" && !damage &&
          (copy.data ? (
            <>
              <Text style={text}>Name already in use. Saved as {copy.data.key}</Text>
              {button("Open copy", () => open(copy.variables!.workspaceId, copy.data!.key))}
            </>
          ) : (
            <>
              <Text style={text}>Choose a workspace for the editable copy.</Text>
              {copy.isError && (
                <Text accessibilityRole="alert" style={{ color: c.statusDanger }}>
                  Couldn’t copy. Check workspace access and refresh the gallery before retrying.
                </Text>
              )}
              {!destinations.length && <Text style={muted}>Open another workspace in Paseo first.</Text>}
              {destinations.map((option) => (
                <View key={option.id}>
                  {button(option.label, () => copy.mutate({ source, workspaceId: option.id }))}
                </View>
              ))}
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={() => setStep("details")}
                style={{ alignSelf: "flex-start", padding: 10 }}
              >
                <Text style={muted}>Cancel</Text>
              </Pressable>
            </>
          ))}
        {step === "delete" && (
          <>
            <Text accessibilityRole="header" style={{ ...text, fontWeight: "600" }}>
              Delete this copy?
            </Text>
            <Text style={text}>{deleteNotice(card)}</Text>
            {prepare.data?.files?.map((file) => (
              <Text key={file} style={{ ...muted, fontFamily: "monospace" }}>
                {file}
              </Text>
            ))}
            {button("Cancel", () => setStep("details"))}
            {button(
              "Delete",
              () => remove.mutate({ ticket: prepare.data!.ticket, confirm: "delete-copy" }),
              true,
              remove.isError,
            )}
            {remove.isError && (
              <Text accessibilityRole="alert" style={{ color: c.statusDanger }}>
                {refusal(remove.error) ?? "Couldn’t delete this copy. Check for changes or extra files, then refresh the gallery and try again."}
              </Text>
            )}
          </>
        )}
        {step === "done" && (
          <Text style={text}>{deletedNotice(card)}</Text>
        )}
        {busy && <Text style={muted}>Working…</Text>}
      </View>
    </ScrollView>
  );
}
