import type { PluginTheme } from "@getpaseo/plugin";
import type { ComponentType } from "react";
import { Platform } from "react-native";
import type { MenuItem } from "./menu";

export type BarMenuProps = {
  label: string;
  // Without it the button is a ⋯.
  text?: string;
  // `stay` keeps the menu open, for something pressed several times in a row.
  items: (MenuItem & { stay?: boolean })[];
  theme: PluginTheme;
  align?: "start" | "end";
};

// Its actions need the browser too, so a native client shows no button.
export const BarMenu: ComponentType<BarMenuProps> | null =
  Platform.OS === "web" ? require("./bar-menu.web").BarMenu : null;
