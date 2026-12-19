import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { viewBoard } from "../shared/board-view";
import { BoardView } from "./board-view";

type Address = { workspaceId: string; file: string };
export function BoardReader({
  theme,
  hostId,
  ...address
}: Address & { theme: PluginTheme; hostId: string }) {
  const read = useRpc(viewBoard);
  const [index, onStep] = useState(0);
  const page = useQuery({
    queryKey: ["paseo-artifacts", hostId, "read-only", address, index],
    queryFn: () => read({ workspaceId: address.workspaceId, key: address.file, index }),
    placeholderData: keepPreviousData,
    gcTime: 0,
    retry: false,
  });
  const { data } = page;
  return (
    <BoardView
      theme={theme}
      boards={data?.labels ?? []}
      index={index}
      onStep={onStep}
      capture={data?.capture ?? null}
      controls={data?.controls}
      loading={page.isPending || page.isPlaceholderData}
      message={
        page.isError
          ? "Can’t load the board. Check your connection and try again."
          : data?.interactive
            ? "Open this board on desktop or web to save a preview."
            : "This board is unavailable. Check its source on desktop or web."
      }
      retry={() => void page.refetch()}
    />
  );
}
