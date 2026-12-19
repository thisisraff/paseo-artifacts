import { z } from "zod";

export const slideLimit = 100;
export const boardIndex = z.number().int().min(0).max(slideLimit - 1);
export const notesLimit = 2000;
export const slideSize = { width: 1920, height: 1080 };
export const slideChange = z.union([
  z.strictObject({ op: z.literal("notes"), text: z.string().max(notesLimit) }),
  z.strictObject({ op: z.literal("moveSlide"), to: z.number().int().min(1).max(slideLimit) }),
]);
export function sizeError(size: typeof slideSize, first?: typeof slideSize) {
  if (size.width * 9 !== size.height * 16) return "Use a 16:9 slide, for example 1920×1080.";
  if (first && (size.width !== first.width || size.height !== first.height))
    return "Use the deck size of " + first.width + "×" + first.height + " for every slide.";
}
