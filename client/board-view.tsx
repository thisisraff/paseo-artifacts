import type { PluginTheme } from "@getpaseo/plugin";
import {
  HtmlFrame,
  Icon,
  Select,
  ScrollView as PanView,
  type HtmlFrameHandle,
} from "@getpaseo/plugin/client/ui";
import { useState, useLayoutEffect, useRef, useMemo, type ComponentType } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";
import type { Controls } from "../shared/design";
import type { Snapshot } from "../shared/poster";
import { fitBoard, readPlace, type Place } from "./fit-board";
import type { ReaderComments } from "../shared/board-view";
import { readPick, type Picked, type Tip } from "./reader-picks";
import { pinStatus } from "./pins";
import { useImages } from "./images";
import { boardNotice, readingOffset } from "./phone";
import { leftMessage } from "./frame";

const closed = { resourceDomains: [], connectDomains: [] };
export type BoardViewProps = {
  zoom?: boolean;
  comments?: ReaderComments;
  pick?: (target: Picked | null) => void;
  openPin?: (pin: number) => void;
  deck?: boolean;
  run?: () => void;
  comment?: () => void;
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
  const [{ width, height }, measure] = useState({ width: 0, height: 0 });
  // Ignore layout-only scroll events during rotation. A frame can temporarily
  // have no height while the new document is loading.
  const fixed = useRef({ y: 0, height: 0, end: false });
  function restoreBoard() {
    if (!fitted?.height || !fixed.current.height) return;
    const old = fixed.current;
    const range = Math.max(0, fitted.height - height);
    const y = old.end ? range : Math.min(range, readingOffset(old.y, old.height, fitted.height));
    scroll.current?.scrollTo({ y, animated: false });
  }
  const [hidden, hide] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useLayoutEffect(() => () => clearTimeout(timer.current), []);
  const landscape = width > height && height > 0;
  const slidePreview = reader?.deck && reader.zoom;
  const presenting = slidePreview && landscape && !reader?.comments;
  const [revealed, reveal] = useState(false);
  useLayoutEffect(() => {
    hide(false);
    clearTimeout(timer.current);
  }, [landscape, index]);
  useLayoutEffect(() => {
    if (!presenting) reveal(false);
    if (!presenting || !revealed) return;
    // Each navigation starts a fresh interval, including a step back.
    const dismiss = setTimeout(() => reveal(false), 3000);
    return () => clearTimeout(dismiss);
  }, [presenting, revealed, index]);
  function scrolling(direction: number) {
    if (!reader || reader.deck || (reader.boards.length < 2 && !reader.comment && !reader.run))
      return;
    clearTimeout(timer.current);
    if (reader.zoom && landscape) {
      if (direction) hide(direction > 0);
      return;
    }
    hide(true);
    timer.current = setTimeout(() => hide(false), 900);
  }
  const pane =
    reader?.deck && capture && landscape
      ? Math.min(width, Math.floor((height * capture.width) / capture.height))
      : width;
  const [attempt, reset] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  // The board that last loaded. Its next still replaces it without a loading screen in between.
  const shown = useRef<number>(undefined);
  // Where the board on screen is read. Each page gets a number, so a late
  // message from a page already replaced can't move the next one.
  const place = useRef({ board: -1, width: 0, frame: 0, read: { top: 0, inner: [] } as Place });
  const { html: stillHtml, width: stillWidth, height: stillHeight } = capture ?? {};
  const [markers, mark] = useState<{ frame: number; tips: Tip[] }>();
  const comments = reader?.comments;
  const zoom = reader?.zoom;
  const deviceWidth = page?.deviceWidth;
  const scrollingFrame = !!zoom || !!page;
  const fitted = useMemo(() => {
    if (index === undefined || !stillHtml || !stillWidth || !stillHeight) return null;
    const still = { html: stillHtml, width: stillWidth, height: stillHeight };
    const ios = Platform.OS === "ios";
    if (!zoom && deviceWidth === undefined) return fitBoard(still, pane, controls, undefined, ios);
    // A first open or another board starts at the top. A new still of the
    // board being read resumes where the last page reported.
    const last = place.current;
    if (last.board !== index) Object.assign(last, { board: index, read: { top: 0, inner: [] } });
    last.frame += 1;
    const range = last.width !== pane ? last.read.range : undefined;
    last.width = pane;
    return fitBoard(
      still,
      pane,
      controls,
      {
        deviceWidth: !!deviceWidth,
        fixed: deviceWidth === undefined,
        android: Platform.OS === "android",
        slide: slidePreview,
        touch: zoom,
        comments,
        ...last.read,
        range,
        trackRange: true,
        frame: last.frame,
      },
      ios,
    );
  }, [
    stillHtml,
    stillWidth,
    stillHeight,
    pane,
    controls,
    deviceWidth,
    zoom,
    comments,
    index,
    slidePreview,
  ]);
  const frameId = place.current.frame;
  const horizontal = useRef<ScrollView>(null);
  const contentWidth = useRef(0);
  const offset = useRef(0);
  const [panLeft, pan] = useState(0);
  const [scaled, scale] = useState({ frame: 0, level: 1, left: 0 });
  // A layout change or closing the keyboard can report a scroll to zero.
  // Only a user drag and its momentum should move the page.
  const dragFrame = useRef<number>(undefined);
  const [pinching, pinch] = useState(false);
  // Replacing Preview with Comment must not collapse the native track.
  // Its resulting scroll-to-zero would be sent back as a new pan.
  const anchor = scaled.frame === frameId ? scaled : place.current.read.zoom;
  const level = anchor?.level ?? 1;
  const wide = pane * level;
  // A pinch can move without changing width. When the width does change,
  // reapply the anchor once the native view accepts the new scroll range.
  function alignZoom() {
    offset.current = anchor?.left ?? 0;
    horizontal.current?.scrollTo({ x: offset.current, animated: false });
  }
  useLayoutEffect(alignZoom, [anchor, frameId]);
  const html = useImages((onMessage ? slide?.html : fitted?.html) ?? "") || undefined;
  const mounted = useRef(false);
  const live = useRef<HtmlFrameHandle>(null);
  useLayoutEffect(() => {
    if (!html) return;
    mounted.current = true;
    if (index === undefined || shown.current !== index) {
      fixed.current = { y: 0, height: 0, end: false };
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
      key={slidePreview ? `${attempt}-${pane}` : attempt}
      ref={live}
      testID={onMessage && "present-interactive"}
      html={html}
      csp={closed}
      height={fitted?.height}
      fill={!!onMessage || (scrollingFrame && !slidePreview)}
      // Also for a fixed board, which fits and takes no touches. When scrolling is off, the iOS
      // web view resets its own bounds on each scroll event, which can move the page off the frame.
      scrollEnabled
      onMessage={
        (onMessage || scrollingFrame || undefined) &&
        ((message) => {
          if (!onMessage) {
            if (
              Platform.OS === "android" &&
              zoom &&
              typeof message === "object" &&
              message &&
              "type" in message &&
              message.type === "reader-zoom" &&
              "frame" in message &&
              message.frame === place.current.frame &&
              "level" in message &&
              typeof message.level === "number" &&
              message.level >= 1 &&
              message.level <= 100 &&
              "left" in message &&
              typeof message.left === "number" &&
              Number.isFinite(message.left)
            ) {
              const left = Math.max(0, Math.min(pane * (message.level - 1), message.left));
              dragFrame.current = undefined;
              scale({ frame: frameId, level: message.level, left });
              return;
            }
            if (
              landscape &&
              !comments &&
              typeof message === "object" &&
              message !== null &&
              "type" in message &&
              message.type === "reader-tap" &&
              "frame" in message &&
              message.frame === place.current.frame
            )
              return presenting ? reveal((shown) => !shown) : hide(false);
            if (comments && frameId === place.current.frame) {
              const event = readPick(message, frameId, comments.board);
              if (event?.type === "tips") return mark(event);
              if (event?.type === "pick") return reader?.pick?.(event.target);
            }
            const location = readPlace(message, place.current.frame);
            if (location) {
              const previous = place.current.read;
              place.current.read = location;
              // Resizing the viewport can clamp scrollTop. That isn't another swipe.
              const clamped =
                previous.range !== undefined &&
                previous.range !== location.range &&
                location.range !== undefined &&
                location.top >= location.range - 1;
              // Panning sideways also emits scroll events. Hiding a toolbar
              // during that pan would change the height of a viewport-sized cover.
              const dy = location.top - previous.top;
              if (!clamped && !location.zooming && (dy || location.inner.length)) scrolling(dy);
            }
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
        restoreBoard();
        onReady?.();
        setStatus("ready");
      }}
      onError={({ type }) => {
        // A refused message leaves the page as it was.
        if (type !== "message") setStatus("failed");
      }}
    />
  );
  const pageContent = (
    <>
      {frame}
      {comments &&
        c &&
        markers?.frame === frameId &&
        markers.tips.map(({ pin, x, y }) => {
          const note = comments.pins.find((p) => p.board === comments.board && p.pin === pin);
          if (!note) return null;
          const { tone } = pinStatus(note);
          const frameHeight = fitted?.height ?? height;
          const outline = tone === "agent" ? c.accent : tone === "done" ? c.border : undefined;
          return (
            <Pressable
              key={pin}
              accessibilityRole="button"
              accessibilityLabel={`Pin ${pin}`}
              hitSlop={6}
              onPress={() => reader?.openPin?.(pin)}
              style={{
                position: "absolute",
                top: Math.max(0, Math.min(frameHeight - 30, y * frameHeight)),
                left: Math.max(0, Math.min(pane - 30, x * pane - 30)),
                width: 30,
                height: 30,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 15,
                borderTopRightRadius: 3,
                borderColor: outline,
                borderWidth: outline ? 1.5 : 0,
                backgroundColor: outline ? c.surface0 : c.accent,
              }}
            >
              <Text
                style={{
                  color: tone === "done" ? c.foreground : (outline ?? c.accentForeground),
                  fontWeight: "700",
                }}
              >
                {note.undone ? "↶" : note.noChange ? "–" : note.resolution ? "✓" : pin}
              </Text>
            </Pressable>
          );
        })}
    </>
  );
  const alert = boardNotice(reader?.refreshNotice, reader?.staleSavedAt);
  const notice = { color: c?.foreground, paddingHorizontal: 12, paddingVertical: 6, fontSize: 13 };
  return (
    <View style={{ flex: 1, backgroundColor: c?.surface0 }}>
      {reader &&
        (presenting ? revealed : !hidden) &&
        (reader.boards.length > 1 || reader.run || reader.comment) && (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "flex-end",
              backgroundColor: c?.surface0,
              ...(presenting ? { position: "absolute", top: 0, left: 0, right: 0, zIndex: 2 } : {}),
            }}
          >
            {reader.boards.length > 1 && (
              <View style={{ flex: 1 }}>
                <BoardPicker {...reader} />
              </View>
            )}
            {reader.boards.length === 1 && reader.comment && (
              <Text
                numberOfLines={1}
                style={{ flex: 1, paddingHorizontal: 12, color: c?.foregroundMuted }}
              >
                Preview
              </Text>
            )}
            {reader.comment && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Comment"
                onPress={reader.comment}
                style={{ padding: 12 }}
              >
                <Text style={{ color: c?.accent, fontWeight: "600" }}>Comment</Text>
              </Pressable>
            )}
            {reader.run && (
              <Pressable accessibilityRole="button" onPress={reader.run} style={{ padding: 12 }}>
                <Text style={{ color: c?.accent, fontWeight: "600" }}>Run</Text>
              </Pressable>
            )}
          </View>
        )}
      {capture && !loading && alert && (!presenting || revealed) && (
        <Text numberOfLines={1} accessibilityLiveRegion="polite" style={notice}>
          {alert}
        </Text>
      )}
      <View
        style={{ flex: 1, backgroundColor: c?.surface1 }}
        onLayout={({
          nativeEvent: {
            layout: { width, height },
          },
        }) => measure({ width, height })}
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
        {fitted && scrollingFrame && (
          <View
            style={{
              ...(slidePreview ? { height: fitted.height, overflow: "hidden" } : { flex: 1 }),
              alignSelf: "center",
              width: pane,
              backgroundColor: "#fff",
            }}
          >
            {/* Android pans the enlarged frame horizontally before the sidebar
                can claim the swipe. Vertical scrolling stays inside HtmlFrame. */}
            {zoom && Platform.OS === "android" ? (
              <PanView
                horizontal
                nestedScrollEnabled
                decelerationRate="fast"
                ref={horizontal}
                scrollEnabled={level > 1 && !pinching}
                onTouchStart={(e) => {
                  dragFrame.current = undefined;
                  pinch(e.nativeEvent.touches.length > 1);
                }}
                onTouchEnd={() => pinch(false)}
                onTouchCancel={() => pinch(false)}
                onScrollBeginDrag={() => { dragFrame.current = frameId; }}
                onMomentumScrollEnd={() => { dragFrame.current = undefined; }}
                onScroll={(e) => {
                  const left = e.nativeEvent.contentOffset.x;
                  pan(left);
                  if (dragFrame.current !== frameId || frameId !== place.current.frame) return;
                  offset.current = left;
                  live.current?.postMessage({ type: "reader-pan", frame: frameId, left });
                }}
                scrollEventThrottle={16}
                onContentSizeChange={(width) => {
                  // A toolbar changing height must not undo a subsequent pan.
                  if (width === contentWidth.current) {
                    if (level > 1) horizontal.current?.scrollTo({ x: offset.current, animated: false });
                    return;
                  }
                  contentWidth.current = width;
                  alignZoom();
                }}
                showsHorizontalScrollIndicator={false}
                style={{ flex: 1 }}
              >
                <View style={{ width: wide, flexShrink: 0 }}>
                  {/* Only the scroll track grows. Keep the WebView over the pane
                      and let the browser paint the corresponding part of the page. */}
                  <View
                    style={{
                      width: pane,
                      height: fitted.height ?? height,
                      transform: [{ translateX: level > 1 ? panLeft : 0 }],
                    }}
                  >
                    {pageContent}
                  </View>
                </View>
              </PanView>
            ) : (
              pageContent
            )}
          </View>
        )}
        {fitted && !scrollingFrame && (
          <ScrollView
            ref={scroll}
            style={{ flex: 1 }}
            contentContainerStyle={{
              flexGrow: 1,
              alignItems: "center",
              justifyContent: reader?.deck ? "center" : undefined,
            }}
            scrollEventThrottle={60}
            onScroll={(e) => {
              const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
              const y = Math.max(0, contentOffset.y);
              const range = contentSize.height - layoutMeasurement.height;
              if (
                range <= 0 ||
                Math.abs(contentSize.height - fitted.height!) > 1 ||
                Math.abs(layoutMeasurement.width - width) > 1
              )
                return;
              if (y !== fixed.current.y) scrolling(y - fixed.current.y);
              fixed.current = { y, height: contentSize.height, end: y >= range - 1 };
            }}
            onContentSizeChange={(_, h) => {
              if (Math.abs(h - fitted.height!) <= 1) restoreBoard();
            }}
          >
            <View pointerEvents="none" style={{ width: pane, backgroundColor: "#fff" }}>
              {frame}
            </View>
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
