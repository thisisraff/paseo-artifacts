import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";

export const summaryField = z
  .string()
  .trim()
  .min(1)
  .max(140)
  .optional()
  .describe("Briefly describe what changed, in at most 140 characters.");
const summaries = new AsyncLocalStorage<string | undefined>();
export function withSummary<T>(summary: string | undefined, write: () => T) {
  return summaries.run(summaryField.parse(summary), write);
}
export function changeSummary(kind: string) {
  switch (kind) {
    case "agent":
    case "revision":
      return summaries.getStore();
    case "undo":
      return "Undid revision";
    case "redo":
      return "Restored a change";
    case "restore":
      return "Continued in this workspace";
    case "disk":
      return "Edited outside Artifacts";
    case "create":
    case "agent-feedback":
      return undefined;
    default:
      return "Edited by you";
  }
}

// Agents invent links (artifacts://…) that open nothing. Point them to the tab instead.
export const opensHint = (title: string) =>
  `${JSON.stringify(title)} opens in the Artifacts tab under that title. Name it by title; don't write links or URLs to it. Its ID isn't one either.`;
