import type { Controls } from "./design";
function colour(value: string) {
  const short = value.match(/^#([a-f\d]{3})$/i);
  if (short) return "#" + [...short[1]].map((x) => x + x).join("");
  if (/^#[a-f\d]{6}$/i.test(value)) return value;
  const rgb = value.match(/^rgba?\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)(?:\s*[,/]\s*1)?\s*\)$/i);
  if (rgb)
    return (
      "#" +
      rgb
        .slice(1)
        .map((n) => Math.min(255, +n).toString(16).padStart(2, "0"))
        .join("")
    );
}
function pixels(value: string) {
  const m = value.match(/^(\d*\.?\d+)(px|rem|em)$/i);
  if (m) return Math.min(96, Math.round(+m[1] * (m[2].toLowerCase() === "px" ? 1 : 16)));
}
// Only literal CSS values and safe property names cross into the frame bridge.
export function variables(html: string) {
  const rules = Array.from(html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi), (m) => m[1])
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  const vars = [...rules.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;}!]+)/g)];
  function choose<T>(parse: (v: string) => T | undefined, rank: RegExp[]) {
    return vars
      .map(([, name, raw]) => ({
        name,
        value: parse(raw.trim()),
        score: rank.findIndex((re) => re.test(name)),
      }))
      .filter((v) => v.value !== undefined)
      .sort((a, b) => a.score - b.score)[0];
  }
  return {
    accent: choose(colour, [/^--accent$/i, /accent|primary|brand|highlight/i, /./]),
    spacing: choose(pixels, [
      /^--spacing$/i,
      /card.*(gap|spacing|space|pad)/i,
      /gap|spacing|space|pad/i,
      /./,
    ]),
  };
}
export function inferControls(files: Record<string, string | null>): Controls | null {
  const boards = Object.keys(files)
    .sort()
    .flatMap((key) => {
      const html = files[key];
      return html && key.endsWith(".html") ? [variables(html)] : [];
    });
  const best = (key: "accent" | "spacing") =>
    boards
      .map((b) => b[key])
      .filter((v) => v !== undefined)
      .sort((a, b) => a.score - b.score)[0];
  const accent = best("accent")?.value,
    spacing = best("spacing")?.value;
  if (accent === undefined && spacing === undefined) return null;
  return {
    accent: typeof accent === "string" ? accent : "#2563eb",
    spacing: typeof spacing === "number" ? spacing : 16,
  };
}
