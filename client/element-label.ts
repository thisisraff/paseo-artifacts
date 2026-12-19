import type { ElementInfo } from "../shared/runtime-protocol";

type Description = Pick<ElementInfo, "tag" | "text">;

// Slide parts and a design's selected element share a short caption. IDs still identify the edit target.
export function elementLabel(info?: Description, descriptor?: Description) {
  const text = (info?.text || descriptor?.text || "").trim().replace(/\s+/g, " ");
  if (text) return text.length > 42 ? text.slice(0, 41) + "…" : text;
  const tag = info?.tag || descriptor?.tag || "";
  if (/^h[1-6]$/.test(tag)) return "Heading";
  if (tag === "svg" || tag === "canvas") return "Graphic";
  if (tag === "img") return "Image";
  if (tag === "a") return "Link";
  if (tag === "button") return "Button";
  if (tag === "p" || tag === "span") return "Text";
  return "Element";
}
