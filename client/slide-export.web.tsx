import { useRpc } from "@getpaseo/plugin/client";
import { useState, type CSSProperties } from "react";
import { chunkSize, exportDeck } from "../shared/slide-export";
import { readPoster } from "../shared/poster";
import type { CanvasProps } from "./canvas-types";
import { address } from "./interactive.web";
import { usePoster } from "./poster.web";
import { still } from "./still.web";
import { imageQuery } from "./images";
import { readImage, withImages } from "../shared/images";
import { useCopyPath } from "./copy-path";

type Picture = Parameters<typeof imageQuery>[1];
async function raster(picture: Picture, html: string, width: number, height: number) {
  const pictures = await imageQuery(html, picture).queryFn();
  if (Object.values(pictures).includes(null)) throw Error("Missing picture");
  const image = new Image();
  image.src = still({ html: withImages(html, pictures), width, height });
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  try {
    // Software readback avoids GPU rounding differences between identical exports.
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw Error();
    context.drawImage(image, 0, 0, width, height);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((data) => (data ? resolve(data) : reject()), "image/png"),
    );
    return blob;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function base64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(blob);
  });
}

class ExportError extends Error {
  constructor(
    message: string,
    readonly missingStill?: string,
  ) {
    super(message);
  }
}

function MissingStill({
  studio,
  index,
  button,
  selectStill,
  message,
}: {
  studio: CanvasProps;
  index: number;
  button: CSSProperties;
  selectStill: (id: string) => void;
  message: string;
}) {
  const page = studio.boards[index];
  const poster = usePoster(address(studio, page), page.sourceRevision);
  if (poster.isFetchedAfterMount && poster.data)
    return <>Slide {index + 1} is ready. Retry export.</>;
  return (
    <>
      {message}{" "}
      <button style={button} onClick={() => selectStill(page.id)}>
        Go to slide {index + 1}
      </button>
    </>
  );
}

// The menu item that exports, and what to say about it.
export function useDeckExport({
  studio,
  button,
  busy,
  draft,
  selectStill,
}: {
  studio: CanvasProps;
  button: CSSProperties;
  busy: boolean;
  draft: boolean;
  selectStill: (id: string) => void;
}) {
  const {
    workspaceId,
    fileKey: key,
    revision,
    boards,
    theme: { colors: c },
  } = studio;
  const send = useRpc(exportDeck);
  const read = useRpc(readPoster);
  const picture = useRpc(readImage);
  const [progress, setProgress] = useState("");
  const [result, setResult] = useState<{
    revision: string;
    message: string;
    failed: boolean;
    missingStill?: string;
    file?: string;
  }>();
  const copyPath = useCopyPath();
  const current = result?.revision === revision ? result : undefined;
  async function request(input: Parameters<typeof send>[0]) {
    const response = await send(input);
    if (response.status === "failed")
      throw new ExportError(response.message, response.missingStill);
    return response;
  }
  async function run() {
    setProgress("Preparing…");
    setResult(undefined);
    let ticket: string | undefined;
    try {
      const start = await request({ action: "start", workspaceId, key, revision });
      if (start.status !== "ready") throw Error();
      ticket = start.ticket;
      for (const [index, page] of boards.entries()) {
        setProgress("Exporting slide " + (index + 1) + " of " + boards.length + "…");
        const html =
          page.mode === "interactive"
            ? (
                await read({
                  workspaceId,
                  key,
                  board: page.id,
                  sourceRevision: page.sourceRevision,
                })
              )?.html
            : page.html;
        if (!html)
          throw new ExportError(
            "Slide " + (index + 1) + " has no current still. Check the slide, then retry.",
            page.mode === "interactive" ? page.id : undefined,
          );
        const png = await raster(picture, html, page.width, page.height).catch(() => {
          throw new ExportError(
            "Couldn’t render slide " + (index + 1) + ". Check the slide and retry.",
          );
        });
        // Slice before base64 conversion. The server reassembles complete PNG bytes.
        const step = (chunkSize / 4) * 3;
        for (let offset = 0; offset < png.size; offset += step) {
          const data = await base64(png.slice(offset, offset + step));
          await request({
            action: "part",
            ticket,
            index,
            offset: (offset / 3) * 4,
            data,
            last: offset + step >= png.size,
          });
        }
      }
      setProgress("Saving PowerPoint…");
      const saved = await request({ action: "finish", ticket });
      ticket = undefined;
      if (saved.status !== "exported") throw Error();
      setResult({ revision, failed: false, message: "Saved " + saved.file, file: saved.file });
    } catch (error) {
      if (ticket) void send({ action: "cancel", ticket }).catch(() => {});
      setResult({
        revision,
        failed: true,
        missingStill: error instanceof ExportError ? error.missingStill : undefined,
        message:
          error instanceof ExportError
            ? error.message
            : "Couldn’t export. Check your connection and retry.",
      });
    } finally {
      setProgress("");
    }
  }
  const missing = boards.findIndex((page) => page.id === current?.missingStill);
  const unavailable = busy || draft || !!progress;
  const notice =
    progress || (draft ? "Save or discard all speaker notes before exporting." : current?.message);
  return {
    item: {
      key: "export",
      label: "Export to PowerPoint",
      icon: "Download",
      disabled: unavailable,
      press: () => void run(),
    },
    notice: notice && (
        <div
          role={current?.failed ? "alert" : "status"}
          style={{ flexBasis: "100%", overflowWrap: "anywhere", fontSize: 12, color: c.foreground }}
        >
          {missing >= 0 && !draft ? (
            <MissingStill
              studio={studio}
              index={missing}
              button={button}
              selectStill={selectStill}
              message={notice}
            />
          ) : (
            notice
          )}
          {!progress && !draft && current?.failed && (
            <button style={{ ...button, marginLeft: 8 }} disabled={busy} onClick={() => void run()}>
              Retry export
            </button>
          )}
          {!progress && !draft && current?.file && (
            <button style={{ ...button, marginLeft: 8 }} onClick={() => copyPath.copy(current.file!)}>
              {copyPath.label}
            </button>
          )}
        </div>
    ),
  };
}
