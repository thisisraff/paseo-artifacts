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
) {
  const opened = useRpc(openedArtifact);
  useEffect(() => {
    const key = document ?? spreadsheet ?? design;
    const type = document ? "document" : spreadsheet ? "spreadsheet" : "design";
    if (key)
      void opened({ workspaceId, key, type }).catch(() => {
        /* A missing file stays unread. */
      });
  }, [workspaceId, design, document, spreadsheet, revision, opened]);
}
