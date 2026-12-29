import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { CanvasProps } from "./canvas-types";
import type { Spot } from "./placement";

export type Colors = CanvasProps["theme"]["colors"];

export function styles(c: Colors) {
  const control: CSSProperties = {
    boxSizing: "border-box",
    background: c.surface0,
    color: c.foreground,
    font: "inherit",
    height: 27,
    borderRadius: 6,
    border: "1px solid " + c.border,
    padding: "0 9px",
    cursor: "pointer",
    whiteSpace: "nowrap",
  };
  return {
    control,
    primary: { ...control, background: c.accent, borderColor: c.accent, color: c.accentForeground, fontWeight: 600 },
    quiet: { ...control, background: "transparent", border: 0 },
    row: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" } as CSSProperties,
    muted: { color: c.foregroundMuted, fontSize: 12 } as CSSProperties,
    surface: {
      position: "absolute",
      boxSizing: "border-box",
      background: c.surface0,
      color: c.foreground,
      // The theme's border is too faint to set a card apart from a dark canvas.
      border: `1px solid color-mix(in srgb, ${c.foreground} 14%, ${c.surface0})`,
      borderRadius: 9,
      boxShadow: "0 6px 24px #0000001f, 0 1px 3px #00000014",
      zIndex: 5,
    } as CSSProperties,
  };
}

// A short note over a running page. Add top or bottom.
export const hint = (c: Colors): CSSProperties => ({
  position: "absolute", left: "50%", transform: "translateX(-50%)", zIndex: 4, pointerEvents: "none",
  padding: "5px 11px", borderRadius: 14, fontSize: 12, whiteSpace: "nowrap", color: c.surface0, background: c.foreground,
});

// Pointers outside these close what is open. Openers (data-art-opener) toggle it themselves.
export const popup = { "data-art-popup": "" };
export const isPopup = (el: Element) => !!el.closest("[data-art-popup],[data-art-opener]");

export const srOnly: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
};

export function IconButton({
  name,
  label,
  color,
  size = 15,
  style,
  ...rest
}: { name: string; label: string; color: string; size?: number } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      aria-label={label}
      title={label}
      {...rest}
      style={{
        display: "grid",
        placeItems: "center",
        flex: "none",
        width: 26,
        height: 26,
        padding: 0,
        border: 0,
        borderRadius: 6,
        background: "transparent",
        cursor: rest.disabled ? "default" : "pointer",
        opacity: rest.disabled ? 0.45 : 1,
        ...style,
      }}
    >
      <Icon name={name} size={size} color={color} />
    </button>
  );
}

// Measures its content before placing it, and follows the canvas as it moves.
export function Anchored({
  at,
  colors,
  label,
  role,
  focus,
  style,
  limit = Infinity,
  children,
}: {
  at: (size: { width: number; height: number }) => Spot;
  colors: Colors;
  label?: string;
  role?: string;
  focus?: boolean;
  style?: CSSProperties;
  limit?: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number }>();
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- Any render can change the text. Equal sizes stop it.
  useLayoutEffect(() => {
    const el = ref.current!;
    const width = el.offsetWidth;
    // All of the content, even while the card is kept shorter.
    const height = Math.min(limit, el.scrollHeight + el.offsetHeight - el.clientHeight);
    if (size?.width !== width || size.height !== height) setSize({ width, height });
  });
  useEffect(() => {
    const el = ref.current!;
    if (focus && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, [focus]);
  const spot = size && at(size);
  return (
    <>
      {spot?.line && (
        <div
          aria-hidden
          style={{
            position: "absolute",
            ...spot.line,
            background: colors.accent,
            borderRadius: 1,
            pointerEvents: "none",
            // Over the boards, behind the markers.
            zIndex: 2,
          }}
        />
      )}
      <div
        {...popup}
        ref={ref}
        role={role}
        aria-label={label}
        tabIndex={focus ? -1 : undefined}
        style={{
          ...styles(colors).surface,
          left: spot?.left ?? 0,
          top: spot?.top ?? 0,
          opacity: spot ? 1 : 0,
          width: "max-content",
          outline: "none",
          overflowY: "auto",
          ...style,
          maxHeight: spot?.height ?? limit,
        }}
      >
        {children}
      </div>
    </>
  );
}
