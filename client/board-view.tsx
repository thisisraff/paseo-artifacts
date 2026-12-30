import type { PluginTheme } from "@getpaseo/plugin";
import { HtmlFrame, Icon, Select, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { useState, useLayoutEffect, useRef, useMemo, type ComponentType } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import type { Controls } from "../shared/design";
import type { Snapshot } from "../shared/poster";
import { fitBoard, readPlace, type Place } from "./fit-board";
import { useImages } from "./images";
import { leftMessage } from "./frame";

const closed = { resourceDomains: [], connectDomains: [] };
export type BoardViewProps = {
  boards: readonly string[];
  index: number;
  onStep: (next: number) => void;
  capture: Snapshot | null;
  controls?: Controls;
  // An interactive still can extend beyond its recorded screen, so its frame fills the pane and
  // scrolls itself. A slide or fixed board has none, and keeps its own screen for bottom anchors.
  page?: { deviceWidth: boolean };
  staleSavedAt?: number;
  refreshNotice?: string;
  theme: PluginTheme;
  loading?: boolean;
  message?: string;
  retry?: () => void;
};

function BoardPicker({ boards, index, onStep, loading, theme }: BoardViewProps) {
  const c = theme.colors;
  const button = (step: -1 | 1) => {
    const next = index + step;
    const disabled = loading || next < 0 || next >= boards.length;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={step < 0 ? "Previous board" : "Next board"}
        disabled={disabled}
        onPress={() => onStep(next)}
        style={{
          width: 44,
          height: 44,
          alignItems: "center",
          justifyContent: "center",
          opacity: disabled ? 0.35 : 1,
        }}
      >
        <Icon name={step < 0 ? "ChevronLeft" : "ChevronRight"} color={c.foreground} size={20} />
      </Pressable>
    );
  };
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 8,
        borderBottomColor: c.border,
        borderBottomWidth: 1,
        minHeight: 48,
      }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Select
          title="Board"
          icon="PanelsTopLeft"
          value={String(index)}
          options={boards.map((label, i) => ({ label, value: String(i) }))}
          onValueChange={({ value }) => onStep(Number(value))}
        />
      </View>
      {boards.length > 1 && (
        <>
          {button(-1)}
          <Text style={{ fontSize: 12, color: c.foregroundMuted }}>
            {index + 1} / {boards.length}
          </Text>
          {button(1)}
        </>
      )}
    </View>
  );
}

export type SlideStatus = "loading" | "ready" | "failed" | "closed";

// Web supplies the inert image component or a sandbox session, never both.
// Native readers only accept a validated capture from the read-only RPC.
type Slide = { slide: Snapshot } & (
  | { still: ComponentType<{ capture: Snapshot; height: string }> }
  | {
      onMessage: (message: unknown, reply: (value: unknown) => void) => void;
      onReady: () => void;
      onStatus: (status: SlideStatus) => void;
    }
);

export function BoardView(props: BoardViewProps | Slide) {
  const reader = "boards" in props ? props : undefined;
  const { capture, controls, page, loading, message, retry, index } = reader ?? {};
  const slide = "slide" in props ? props.slide : undefined;
  const Still = "still" in props ? props.still : undefined;
  const onMessage = "onMessage" in props ? props.onMessage : undefined;
  const onReady = "onReady" in props ? props.onReady : undefined;
  const onStatus = "onStatus" in props ? props.onStatus : undefined;
  const c = reader?.theme.colors;
  const scroll = useRef<ScrollView>(null);
  const [width, measure] = useState(0);
  const [attempt, reset] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  // The board that last loaded. Its next still replaces it without a loading screen in between.
  const shown = useRef<number>(undefined);
  // Where the board on screen is read. Each page gets a number, so a late
  // message from a page already replaced can't move the next one.
  const place = useRef({ board: -1, frame: 0, read: { top: 0, inner: [] } as Place });
  const { html: stillHtml, width: stillWidth, height: stillHeight } = capture ?? {};
  const deviceWidth = page?.deviceWidth;
  const fitted = useMemo(() => {
    if (index === undefined || !stillHtml || !stillWidth || !stillHeight) return null;
    const still = { html: stillHtml, width: stillWidth, height: stillHeight };
    const ios = Platform.OS === "ios";
    if (deviceWidth === undefined) return fitBoard(still, width, controls, undefined, ios);
    // A first open or another board starts at the top. A new still of the
    // board being read resumes where the last page reported.
    const last = place.current;
    if (last.board !== index) Object.assign(last, { board: index, read: { top: 0, inner: [] } });
    last.frame += 1;
    return fitBoard(still, width, controls, { deviceWidth, ...last.read, frame: last.frame }, ios);
  }, [stillHtml, stillWidth, stillHeight, width, controls, deviceWidth, index]);
  const frameId = place.current.frame;
  const html = useImages((onMessage ? slide?.html : fitted?.html) ?? "") || undefined;
  const mounted = useRef(false);
  const live = useRef<HtmlFrameHandle>(null);
  useLayoutEffect(() => {
    if (!html) return;
    mounted.current = true;
    if (index === undefined || shown.current !== index) {
      scroll.current?.scrollTo({ y: 0, animated: false });
      setStatus("loading");
    }
    const timer = setTimeout(
      () => setStatus((s) => (s === "loading" ? "failed" : s)),
      onMessage ? 6000 : 12000,
    );
    return () => {
      mounted.current = false;
      clearTimeout(timer);
    };
  }, [html, attempt, onMessage, index]);
  useLayoutEffect(() => {
    onStatus?.(status);
    return () => onStatus?.("closed");
  }, [status, onStatus]);
  const failed = status === "failed" && !!html;
  const frame = html && (
    <HtmlFrame
      key={attempt}
      ref={live}
      testID={onMessage && "present-interactive"}
      html={html}
      csp={closed}
      height={fitted?.height}
      fill={!!onMessage || !!page}
      // Also for a fixed board, which fits and takes no touches. When scrolling is off, the iOS
      // web view resets its own bounds on each scroll event, which can move the page off the frame.
      scrollEnabled
      onMessage={
        (onMessage || page) &&
        ((message) => {
          if (!onMessage) {
            place.current.read = readPlace(message, frameId) ?? place.current.read;
            return;
          }
          if (!mounted.current) return;
          if (message === leftMessage) return setStatus("failed");
          onMessage(message, (value) => live.current?.postMessage(value));
        })
      }
      onLoad={() => {
        // While another board loads, this is still the last one.
        if (!loading) shown.current = index;
        onReady?.();
        setStatus("ready");
      }}
      onError={({ type }) => {
        // A refused message leaves the page as it was.
        if (type !== "message") setStatus("failed");
      }}
    />
  );
  const notice = { color: c?.foreground, paddingHorizontal: 12, paddingVertical: 6, fontSize: 13 };
  return (
    <View style={{ flex: 1, backgroundColor: c?.surface0 }}>
      {reader && reader.boards.length > 0 && <BoardPicker {...reader} />}
      {capture && !loading && reader?.refreshNotice && (
        <Text accessibilityLiveRegion="polite" style={notice}>{reader.refreshNotice}</Text>
      )}
      {capture && !loading && reader?.staleSavedAt !== undefined && (
        <Text accessibilityLiveRegion="polite" style={notice}>
          Preview saved {new Date(reader.staleSavedAt).toLocaleString()}. The page has changed since then.
        </Text>
      )}
      <View
        style={{ flex: 1, backgroundColor: c?.surface1 }}
        onLayout={(e) => measure(e.nativeEvent.layout.width)}
      >
        {Still && slide && <Still capture={slide} height="100%" />}
        {slide && onMessage && width > 0 && !failed && (
          <View
            style={{
              width: slide.width,
              height: slide.height,
              flexShrink: 0,
              transformOrigin: "top left",
              transform: [{ scale: width / slide.width }],
            }}
          >
            {frame}
          </View>
        )}
        {/* A page without its own background is white, as in a browser. */}
        {fitted && page && <View style={{ flex: 1, backgroundColor: "#fff" }}>{frame}</View>}
        {fitted && !page && (
          <ScrollView ref={scroll} style={{ flex: 1 }}>
            <View pointerEvents="none" style={{ backgroundColor: "#fff" }}>{frame}</View>
          </ScrollView>
        )}
        {c && (!html || failed || loading || status === "loading") && (
          <View
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: 0,
              bottom: 0,
              padding: 24,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: c.surface1,
              gap: 12,
            }}
          >
            <Text style={{ color: c.foregroundMuted, textAlign: "center" }}>
              {loading || (capture && !failed)
                ? "Loading board…"
                : (message ?? "This board couldn’t be displayed.")}
            </Text>
            {!loading && (failed || (!capture && retry)) && (
              <Pressable
                accessibilityRole="button"
                style={{ padding: 12 }}
                onPress={() => (failed ? reset((n) => n + 1) : retry?.())}
              >
                <Text style={{ color: c.accent, fontWeight: "600" }}>Retry</Text>
              </Pressable>
            )}
          </View>
        )}
      </View>
    </View>
  );
}
