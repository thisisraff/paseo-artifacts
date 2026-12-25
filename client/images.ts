import { useQuery, type Query, type QueryClient } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { imageRefs, loadImage, readImage, withImages } from "../shared/images";

type Reader = Parameters<typeof loadImage>[0];
type Pictures = Record<string, string | null>;
// Another computer's pictures. An older copy of Artifacts there has no reader.
export type ImageSource = { computer: string; read?: Reader };

const incomplete = ({ state }: Query<Pictures>) => !!state.data && Object.values(state.data).includes(null);

// A page's imported pictures. A name always means the same bytes, so each is fetched once. A missing
// one can be imported while the page is open, without a change to the page, so it's looked for again.
// One computer may lack a picture that another has, so another's are kept apart.
export function imageQuery(html: string, read: Reader, computer?: string) {
  const refs = imageRefs(html);
  const queryKey = ["paseo-artifacts", "images", ...(computer ? [computer] : []), ...refs];
  return {
    queryKey,
    queryFn: async (context?: { client: QueryClient }): Promise<Pictures> => {
      const found = context?.client.getQueryData<Pictures>(queryKey);
      return Object.fromEntries(await Promise.all(refs.map(async (ref) => [ref, found?.[ref] ?? (await loadImage(read, ref))])));
    },
    enabled: refs.length > 0,
    staleTime: (query: Query<Pictures>) => (incomplete(query) ? 0 : Infinity),
    refetchInterval: (query: Query<Pictures>) => (incomplete(query) ? 5000 : false as const),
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
