import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { address, usePlayback } from "./interactive.web";
import { usePoster } from "./poster.web";
import type { CanvasProps, Page } from "./canvas-types";

// Mount only for the selected interactive slide. Canvas owns the live frame,
// capture validation and save. Its poster subscription confirms the saved still.
export function SlideStill({
  studio,
  page,
  button,
  trigger,
  children,
}: {
  studio: CanvasProps;
  page: Page;
  button: CSSProperties;
  trigger: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, fit] = useState(1);
  const playback = usePlayback(studio, page, undefined, scale);
  const { stop } = playback;
  const poster = usePoster(address(studio, page), page.sourceRevision);
  const [started, setStarted] = useState<number>();
  const [message, report] = useState("");
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) =>
      fit(Math.min(contentRect.width / page.width, contentRect.height / page.height)),
    );
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [page.width, page.height]);
  useEffect(() => {
    if (started === undefined) return;
    function finish(text: string) {
      stop();
      setStarted(undefined);
      report(text);
    }
    if (poster.data && poster.dataUpdatedAt > started) {
      finish("Still saved.");
      return;
    }
    const failed = "Still not saved. Check the slide and connection, then try again.";
    if (!playback.playing) return finish(failed);
    const timer = setTimeout(() => finish(failed), 10000);
    return () => clearTimeout(timer);
  }, [started, poster.data, poster.dataUpdatedAt, playback.playing, stop]);
  return (
    <>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
          padding: "0 12px 8px",
        }}
      >
        <button
          style={button}
          ref={trigger}
          onClick={() => {
            if (playback.playing) {
              stop();
              setStarted(undefined);
              return;
            }
            report("");
            setStarted(Date.now());
            playback.start();
          }}
        >
          {playback.playing ? "Stop" : "Run and save still"}
        </button>
        <span role="status">
          {playback.playing ? "Saving still…" : message || "Run only trusted slides."}
        </span>
      </div>
      <SlideStage box={box}>
        {playback.playing ? (
          <div
            style={{
              width: page.width,
              height: page.height,
              transformOrigin: "top left",
              transform: "scale(" + scale + ")",
              display: "flex",
              flexDirection: "column",
            }}
          >
            {playback.content}
          </div>
        ) : (
          children
        )}
      </SlideStage>
    </>
  );
}

export function SlideStage({
  box,
  children,
}: {
  box?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  return (
    <div
      style={{
        flex: 1,
        minHeight: 135,
        containerType: "size",
        display: "grid",
        placeItems: "center",
        margin: "0 12px",
      }}
    >
      <div
        ref={box}
        style={{
          width: "min(100cqw, 177.777cqh)",
          aspectRatio: "16/9",
          background: "#fff",
          color: "#333",
          borderRadius: 7,
          boxShadow: "0 1px 6px #0002",
          overflow: "hidden",
          position: "relative",
        }}
      >
        {children}
      </div>
    </div>
  );
}
