import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { chunkSize } from "./slide-export";

// A page names an imported picture by its content. Whoever shows the page puts the picture in.
const name = "[0-9a-f]{64}\\.(?:png|jpeg|webp|gif)";
export const imageRef = z.string().regex(new RegExp(`^artifact-image:${name}$`));
const anywhere = () => new RegExp("artifact-image:" + name, "g");
export const imageRefs = (html: string) => [...new Set(html.match(anywhere()))].sort();
// The data URL keeps the name, so a saved still can go back to it (see `interactiveDocument`).
export const imageUrl = (ref: string, data: string) => {
  const file = ref.slice("artifact-image:".length);
  return `data:image/${file.split(".")[1]};artifact=${file};base64,${data}`;
};
export const withImages = (html: string, images: Record<string, string | null>) =>
  html.replace(anywhere(), (ref) => (images[ref] ? imageUrl(ref, images[ref]) : ref));

// In parts, since one message can't carry every picture.
export const readImage = defineRpc({
  name: "artifacts.image",
  input: z.strictObject({ image: imageRef, offset: z.number().int().nonnegative() }),
  output: z.object({ data: z.string().max(chunkSize), next: z.number().int().optional() }).nullable(),
});
export async function loadImage(
  read: (input: { image: string; offset: number }) => Promise<{ data: string; next?: number } | null>,
  image: string,
) {
  let data = "";
  for (let offset: number | undefined = 0; offset !== undefined; ) {
    const part = await read({ image, offset });
    if (!part) return null;
    data += part.data;
    offset = part.next;
  }
  return data;
}
