import type { PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import type { ComponentType, ReactNode } from "react";
import { Platform, Text, View } from "react-native";
import type { SheetView } from "./workspace";

export type SheetPatch = Partial<SheetView> | ((current: SheetView) => Partial<SheetView>);
export type SheetProps = Pick<
  PluginWorkspacePanelProps,
  "workspaceId" | "theme" | "host" | "navigation" | "layout"
> & {
  name: string;
  picker: ReactNode;
  view: SheetView;
  agentId?: string;
  remember: (patch: SheetPatch) => void;
  listError: boolean;
};

// The grid is DOM-only. Keep it out of the native module graph at runtime.
const Web: ComponentType<SheetProps> | null =
  Platform.OS === "web" ? require("./spreadsheet.web").SpreadsheetGrid : null;

export function SpreadsheetEditor(props: SheetProps) {
  if (Web) return <Web {...props} />;
  const { colors } = props.theme;
  return (
    <View style={{ flex: 1, padding: 12, gap: 14, backgroundColor: colors.surface0 }}>
      {props.picker}
      <Text style={{ color: colors.foreground }}>Open this spreadsheet on desktop or web.</Text>
    </View>
  );
}
