import type { PluginTheme } from "@getpaseo/plugin";
import type { RefObject } from "react";
import { Platform, type View } from "react-native";

export type MenuItem = {
  key: string;
  label: string;
  // Set on items where one is the current choice.
  selected?: boolean;
  disabled?: boolean;
  icon?: string;
  detail?: string;
  tag?: string;
  // Opens another list in the same menu.
  more?: boolean;
  press: () => void;
};
export type MenuProps = {
  anchor: RefObject<View | null>;
  title: string;
  align?: "start" | "end";
  compact: boolean;
  theme: PluginTheme;
  sections: { title?: string; empty?: string; items: MenuItem[] }[];
  note?: string;
  close: () => void;
};

// The menu needs the browser. Only web shows the page that opens it.
export const Menu: (props: MenuProps) => React.ReactNode =
  Platform.OS === "web" ? require("./menu.web").Menu : () => null;
