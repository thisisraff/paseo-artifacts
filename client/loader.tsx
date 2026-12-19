import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useEffect, useState, type ReactNode } from "react";
import { AccessibilityInfo, ActivityIndicator, Text, View } from "react-native";
import { loaderDelay } from "./steady";

type Theme = PluginScreenProps["theme"];

function useStill() {
  const [still, set] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(set);
    const watch = AccessibilityInfo.addEventListener("reduceMotionChanged", set);
    return () => watch.remove();
  }, []);
  return still;
}

// Not for the first moment, so quick work shows no loader at all.
function useLate(on: boolean) {
  const [late, set] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => set(true), loaderDelay);
    return () => {
      clearTimeout(timer);
      set(false);
    };
  }, [on]);
  return on && late;
}

// Paseo's spinner over one line that says what is happening.
function Spinner({ theme, text = "", card }: { theme: Theme; text?: string; card?: boolean }) {
  const { colors: c, fontSize } = theme;
  return (
    <View
      style={{
        alignItems: "center",
        gap: 12,
        maxWidth: "88%",
        // Over other content it needs its own ground.
        ...(card && {
          paddingVertical: 18,
          paddingHorizontal: 24,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: c.border,
          backgroundColor: c.surface0,
          boxShadow: "0 10px 30px #0002",
        }),
      }}
    >
      <ActivityIndicator
        // The line already says it.
        aria-hidden={!!text}
        accessibilityLabel="Loading"
        size="small"
        color={c.foregroundMuted}
        animating={!useStill()}
        hidesWhenStopped={false}
      />
      <Text
        numberOfLines={1}
        style={{ color: c.foreground, fontSize: fontSize?.base ?? 14, maxWidth: "100%" }}
      >
        {text || "\u00a0"}
      </Text>
    </View>
  );
}

const cover = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;
const middle = { alignItems: "center", justifyContent: "center", padding: 16 } as const;

// An empty tab's waiting state. Without text it is only a load, which is usually too quick to show.
// Empty text shows the spinner at once and keeps the line's place until there is something to say.
export function Loader({ theme, text }: { theme: Theme; text?: string }) {
  const late = useLate(text === undefined);
  return (
    <View accessibilityLiveRegion="polite" style={{ flex: 1, alignSelf: "stretch", ...middle }}>
      {(text !== undefined || late) && <Spinner theme={theme} text={text} />}
    </View>
  );
}

// Over an empty sheet, which stays usable underneath. Empty text shows only the spinner.
export function Floating({ theme, text }: { theme: Theme; text?: string }) {
  return (
    <View accessibilityLiveRegion="polite" pointerEvents="none" style={{ ...cover, ...middle }}>
      {text !== undefined && <Spinner card theme={theme} text={text} />}
    </View>
  );
}

// Keeps what it covers in place, faded and out of reach, while text says what is happening.
export function Working({
  theme,
  text,
  gap,
  children,
}: {
  theme: Theme;
  text?: string;
  gap: number;
  children: ReactNode;
}) {
  const on = useLate(!!text);
  return (
    <>
      <View aria-busy={!!text} style={{ flexGrow: 1, gap, opacity: on ? 0.35 : 1 }}>
        {children}
      </View>
      <View
        accessibilityLiveRegion="polite"
        pointerEvents={on ? "auto" : "none"}
        style={{ ...cover, ...middle }}
      >
        {on && <Spinner card theme={theme} text={text} />}
      </View>
    </>
  );
}
