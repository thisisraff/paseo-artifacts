import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { boardData, usesData } from "../shared/board-data";
import { savePoster } from "../shared/poster";
import { liveBoard } from "./board-data";
import type { Page, PosterRef } from "./canvas-types";

export { dataBridge } from "./board-data";

export function useLiveBoard({ hostId, workspaceId, key }: Omit<PosterRef, "board">) {
  const call = useRpc(boardData);
  const save = useRpc(savePoster);
  const cache = useQueryClient();
  return useCallback(
    ({ id: board, html, sourceRevision }: Page, remembers = usesData(html!)) =>
      liveBoard(
        { remembers, sourceRevision: sourceRevision! },
        { hostId, workspaceId, key, board },
        {
          call,
          save,
          changed: () =>
            void cache.invalidateQueries({
              queryKey: ["paseo-artifacts", hostId, "poster", { workspaceId, key }],
            }),
        },
      ),
    [call, save, cache, hostId, workspaceId, key],
  );
}
