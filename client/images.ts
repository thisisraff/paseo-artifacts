import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { imageRefs, loadImage, readImage, withImages } from "../shared/images";

type Reader = Parameters<typeof loadImage>[0];
// Another computer's pictures. An older copy of Artifacts there has no reader.
export type ImageSource = { computer: string; read?: Reader };

// A page's imported pictures. A name always means the same bytes, so each is fetched once. One
// computer may lack a picture that another has, so another's are kept apart.
export function imageQuery(html: string, read: Reader, computer?: string) {
  const refs = imageRefs(html);
  return {
    queryKey: ["paseo-artifacts", "images", ...(computer ? [computer] : []), ...refs],
    queryFn: async () => Object.fromEntries(await Promise.all(refs.map(async (ref) => [ref, await loadImage(read, ref)]))) as Record<string, string | null>,
    enabled: refs.length > 0,
    staleTime: Infinity,
    retry: 1,
  };
}

// The page with its pictures, or undefined while they load. One that can't load stays a broken image.
export function useImages(html: string, from?: ImageSource): string | undefined {
  const own = useRpc(readImage);
  const options = imageQuery(html, from?.read ?? own, from?.computer);
  const query = useQuery({ ...options, enabled: options.enabled && (!from || !!from.read) });
  const waiting = query.isLoading;
  return useMemo(() => (waiting ? undefined : withImages(html, query.data ?? {})), [html, waiting, query.data]);
}
