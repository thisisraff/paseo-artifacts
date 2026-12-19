import { useQuery } from "@tanstack/react-query";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { posterChanged, readPoster, type Snapshot } from "../shared/poster";
import type { PosterRef, PickerProps } from "./canvas-types";
import { stillFit } from "./still-fit";

// Serialize validated HTML in a detached document with no browsing context.
// SVG image mode cannot run code, follow links or fetch nested resources.
// Unlike even a script-disabled iframe, an image cannot retain a hung renderer.
export function still({ html, width, height }: Snapshot) {
  const doc = document.implementation.createHTMLDocument("");
  doc.documentElement.innerHTML = html;
  const body = new XMLSerializer().serializeToString(doc.documentElement);
  // A board's svg rules for icons also match this outer image. Keep the
  // viewport fixed while leaving every SVG inside the board untouched.
  const style = `all:initial!important;display:block!important;width:${width}px!important;height:${height}px!important`;
  const svg = `<svg style="${style}" xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><foreignObject width="${width}" height="${height}">${body}</foreignObject></svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

export function usePoster(address: PosterRef, revision?: string) {
  const { hostId, ...file } = address;
  const read = useRpc(readPoster);
  const [change, refresh] = useReducer((n: number) => n + 1, 0);
  const watch = useSubscription(posterChanged, file, refresh);
  return useQuery({
    queryKey: ["paseo-artifacts", hostId, "poster", file, revision, change],
    queryFn: () => read({ ...file, sourceRevision: revision }),
    gcTime: 0,
    enabled: watch.status !== "connecting",
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
}

export function Poster({
  address,
  height,
  revision,
  children,
}: {
  address: PosterRef;
  height: number | string;
  revision?: string;
  children?: React.ReactNode;
}) {
  const { data, isFetchedAfterMount, isError } = usePoster(address, revision);
  if (!isFetchedAfterMount || !data || isError) return children ?? null;
  return <StillImage height={height} capture={data} />;
}

// Chromium resolves viewport units (including Lisbon's 100dvh) and media
// queries against the CSS size of the SVG image, even with a viewBox. Lay
// out at capture size and scale only the final image, including on resize.
export function StillImage({ height, capture }: { height: number | string; capture: Snapshot }) {
  const src = useMemo(() => still(capture), [capture]);
  const image = useRef<HTMLImageElement>(null);
  const { width: sourceWidth, height: sourceHeight } = capture;
  useLayoutEffect(() => {
    const el = image.current!;
    const box = el.parentElement!;
    const observer = new ResizeObserver(([entry]) => {
      const { x, y, width, height } = stillFit(
        { width: sourceWidth, height: sourceHeight },
        entry.contentRect,
        window.devicePixelRatio,
        entry.devicePixelContentBoxSize?.[0],
      );
      el.style.transform = `translate(${x}px,${y}px) scale(${width / sourceWidth},${height / sourceHeight})`;
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [sourceWidth, sourceHeight]);
  return (
    <span
      style={{
        width: typeof height === "number" ? height * 1.5 : "100%",
        maxWidth: "100%",
        height,
        minHeight: 0,
        display: "block",
        position: "relative",
        overflow: "hidden",
        pointerEvents: "none",
        background: "#8881",
        borderRadius: 6,
      }}
    >
      <img
        ref={image}
        alt=""
        draggable={false}
        data-testid="artifact-snapshot"
        src={src}
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          transformOrigin: "top left",
          transform: "scale(0)",
          maxWidth: "none",
          width: capture.width,
          height: capture.height,
        }}
      />
    </span>
  );
}

// Native select options can't contain a picture. Keep that picker for workspaces
// without interactive files and fetch stills only while this menu is open.
export function PosterPicker({ theme, value, options, onSelect }: PickerProps) {
  const c = theme.colors;
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const label = options.find((o) => o.value === value)?.label;
  return (
    <>
      <button
        type="button"
        role="combobox"
        aria-label="Artifact file"
        aria-expanded={open}
        title={label}
        style={{
          display: "flex",
          height: 30,
          gap: 5,
          alignItems: "center",
          color: c.foreground,
          background: c.surface1,
          font: "600 13px -apple-system, sans-serif",
          borderRadius: 7,
          border: "1px solid " + c.border,
          minWidth: 68,
          width: "32%",
          maxWidth: 260,
          cursor: "pointer",
        }}
        onClick={(e) => {
          const el = menu.current!;
          const r = e.currentTarget.getBoundingClientRect();
          el.style.left = Math.max(6, Math.min(r.left, innerWidth - 316)) + "px";
          el.style.top = Math.min(r.bottom + 5, innerHeight / 2) + "px";
          el.style.maxHeight = innerHeight - parseFloat(el.style.top) - 12 + "px";
          el.showPopover();
          setOpen(true);
        }}
      >
        <span
          style={{
            textOverflow: "ellipsis",
            overflow: "hidden",
            whiteSpace: "nowrap",
            flex: 1,
            textAlign: "left",
          }}
        >
          {label}
        </span>
        ⌄
      </button>
      <div
        popover="auto"
        ref={menu}
        role="listbox"
        aria-label="Artifacts"
        onToggle={(e) => setOpen(e.currentTarget.matches(":popover-open"))}
        style={{
          margin: 0,
          padding: 5,
          width: "min(292px, 90vw)",
          overflowY: "auto",
          background: c.surface0,
          color: c.foreground,
          border: "1px solid " + c.border,
          borderRadius: 10,
          boxShadow: "0 8px 28px #0002",
        }}
      >
        {open &&
          options.map((o) => (
            <button
              key={o.value}
              role="option"
              disabled={o.disabled}
              aria-selected={o.value === value}
              onClick={() => {
                menu.current?.hidePopover();
                onSelect(o.value);
              }}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                width: "100%",
                padding: 9,
                borderRadius: 7,
                border: 0,
                textAlign: "left",
                background: o.value === value ? c.surface2 : "transparent",
                color: o.disabled ? c.foregroundMuted : "inherit",
                cursor: o.disabled ? "default" : "pointer",
              }}
            >
              <span style={{ overflowWrap: "anywhere", flex: 1 }}>
                {o.label}
                {o.poster && (
                  <small style={{ display: "block", marginTop: 3, color: c.foregroundMuted }}>
                    Interactive
                  </small>
                )}
              </span>
              {o.poster && <Poster address={o.poster} height={56} />}
            </button>
          ))}
      </div>
    </>
  );
}
