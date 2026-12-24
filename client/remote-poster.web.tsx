import { useQuery } from "@tanstack/react-query";
import { poster as posterSchema } from "../shared/poster";
import type { Shown } from "../shared/one-library";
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
  return data ? <StillImage height={height} capture={data}>{children}</StillImage> : children;
}
