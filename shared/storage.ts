export const newerMessage = "Made with a newer Artifacts. Update the plugin to continue.";
export const personalMessage = "Check personal.json. Stars and recent opens are unavailable.";

export function storageMessage(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return [newerMessage, personalMessage].find((text) => message.includes(text));
}
