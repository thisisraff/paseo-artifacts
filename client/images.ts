import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { imageRefs, loadImage, readImage, withImages } from "../shared/images";

// A page's imported pictures. A name always means the same bytes, so each is fetched once.
export function imageQuery(html: string, read: Parameters<typeof loadImage>[0]) {
  const refs = imageRefs(html);
  return {
    queryKey: ["paseo-artifacts", "images", ...refs],
    queryFn: async () => Object.fromEntries(await Promise.all(refs.map(async (ref) => [ref, await loadImage(read, ref)]))) as Record<string, string | null>,
    enabled: refs.length > 0,
    staleTime: Infinity,
    retry: 1,
  };
}

// The page with its pictures, or undefined while they load. One that can't load stays a broken image.
export function useImages(html: string): string | undefined {
  const read = useRpc(readImage);
  const query = useQuery(imageQuery(html, read));
  const waiting = query.isLoading;
  return useMemo(() => (waiting ? undefined : withImages(html, query.data ?? {})), [html, waiting, query.data]);
}
