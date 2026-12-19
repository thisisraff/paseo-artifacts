import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { boardIndex } from "./slides";

// Base64 characters, always on a complete quartet boundary. Leave ample room for framing.
export const chunkSize = 1024 * 1024;
export const deckBytes = 128 * 1024 * 1024;
export const tooLarge =
  "Deck too large. Reduce the slide size or split the deck to keep the PNG images under 128 MiB.";
const ticket = z.string().uuid();
const workspaceId = z.string().min(1);
export const exportDeck = defineRpc({
  name: "artifacts.deck.export",
  input: z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("start"),
      workspaceId,
      key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,95}$/),
      revision: z.string().regex(/^[a-f0-9]{64}$/),
    }),
    z.strictObject({
      action: z.literal("part"),
      ticket,
      index: boardIndex,
      offset: z.number().int().nonnegative(),
      data: z.string().min(4).max(chunkSize),
      last: z.boolean(),
    }),
    z.strictObject({ action: z.literal("finish"), ticket }),
    z.strictObject({ action: z.literal("cancel"), ticket }),
  ]),
  output: z.discriminatedUnion("status", [
    z.object({ status: z.literal("ready"), ticket }),
    z.object({ status: z.literal("ok") }),
    z.object({ status: z.literal("exported"), file: z.string() }),
    z.object({
      status: z.literal("failed"),
      message: z.string(),
      missingStill: z.string().optional(),
    }),
  ]),
});
