export function designStatus(
  data: { kind?: "deck"; status: string; revising: boolean } | undefined,
  count: number,
) {
  if (data?.status === "interrupted")
    return "Generation was interrupted. Check the chat and ask it to continue.";
  const deck = data?.kind === "deck";
  const page = deck ? "slide" : "artboard";
  const work = deck ? "slides" : "design";
  if (data?.status === "ready") return count + " " + page + (count === 1 ? "" : "s");
  if (data?.revising) return "Updating " + work + "…";
  return count ? count + " saved · Creating " + work + "…" : "Creating first " + page + "…";
}
