import { controlsSchema, artboardSchema, coordinate, slugSchema } from "./design";
import { formatSchema, startingPoint } from "./library";
import { pinSchema } from "./feedback";
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const workspaceId = z.string().min(1);
const optionId = z.string().min(1);
const option = z.object({ id: optionId, label: z.string() });
export const modelChoice = z.object({
  provider: optionId,
  id: optionId,
  thinkingOptionId: optionId.optional(),
  modeId: optionId.optional(),
});
export type ModelChoice = z.infer<typeof modelChoice>;
const modelOption = modelChoice.pick({ provider: true, id: true }).extend({
  thinkingOptions: z.array(option),
  defaultThinkingOptionId: optionId.optional(),
  modes: z.array(option),
  defaultModeId: optionId.optional(),
  label: z.string(),
  providerLabel: z.string(),
  isDefault: z.boolean(),
});
export type ModelOption = z.infer<typeof modelOption>;
export const listModels = defineRpc({
  name: "artifacts.models",
  input: z.union([
    z.strictObject({ workspaceId, format: formatSchema.optional() }),
    z.strictObject({ project: z.string().min(1), format: formatSchema.optional() }),
  ]),
  output: z.array(modelOption),
});

export function chooseModel(models: ModelOption[], saved?: ModelChoice, draft?: ModelChoice) {
  const match = (choice?: ModelChoice) =>
    choice && models.find((m) => m.provider === choice.provider && m.id === choice.id);
  const provider = models.find((m) => m.provider === draft?.provider)?.provider ?? saved?.provider;
  return (
    match(saved) ??
    match(draft) ??
    models.find((m) => m.provider === provider && m.isDefault) ??
    models.find((m) => m.provider === provider)
  );
}

// Omitting modeId delegates to the provider. Don't do that when it would
// grant unrestricted access without a choice in the Library.
export function unrestrictedDefault(model: ModelOption) {
  return /^(full[-_ ]?access|bypass([-_ ]?permissions)?)$/i.test(model.defaultModeId ?? "");
}

// Effort belongs to a specific model, while a mode applies across its provider.
export function briefChoice(model: ModelOption, saved?: ModelChoice): ModelChoice {
  const previous = saved?.provider === model.provider ? saved : undefined;
  const { provider, id, thinkingOptions, modes } = model;
  const effort = previous?.id === id ? previous.thinkingOptionId : undefined;
  const thinkingOptionId =
    thinkingOptions.find((o) => o.id === effort)?.id ??
    thinkingOptions.find((o) => o.id === model.defaultThinkingOptionId)?.id ??
    thinkingOptions[0]?.id;
  // Codex calls its standard, prompting mode "auto".
  const modeId =
    modes.find((o) => o.id === previous?.modeId)?.id ??
    modes.find((o) => o.id === "auto-review")?.id ??
    modes.find((o) => o.id === "auto")?.id ??
    (unrestrictedDefault(model) ? undefined : modes.find((o) => o.id === model.defaultModeId)?.id);
  return { provider, id, thinkingOptionId, modeId };
}

const createKey = z.string().min(16).max(64);
export const createArtifact = defineRpc({
  name: "artifacts.create",
  input: z
    .object({
      workspaceId: workspaceId.optional(),
      // One key sends one brief, however often the request is repeated.
      key: createKey.optional(),
      // One key makes one workspace, however often the request is repeated.
      newWorkspace: z.strictObject({ project: z.string().min(1), key: createKey }).optional(),
      agentId: z.string().min(1).optional(),
      model: modelChoice.optional(),
      format: formatSchema.optional(),
      start: startingPoint.optional(),
      brief: z.string().trim().min(1).max(8000),
    })
    .strict()
    .refine((input) => !input.workspaceId !== !input.newWorkspace, "Choose one workspace.")
    .refine((input) => !input.newWorkspace || !input.agentId, "A new workspace starts with a new chat."),
  // workspaceId names the workspace this request made, also when its chat didn't start.
  output: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("created"),
      key: z.string(),
      agentId: z.string(),
      workspaceId: z.string().optional(),
    }),
    z.object({
      status: z.literal("failed"),
      reason: z.string(),
      workspaceId: z.string().optional(),
      // Its workspace is gone for good. Only a new key can make another.
      archived: z.boolean().optional(),
    }),
  ]),
});

export const readDesign = defineRpc({
  name: "artifacts.preview",
  input: z.object({ workspaceId, key: z.string() }).strict(),
  output: z.object({
    kind: z.literal("deck").optional(),
    boards: z.array(
      artboardSchema.and(
        z.object({
          sourceIds: z.array(z.string()).optional(),
          // An App's code. It has no html, and an error here is why it can't run.
          source: z.string().optional(),
          html: z.string().nullable(),
          error: z.string().nullable(),
        }),
      ),
    ),
    revision: z.string(),
    title: z.string().nullable(),
    pins: z.array(pinSchema.extend({ missing: z.boolean() })),
    owner: z.string().optional(),
    generationAgentId: z.string().optional(),
    changeSource: z.enum(["disk", "agent", "studio"]),
    undoAgent: z.boolean(),
    redoAgent: z.boolean(),
    undo: z.boolean(),
    redo: z.boolean(),
    controls: controlsSchema.nullable(),
    revising: z.boolean(),
    status: z.enum(["working", "approval", "interrupted", "ready", "failed"]),
    error: z.string().nullable(),
  }),
});

export const reposition = defineRpc({
  name: "artifacts.reposition",
  input: z
    .object({
      workspaceId,
      key: z.string(),
      id: slugSchema,
      revision: z.string(),
      x: coordinate,
      y: coordinate,
    })
    .strict(),
  output: z.object({ saved: z.boolean() }),
});
