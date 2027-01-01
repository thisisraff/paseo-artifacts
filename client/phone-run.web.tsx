import { useRpc } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { readDesign } from "../shared/creation";
import { appPage, openApp, readAppRuntime } from "../shared/app-runtime";
import { Running, type Phase } from "./interactive.web";
import { HoldLoad, LiveSlot } from "./recovery.web";
import type { PhoneRunProps } from "./board-reader";

// Mounted only by Run. The reader never receives the program.
export function PhoneRun({ address, theme, close }: PhoneRunProps) {
  const { workspaceId, key, board } = address;
  const read = useRpc(readDesign);
  const open = useRpc(openApp);
  const runtime = useRpc(readAppRuntime);
  const [phase, set] = useState<Phase>("starting");
  const query = useQuery({
    queryKey: ["paseo-artifacts", address.hostId, "phone-run", workspaceId, key, board],
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const page = (await read({ workspaceId, key })).boards.find((b) => b.id === board);
      if (!page?.sourceRevision || page.error) throw Error("Board unavailable");
      if (page.mode === "component") {
        const app = await open({ workspaceId, key, board, sourceRevision: page.sourceRevision });
        if (!app.code || app.savedAt || !app.revision) throw Error("App unavailable");
        return {
          ...page,
          sourceRevision: app.revision,
          html: appPage(await runtime({ hash: app.runtime }), app.code),
          remembers: app.code.includes("useBoardData"),
        };
      }
      if (!page.html || page.mode !== "interactive") throw Error("No program");
      return { ...page, remembers: false };
    },
  });
  useEffect(() => {
    if (phase === "stopped") close();
  }, [phase, close]);
  const page = query.data;
  const failed = query.isError || !["starting", "running", "stopping", "stopped"].includes(phase);
  const fail = () => set("script");
  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        color: theme.colors.foreground,
      }}
    >
      <div
        style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", padding: 6 }}
      >
        {failed && <span role="alert">Couldn’t run this board. Check the source and retry.</span>}
        <button
          style={{
            minHeight: 36,
            paddingInline: 16,
            border: 0,
            borderRadius: 8,
            background: theme.colors.surface2,
            color: theme.colors.foreground,
          }}
          onClick={() => (phase === "running" ? set("stopping") : close())}
        >
          Stop
        </button>
      </div>
      {!failed && page && phase !== "stopped" && (
        <LiveSlot stop={set}>
          <HoldLoad>
            {(ready) => (
              <Running
                {...{ page, address, phase, theme, ready }}
                set={set}
                app={
                  page.mode === "component"
                    ? {
                        remembers: page.remembers,
                        script: fail,
                        hung: fail,
                        message: () => {},
                      }
                    : undefined
                }
              />
            )}
          </HoldLoad>
        </LiveSlot>
      )}
    </div>
  );
}
