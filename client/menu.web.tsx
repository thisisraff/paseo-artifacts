import { Icon } from "@getpaseo/plugin/client/ui";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { Text } from "react-native";
import type { MenuProps } from "./menu";

const EDGE = 8;
const GAP = 4;
const TALLEST = 320;
const WIDTH = 290;

// A browser popover paints above everything, so neither the dialog nor a scroller cuts it off.
// Its transparent backdrop takes the outside click, so that click closes only the menu. Paseo
// hands Escape to an open popover, or asks the dialog to close, which closes the menu first.
export function Menu({ anchor, title, align, compact, theme, sections, note, close }: MenuProps) {
  const layer = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  // The highlighted row. The list keeps the focus, so nothing that moves the focus moves this.
  const active = useRef<string>(undefined);
  // Where the pointer was last seen, and whether it or the keyboard chose the row.
  const pointer = useRef<{ x: number; y: number; leads: boolean }>(undefined);
  const shown = useRef<string>(undefined);
  const [spot, setSpot] = useState<CSSProperties>();
  const { colors: c, fontSize } = theme;
  const base = fontSize?.base ?? 14;
  const small = fontSize?.sm ?? 13;
  const entries = () => Array.from(list.current!.querySelectorAll<HTMLElement>("[data-menu-entry]"));
  // See-through, so it shows on any menu color: other plugins repaint menus and their rows.
  const highlight = `color-mix(in srgb, ${c.foreground} 12%, transparent)`;

  function light(row?: HTMLElement) {
    active.current = row?.id;
    for (const el of entries())
      el.style.setProperty("background-color", el === row ? highlight : "transparent", "important");
    if (row) list.current!.setAttribute("aria-activedescendant", row.id);
    else list.current!.removeAttribute("aria-activedescendant");
  }
  const chosen = (items: HTMLElement[]) => items.find((el) => el.ariaChecked === "true") ?? items[0];
  function underPointer() {
    const at = pointer.current;
    if (!at?.leads) return;
    const row = document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>("[data-menu-entry]");
    return row && list.current!.contains(row) ? row : undefined;
  }
  function follow() {
    const row = underPointer();
    if (row && row.id !== active.current) light(row);
  }
  function mousemove({ clientX: x, clientY: y, movementX, movementY }: MouseEvent) {
    // The browser also reports a still pointer when the list changes or scrolls under it.
    const last = pointer.current;
    if (last ? last.x === x && last.y === y : !movementX && !movementY) return;
    pointer.current = { x, y, leads: true };
    follow();
  }

  useLayoutEffect(() => {
    const el = layer.current!;
    const opener = anchor.current as unknown as HTMLElement | null;
    el.setAttribute("popover", "manual");
    el.showPopover?.();
    return () => {
      // Wait until React has removed the menu. Focus that moved elsewhere stays there.
      queueMicrotask(() => {
        if (document.activeElement === document.body) opener?.focus();
      });
    };
  }, [anchor]);

  // The rows can change while the menu is open, and a new title is another list.
  useLayoutEffect(() => {
    const items = entries();
    if (shown.current === title)
      return light(underPointer() ?? items.find((el) => el.id === active.current) ?? chosen(items));
    shown.current = title;
    if (pointer.current) pointer.current.leads = false;
    light(chosen(items));
    chosen(items)?.scrollIntoView({ block: "nearest" });
    list.current!.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    if (compact) return;
    function place() {
      const opener = anchor.current as unknown as HTMLElement | null;
      if (!opener) return;
      const { left, right, top, bottom } = opener.getBoundingClientRect();
      const below = window.innerHeight - bottom - GAP - EDGE;
      const above = top - GAP - EDGE;
      const down = below >= Math.min(TALLEST, list.current!.scrollHeight) || below >= above;
      const start = align === "end" ? right - WIDTH : left;
      setSpot({
        left: Math.max(EDGE, Math.min(start, window.innerWidth - WIDTH - EDGE)),
        ...(down ? { top: bottom + GAP } : { bottom: window.innerHeight - top + GAP }),
        maxHeight: Math.min(TALLEST, down ? below : above),
      });
    }
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor, align, compact, title, sections.length]);

  function keydown(event: KeyboardEvent) {
    const items = entries();
    const at = items.findIndex((el) => el.id === active.current);
    const to = {
      ArrowDown: (at + 1) % items.length,
      ArrowUp: (at <= 0 ? items.length : at) - 1,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (to !== undefined) {
      if (pointer.current) pointer.current.leads = false;
      light(items[to]);
      items[to]?.scrollIntoView({ block: "nearest" });
    }
    else if (event.key === "Enter" || event.key === " ") items[at]?.click();
    else if (event.key === "Escape") close();
    else if (event.key === "Tab") {
      // Leave from the field, as a native select does.
      (anchor.current as unknown as HTMLElement | null)?.focus();
      close();
      return;
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  // Flex, so a long title ends in an ellipsis.
  const heading: CSSProperties = { display: "flex", padding: "4px 9px 3px" };
  return (
    <div
      ref={layer}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      style={{
        position: "fixed",
        inset: 0,
        width: "auto",
        height: "auto",
        maxWidth: "none",
        maxHeight: "none",
        margin: 0,
        border: 0,
        padding: 0,
        overflow: "hidden",
        background: compact ? "rgba(0,0,0,0.45)" : "transparent",
        zIndex: 30,
      }}
    >
      <div
        ref={list}
        role="menu"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={keydown}
        onMouseMove={mousemove}
        onWheel={() => {
          if (pointer.current) pointer.current.leads = true;
        }}
        onScroll={follow}
        style={{
          position: "absolute",
          boxSizing: "border-box",
          outline: "none",
          overflowY: "auto",
          overscrollBehavior: "contain",
          background: c.surface0,
          border: "1px solid " + c.border,
          ...(compact
            ? {
                left: 0,
                right: 0,
                bottom: 0,
                maxHeight: "70%",
                padding: "10px 10px calc(14px + env(safe-area-inset-bottom))",
                borderRadius: "16px 16px 0 0",
              }
            : {
                width: WIDTH,
                padding: 5,
                borderRadius: 10,
                boxShadow: "0 10px 30px #0004",
                // Not visibility: a hidden list can't take the focus.
                opacity: spot ? 1 : 0,
                ...spot,
              }),
        }}
      >
        {compact && (
          <div aria-hidden style={{ padding: "4px 9px 8px" }}>
            <Text style={{ color: c.foreground, fontSize: base, fontWeight: "600" }}>{title}</Text>
          </div>
        )}
        {sections.map((section, i) => (
          <div key={i} role="group" aria-label={section.title}>
            {i > 0 && (
              <div role="separator" style={{ borderTop: "1px solid " + c.border, margin: "5px -5px" }} />
            )}
            {section.title && (
              <div aria-hidden style={heading}>
                <Text
                  numberOfLines={1}
                  style={{ color: c.foregroundMuted, fontSize: small - 2, fontWeight: "600" }}
                >
                  {section.title}
                </Text>
              </div>
            )}
            {section.empty && !section.items.length && (
              <div style={{ padding: "6px 9px 8px" }}>
                <Text style={{ color: c.foregroundMuted, fontSize: small }}>{section.empty}</Text>
              </div>
            )}
            {section.items.map((item) => {
              const color = item.disabled ? c.foregroundMuted : c.foreground;
              return (
                <div
                  key={item.key}
                  id={id + encodeURIComponent(item.key)}
                  data-menu-entry=""
                  role={item.selected === undefined ? "menuitem" : "menuitemradio"}
                  aria-checked={item.selected}
                  aria-disabled={item.disabled || undefined}
                  aria-haspopup={item.more ? "menu" : undefined}
                  title={item.label}
                  onClick={() => !item.disabled && item.press()}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    boxSizing: "border-box",
                    minHeight: compact ? 44 : 36,
                    padding: "0 9px",
                    borderRadius: 7,
                    cursor: item.disabled ? "default" : "pointer",
                  }}
                >
                  {item.icon && <Icon name={item.icon} size={16} color={c.foregroundMuted} />}
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      color,
                      fontSize: base,
                      fontWeight: item.selected ? "600" : "400",
                    }}
                  >
                    {item.label}
                  </Text>
                  {item.detail && (
                    <Text
                      numberOfLines={1}
                      style={{ color: c.foregroundMuted, fontSize: small, maxWidth: "60%" }}
                    >
                      {item.detail}
                    </Text>
                  )}
                  {item.tag && (
                    <span style={{ background: c.surface2, borderRadius: 7, padding: "1px 7px" }}>
                      <Text style={{ color: c.foregroundMuted, fontSize: small - 2 }}>{item.tag}</Text>
                    </span>
                  )}
                  {item.more && <Icon name="ChevronRight" size={14} color={c.foregroundMuted} />}
                  {item.selected && <Icon name="Check" size={15} color={c.foregroundMuted} />}
                </div>
              );
            })}
          </div>
        ))}
        {note && (
          <div role="note" style={{ padding: "6px 9px 8px" }}>
            <Text style={{ color: c.foregroundMuted, fontSize: small }}>{note}</Text>
          </div>
        )}
      </div>
    </div>
  );
}
