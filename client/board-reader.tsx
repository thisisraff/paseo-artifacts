import type { PluginTheme } from "@getpaseo/plugin";
import { useHosts, useRpc, useSubscription } from "@getpaseo/plugin/client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { ComponentType } from "react";
import type { PosterRef } from "./canvas-types";
import { AppState, Platform } from "react-native";
import { viewBoard } from "../shared/board-view";
import { posterChanged, type PosterAddress } from "../shared/poster";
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
  ...address
}: Address & { theme: PluginTheme; hostId: string }) {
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
    refetchInterval: (query) => (!connection || query.state.error ? 3000 : false),
    queryKey: ["paseo-artifacts", hostId, "read-only", address, index],
    queryFn: () => read({ workspaceId: address.workspaceId, key: address.file, index }),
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
  return (
    <>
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
          deck={data?.deck}
          run={
            Run && data?.board && !offline && !page.isPlaceholderData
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
    </>
  );
}
