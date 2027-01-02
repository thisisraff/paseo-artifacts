import type { PluginTheme } from "@getpaseo/plugin";
import { useHosts, useRpc, useSubscription } from "@getpaseo/plugin/client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { ComponentType } from "react";
import type { PosterRef } from "./canvas-types";
import { AppState, Platform, View } from "react-native";
import { viewBoard } from "../shared/board-view";
import { posterChanged, type PosterAddress } from "../shared/poster";
import { PhoneComments, type CommentDraft, type Selection } from "./phone-comments";
import { BoardView } from "./board-view";

// Watch only the selected interactive board, including when its first capture
// has yet to arrive. Source changes and new desktop captures use the same event.
function WatchBoard({ address, refresh }: { address: PosterAddress; refresh: () => void }) {
  useSubscription(posterChanged, address, refresh);
  return null;
}

export type PhoneRunProps = { address: PosterRef; theme: PluginTheme; close: () => void };
const Run: ComponentType<PhoneRunProps> | null =
  Platform.OS === "web" ? require("./phone-run.web").PhoneRun : null;

type Address = { workspaceId: string; file: string };
export function BoardReader({
  theme,
  hostId,
  chat,
  allowComments,
  drafts,
  remember,
  ...address
}: Address & {
  theme: PluginTheme;
  hostId: string;
  chat?: string;
  allowComments?: boolean;
  drafts?: CommentDraft[];
  remember?: (drafts: CommentDraft[]) => void;
}) {
  const surface = useRef<View>(null);
  const [offset, setOffset] = useState(0);
  const [commenting, comment] = useState(false);
  const [selection, select] = useState<Selection>();
  const [running, run] = useState<string>();
  const read = useRpc(viewBoard);
  const [index, onStep] = useState(0);
  const connection = useHosts().find((host) => host.serverId === hostId)?.status;
  const offline = connection !== undefined && connection !== "online";
  const page = useQuery({
    // Re-enabling a stale query fetches again. A subscription alone cannot
    // recover a source change or capture missed while the phone was offline.
    enabled: !offline,
    staleTime: 0,
    refetchInterval: (query) => (commenting || !connection || query.state.error ? 3000 : false),
    queryKey: ["paseo-artifacts", hostId, "read-only", address, index, commenting],
    queryFn: () =>
      read({ workspaceId: address.workspaceId, key: address.file, index, comments: commenting }),
    placeholderData: keepPreviousData,
    gcTime: 0,
    retry: false,
  });
  const { data, refetch } = page;
  useEffect(() => {
    if (offline) return;
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") void refetch();
    });
    return () => listener.remove();
  }, [offline, refetch]);
  const comments = commenting && !page.isPlaceholderData ? data?.comments : undefined;
  return (
    <View
      ref={surface}
      style={{ flex: 1 }}
      onLayout={() => {
        // The keyboard is measured from the window, the sheet from Paseo’s header.
        if (Platform.OS !== "web") surface.current?.measureInWindow((_, y) => setOffset(y));
      }}
    >
      {!offline && data?.board && !page.isPlaceholderData && (
        <WatchBoard
          address={{ workspaceId: address.workspaceId, key: address.file, board: data.board }}
          refresh={() => void page.refetch()}
        />
      )}
      {Run && running ? (
        <Run
          theme={theme}
          address={{ hostId, workspaceId: address.workspaceId, key: address.file, board: running }}
          close={() => {
            run(undefined);
            void refetch();
          }}
        />
      ) : (
        <BoardView
          zoom
          comment={
            allowComments && !commenting && data?.capture && !offline && !page.isPlaceholderData
              ? () => comment(true)
              : undefined
          }
          comments={comments}
          pick={(target) => comments && select({ target, revision: comments.revision })}
          openPin={(pin) =>
            comments &&
            select({
              pin,
              revision: comments.revision,
              generation: comments.pins.find((p) => p.pin === pin)?.generation,
            })
          }
          deck={data?.deck}
          run={
            !commenting && Run && data?.board && !offline && !page.isPlaceholderData
              ? () => run(data.board)
              : undefined
          }
          theme={theme}
          boards={data?.labels ?? []}
          index={index}
          onStep={onStep}
          capture={offline && page.isPlaceholderData ? null : (data?.capture ?? null)}
          page={data?.page}
          refreshNotice={
            offline
              ? "Offline. This preview may be out of date."
              : page.isError
                ? "Couldn’t refresh. This preview may be out of date."
                : undefined
          }
          staleSavedAt={data?.staleSavedAt}
          controls={data?.controls}
          loading={!offline && (page.isPending || page.isPlaceholderData)}
          message={
            offline
              ? "Offline. Reconnect to load the board."
              : page.isError
                ? "Can’t load the board. Check your connection and try again."
                : data?.interactive
                  ? "Open this board on desktop or web to save a preview."
                  : "This board is unavailable. Check its source on desktop or web."
          }
          retry={offline ? undefined : () => void refetch()}
        />
      )}
      {allowComments && !running && commenting && (
        <PhoneComments
          offset={offset}
          drafts={drafts}
          remember={remember ?? (() => {})}
          {...address}
          chat={chat}
          theme={theme}
          data={comments}
          offline={offline}
          selection={selection}
          select={select}
          refresh={async (edit) => {
            const latest = (await refetch()).data?.comments;
            if (
              edit &&
              !latest?.pins.some(
                (p) => p.pin === edit.pin && p.generation === edit.generation && !p.sent,
              )
            )
              return;
            return latest?.revision;
          }}
          preview={() => {
            select(undefined);
            comment(false);
          }}
        />
      )}
    </View>
  );
}
