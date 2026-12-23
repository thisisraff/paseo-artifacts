import type { PluginTheme } from "@getpaseo/plugin";
import { HtmlFrame, Icon, Select, type HtmlFrameHandle } from "@getpaseo/plugin/client/ui";
import { useState, useLayoutEffect, useRef, useMemo, type ComponentType } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { Controls } from "../shared/design";
import type { Snapshot } from "../shared/poster";
import { fitBoard } from "./fit-board";
import { leftMessage } from "./frame";

const closed = { resourceDomains: [], connectDomains: [] };
export type BoardViewProps = {
  boards: readonly string[];
  index: number;
  onStep: (next: number) => void;
  capture: Snapshot | null;
  controls?: Controls;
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

// Web supplies the inert image component or a sandbox session, never both.
// Native readers only accept a validated capture from the read-only RPC.
type Slide = { slide: Snapshot } & (
  | { still: ComponentType<{ capture: Snapshot; height: string }> }
  | {
      onMessage: (message: unknown, reply: (value: unknown) => void) => void;
      onReady: () => void;
      onRunning: (running: boolean) => void;
    }
);

export function BoardView(props: BoardViewProps | Slide) {
  const reader = "boards" in props ? props : undefined;
  const { capture, controls, loading, message, retry } = reader ?? {};
  const slide = "slide" in props ? props.slide : undefined;
  const Still = "still" in props ? props.still : undefined;
  const onMessage = "onMessage" in props ? props.onMessage : undefined;
  const onReady = "onReady" in props ? props.onReady : undefined;
  const onRunning = "onRunning" in props ? props.onRunning : undefined;
  const c = reader?.theme.colors;
  const scroll = useRef<ScrollView>(null);
  const [width, measure] = useState(0);
  const [attempt, reset] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const fitted = useMemo(
    () => capture && fitBoard(capture, width, controls),
    [capture, width, controls],
  );
  const html = onMessage ? slide?.html : fitted?.html;
  const mounted = useRef(false);
  const live = useRef<HtmlFrameHandle>(null);
  useLayoutEffect(() => {
    if (!html) return;
    mounted.current = true;
    scroll.current?.scrollTo({ y: 0, animated: false });
    setStatus("loading");
    const timer = setTimeout(
      () => setStatus((s) => (s === "loading" ? "failed" : s)),
      onMessage ? 6000 : 12000,
    );
    return () => {
      mounted.current = false;
      clearTimeout(timer);
    };
  }, [html, attempt, onMessage]);
  useLayoutEffect(() => {
    onRunning?.(status === "ready");
    return () => onRunning?.(false);
  }, [status, onRunning]);
  const failed = status === "failed" && !!html;
  const frame = html && (
    <HtmlFrame
      key={attempt}
      ref={live}
      testID={onMessage && "present-interactive"}
      html={html}
      csp={closed}
      height={fitted?.height}
      fill={!!onMessage}
      scrollEnabled={!!onMessage}
      onMessage={
        onMessage &&
        ((message) => {
          if (!mounted.current) return;
          if (message === leftMessage) return setStatus("failed");
          onMessage(message, (value) => live.current?.postMessage(value));
        })
      }
      onLoad={() => {
        onReady?.();
        setStatus("ready");
      }}
      onError={({ type }) => {
        if (!onMessage || type !== "message") setStatus("failed");
      }}
    />
  );
  return (
    <View style={{ flex: 1, backgroundColor: c?.surface0 }}>
      {reader && reader.boards.length > 0 && <BoardPicker {...reader} />}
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
        {slide && failed && (
          <Text accessibilityRole="alert">Slide stopped. Go back and return to retry.</Text>
        )}
        {fitted && (
          <ScrollView ref={scroll} style={{ flex: 1 }}>
            <View pointerEvents="none">{frame}</View>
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
