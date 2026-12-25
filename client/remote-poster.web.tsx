import { useQuery } from "@tanstack/react-query";
import { readImage } from "../shared/images";
import { poster as posterSchema } from "../shared/poster";
import type { Shown } from "../shared/one-library";
import { copies } from "./copies";
import { StillImage } from "./poster.web";

// Another computer's saved still, read through its own copy and checked here.
export function RemotePoster({ item, height, children }: { item: Shown; height: number; children?: React.ReactNode }) {
  const { computer, id, key, poster, edited } = item;
  const { data } = useQuery({
    queryKey: ["paseo-artifacts", "computer", computer.id, "poster", id, key, poster, edited],
    queryFn: async () =>
      posterSchema.nullable().parse(await computer.poster!({ workspaceId: id, key, board: poster! })),
    enabled: !!computer.poster && !!poster,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const image = copies().get(computer.id)?.image;
  const images = {
    computer: computer.id,
    read: image && (async (input: Parameters<typeof image>[0]) => readImage.output.parse(await image(input))),
  };
  return data ? <StillImage height={height} capture={data} images={images}>{children}</StillImage> : children;
}
