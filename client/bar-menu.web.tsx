import { Icon } from "@getpaseo/plugin/client/ui";
import { useRef, useState, type RefObject } from "react";
import type { View } from "react-native";
import type { BarMenuProps } from "./bar-menu";
import { Menu } from "./menu";

// A toolbar button that opens a menu. Without `text` it is the ⋯ for what is rarely needed.
export function BarMenu({
  label,
  text,
  items,
  theme,
  align = "end",
}: BarMenuProps) {
  const opener = useRef<HTMLButtonElement>(null);
  const [open, show] = useState(false);
  const c = theme.colors;
  return (
    <>
      <button
        ref={opener}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => show(!open)}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 3,
          flex: "none",
          minWidth: 28,
          height: 28,
          padding: "0 6px",
          border: 0,
          borderRadius: 7,
          font: "inherit",
          fontSize: 12,
          fontWeight: 550,
          fontVariantNumeric: "tabular-nums",
          color: c.foreground,
          background: open ? c.surface2 : "transparent",
          cursor: "pointer",
          whiteSpace: "nowrap",
        }}
      >
        {text ?? <Icon name="MoreHorizontal" size={16} color={c.foreground} />}
        {text && <Icon name="ChevronDown" size={13} color={c.foregroundMuted} />}
      </button>
      {open && (
        <Menu
          anchor={opener as unknown as RefObject<View | null>}
          title={label}
          align={align}
          compact={window.innerWidth <= 560}
          theme={theme}
          sections={[
            {
              items: items.map(({ stay, press, ...item }) => ({
                ...item,
                press: () => {
                  if (!stay) show(false);
                  press();
                },
              })),
            },
          ]}
          close={() => show(false)}
        />
      )}
    </>
  );
}
