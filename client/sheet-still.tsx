import type { PluginTheme } from "@getpaseo/plugin";
import { useState } from "react";
import { Text, View } from "react-native";
import { previewColumns } from "./sheet-preview";

// A spreadsheet's first rows and totals as displayed, legible without opening it.
export function Still({ rows, theme }: { rows: string[][]; theme: PluginTheme }) {
  const { colors } = theme;
  const [width, setWidth] = useState(0);
  const visible = previewColumns(rows, width);
  // Size columns by their longest value so totals stay readable; long labels truncate.
  const flex = (visible[0] ?? []).map((_, c) =>
    visible.reduce((most, cells) => Math.min(14, Math.max(most, cells[c]?.length ?? 0)), 7),
  );
  return (
    <View
      testID="spreadsheet-still"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{
        width: "100%",
        height: "100%",
        overflow: "hidden",
        backgroundColor: colors.surface0,
      }}
    >
      {visible.map((cells, r) => (
        <View
          key={r}
          style={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            borderTopWidth: r ? 1 : 0,
            borderColor: colors.border,
            backgroundColor: r ? undefined : colors.surface2,
          }}
        >
          {cells.map((value, c) => (
            <Text
              key={c}
              numberOfLines={1}
              style={{
                flex: flex[c],
                paddingHorizontal: width < 235 ? 4 : 6,
                fontSize: width < 235 ? 10 : 12,
                color: colors.foreground,
                fontWeight: r === 0 || /^total/i.test(cells[c - 1] ?? "") ? "600" : "400",
                textAlign: /^[-+(]?[$€£]?\s?\d[\d,.\s]*(\s?[^\d\s]{1,3})?\)?$/.test(value)
                  ? "right"
                  : "left",
              }}
            >
              {value}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}
