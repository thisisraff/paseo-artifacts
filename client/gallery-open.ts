import { useQueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect } from "react";
import { openedArtifact } from "../shared/gallery-marks";

// Panel mount, retarget or re-open only. Polling a file is not a visit.
export function useGalleryOpen(
  workspaceId: string,
  design: string | undefined,
  document: string | undefined,
  revision: number,
  spreadsheet?: string,
  screenHost?: string,
) {
  const cache = useQueryClient();
  const opened = useRpc(openedArtifact);
  useEffect(() => {
    const key = document ?? spreadsheet ?? design;
    const type = document ? "document" : spreadsheet ? "spreadsheet" : "design";
    if (key)
      void opened({ workspaceId, key, type })
        .then(() => {
          if (screenHost)
            void cache.invalidateQueries({ queryKey: ["paseo-artifacts", screenHost, "gallery"] });
        })
        .catch(() => {
          /* A missing file stays unread. */
        });
  }, [workspaceId, design, document, spreadsheet, revision, opened, cache, screenHost]);
}
