import type { PluginTheme } from "@getpaseo/plugin";
import { Pressable, ScrollView, Text, View } from "react-native";
import { formatKeys, formatTable, formats, type Format } from "../shared/library";

type Illustration = (typeof formatTable)[Format]["examples"][number]["art"];

function Illustration({ art }: { art: Illustration }) {
  const coast = art === "coast";
  const garden = art === "garden";
  const list = art === "list";
  const chart = art === "chart";
  const backgroundColor = coast ? "#ffce92" : chart ? "#d5cfea" : garden ? "#c7dfbe" : list ? "#cbdfee" : "#edb5a0";
  return (
    <View style={{ height: 58, borderRadius: 8, overflow: "hidden", backgroundColor }}>
      {/* The pictures are drawn 84 tall, then shrunk to fit a row. */}
      <View
        style={{
          position: "absolute",
          top: -13,
          left: "-22.5%",
          width: "145%",
          height: 84,
          transform: [{ scale: 0.69 }],
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {coast ? (
          <>
            <View
              style={{
                backgroundColor: "#f77145",
                width: 44,
                height: 44,
                borderRadius: 22,
                marginLeft: 44,
              }}
            />
            <View
              style={{
                position: "absolute",
                bottom: 0,
                width: "100%",
                height: 32,
                backgroundColor: "#226f7d",
              }}
            />
            <View
              style={{
                position: "absolute",
                bottom: 17,
                marginRight: 38,
                width: 32,
                height: 4,
                backgroundColor: "#192e4a",
              }}
            />
            <View
              style={{
                position: "absolute",
                bottom: 23,
                marginRight: 40,
                borderRightWidth: 22,
                borderTopWidth: 30,
                borderTopColor: "transparent",
                borderRightColor: "#fff5de",
              }}
            />
          </>
        ) : garden ? (
          <>
            {[-55, -25, 15, 50].map((angle, i) => (
              <View
                key={i}
                style={{
                  position: "absolute",
                  height: 45,
                  width: 21,
                  top: 9 + Math.abs(angle) / 4,
                  borderRadius: 22,
                  backgroundColor: i % 2 ? "#397755" : "#1c503b",
                  transform: [{ translateX: angle / 2 }, { rotate: angle + "deg" }],
                }}
              />
            ))}
            <View
              style={{
                backgroundColor: "#cb6841",
                width: 39,
                height: 24,
                borderBottomLeftRadius: 14,
                borderBottomRightRadius: 14,
                marginTop: 46,
              }}
            />
          </>
        ) : chart ? (
          <View
            style={{
              backgroundColor: "#fffbef",
              height: 58,
              width: 84,
              top: 4,
              padding: 9,
              gap: 5,
              flexDirection: "row",
              alignItems: "flex-end",
            }}
          >
            {[14, 24, 18, 32, 40].map((height, i) => (
              <View key={i} style={{ flex: 1, height, backgroundColor: i === 4 ? "#e07a5f" : "#5b4b8a" }} />
            ))}
          </View>
        ) : (
          <View
            style={{
              backgroundColor: "#fffbef",
              height: 69,
              width: 65,
              top: 4,
              padding: 9,
              gap: 5,
              transform: [{ rotate: list ? "-7deg" : "6deg" }],
            }}
          >
            <View style={{ height: 5, width: 31, backgroundColor: list ? "#1a5271" : "#b24324" }} />
            {!list && <View style={{ height: 16, backgroundColor: "#e99865" }} />}
            {(list ? [1, 2, 3, 4] : [1, 2]).map((i) => (
              <View key={i} style={{ gap: 4, flexDirection: "row", alignItems: "center" }}>
                {list && (
                  <View style={{ width: 5, height: 5, borderWidth: 1, borderColor: "#4d798e" }} />
                )}
                <View style={{ height: 2, width: i % 2 ? 35 : 26, backgroundColor: "#8094a0" }} />
              </View>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

// Before a type is chosen: one example of each type, each with its own picture.
const mixed: Illustration[] = ["coast", "list", "garden", "letter", "chart"];

export function Examples({
  theme,
  choice,
  compact,
  disabled,
  choose,
}: {
  theme: PluginTheme;
  choice?: Format;
  compact: boolean;
  disabled: boolean;
  choose: (format: Format, prompt: string) => void;
}) {
  const c = theme.colors;
  const { base = 14, sm = 13 } = theme.fontSize ?? {};
  const shown = choice
    ? formatTable[choice].examples.map((example) => ({ ...example, type: choice }))
    : formatKeys.map((type, i) => ({ ...formatTable[type].examples[0], art: mixed[i], type }));
  const row = shown.map(({ type, prompt, title, art }) => (
    <Pressable
      key={title}
      accessibilityRole="button"
      accessibilityLabel={"Try " + title}
      disabled={disabled}
      onPress={() => choose(type, prompt)}
      style={compact ? { width: 124 } : { flex: 1, minWidth: 0 }}
    >
      <Illustration art={art} />
      <Text
        numberOfLines={2}
        style={{ color: c.foreground, fontWeight: "600", fontSize: sm, marginTop: 5 }}
      >
        {title}
      </Text>
      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: base - 2 }}>
        {formats[type]}
      </Text>
    </Pressable>
  ));
  return compact ? (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      // Reach the edge of the screen, so the cut-off picture shows there is more.
      style={{ flexGrow: 0, marginRight: -16 }}
      contentContainerStyle={{ gap: 10, paddingRight: 16 }}
    >
      {row}
    </ScrollView>
  ) : (
    <View style={{ flexDirection: "row", gap: 10 }}>{row}</View>
  );
}
