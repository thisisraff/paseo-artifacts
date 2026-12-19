import type { Format } from "../shared/library";
import { defineSettings } from "@getpaseo/plugin";
import { useComposer, useRpc, useSettings, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, useRef } from "react";
import { z } from "zod";
import { defined } from "./briefs";
import {
  briefChoice,
  chooseModel,
  listModels,
  modelChoice,
  unrestrictedDefault,
  type ModelChoice,
  type ModelOption,
} from "../shared/creation";

const lastModel = defineSettings({
  id: "library-model",
  scope: "device",
  version: 1,
  schema: z.object({ model: modelChoice.optional() }),
});

// The plugin SDK exposes the app's draft selections through composer items.
// Observe only new-chat defaults, never a running conversation or its text.
const nativeModel = defineSettings({
  id: "native-model",
  scope: "device",
  version: 1,
  schema: z.object({ host: z.string().optional(), model: modelChoice.optional() }),
});

export function DraftModel({ host }: PluginComposerItemProps) {
  const {
    context,
    agent: { provider, model },
  } = useComposer();
  if (context !== "draft" || !provider || !model) return null;
  return <RememberDraft host={host.id} provider={provider} id={model} />;
}

function RememberDraft({ host, provider, id }: ModelChoice & { host: string }) {
  const draft = useSettings(nativeModel);
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (draft.status !== "ready" || draft.saving) return;
    const key = JSON.stringify([host, provider, id]);
    if (seen.current === key) return;
    seen.current = key;
    if (
      draft.values.host === host &&
      draft.values.model?.provider === provider &&
      draft.values.model.id === id
    )
      return;
    void draft.save({ host, model: { provider, id } }, draft.revision);
  }, [draft, host, provider, id]);
  return null;
}

export type Setting = {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  choose: (value: string) => void;
};

export function useLibraryModel(
  host: string,
  // An open workspace, or the project a new one will be in.
  place: string | { project: string } | undefined,
  format: Format,
) {
  const saved = useSettings(lastModel);
  const draft = useSettings(nativeModel);
  const [picked, setPicked] = useState<ModelChoice>();
  const list = useRpc(listModels);
  const catalog = useQuery({
    queryKey: ["paseo-artifacts", host, "models", place, format],
    queryFn: () => list({ ...(typeof place === "string" ? { workspaceId: place } : place!), format }),
    enabled: !!place,
    // The last list stays on screen while another place or type loads. Create waits for the new one.
    placeholderData: (previous: ModelOption[] | undefined) => previous,
    retry: false,
  });
  const options = catalog.data ?? [];
  const preference = picked ?? (saved.status === "ready" ? saved.values.model : undefined);
  const current = chooseModel(
    options,
    preference,
    draft.status === "ready" && draft.values.host === host ? draft.values.model : undefined,
  );
  const selection = current && briefChoice(current, preference);
  const select = (
    model?: ModelOption,
    change?: Pick<ModelChoice, "thinkingOptionId" | "modeId">,
  ) => {
    if (!model || saved.saving) return;
    const choice = { ...briefChoice(model, selection), ...change };
    setPicked(choice);
    if (saved.status === "ready") void saved.save(defined({ model: choice }), saved.revision);
  };
  const loading =
    (!!place && catalog.isFetching && (!catalog.data || catalog.isPlaceholderData)) ||
    saved.status === "loading" ||
    draft.status === "loading";
  const modes = current?.modes.map((o) => ({ value: o.id, label: o.label })) ?? [];
  const needsMode = !!current && !selection?.modeId && unrestrictedDefault(current);
  if (needsMode && modes.length) modes.unshift({ value: "", label: "Choose permission mode" });
  else if (current && modes.length && !unrestrictedDefault(current) && !briefChoice(current).modeId)
    modes.unshift({ value: "", label: "Provider default" });
  const settings: Setting[] = options.length
    ? [
        {
          label: "Provider",
          value: current?.provider ?? "",
          options: Array.from(
            new Map(options.map((o) => [o.provider, o.providerLabel])),
            ([value, label]) => ({ value, label }),
          ),
          choose: (provider) => select(chooseModel(options, undefined, { provider, id: "" })),
        },
      ]
    : [];
  if (current) {
    settings.push({
      label: "Model",
      value: current.id,
      options: options
        .filter((o) => o.provider === current.provider)
        .map((m) => ({ value: m.id, label: m.label })),
      choose: (id) => select(options.find((m) => m.provider === current.provider && m.id === id)),
    });
    if (selection?.thinkingOptionId)
      settings.push({
        label: "Effort",
        value: selection.thinkingOptionId,
        options: current.thinkingOptions.map((o) => ({ value: o.id, label: o.label })),
        choose: (thinkingOptionId) => select(current, { thinkingOptionId }),
      });
    if (modes.length)
      settings.push({
        label: "Permission mode",
        value: selection?.modeId ?? "",
        options: modes,
        choose: (value) => select(current, { modeId: value || undefined }),
      });
  }
  // Why Create has to wait. A failed refresh keeps the list it had, so that choice still works.
  const problem =
    loading || !place
      ? undefined
      : !options.length
        ? catalog.isError
          ? "Couldn’t load models. Check the host connection."
          : "Enable a provider with Paseo tools to create an artifact."
        : !current
          ? "Choose an agent to create."
          : needsMode
            ? modes.length
              ? "Choose a permission mode for this agent."
              : "No permission modes available. Choose another provider."
            : undefined;
  return {
    retry: () => void catalog.refetch(),
    loading,
    failed: catalog.isError,
    empty: !options.length,
    // Nothing to choose from until the list loads again.
    stuck: !!problem && !options.length,
    problem,
    unsaved: !!saved.saveError || saved.status === "error" || saved.status === "invalid",
    current,
    effort: current?.thinkingOptions.find((o) => o.id === selection?.thinkingOptionId)?.label,
    model: loading || problem ? undefined : selection,
    settings,
    // A chat names its agent by ID. Show the names people know where the list has them.
    describe: (provider?: string | null, id?: string | null) => {
      const known = options.find((o) => o.provider === provider && o.id === id);
      const label = options.find((o) => o.provider === provider)?.providerLabel ?? provider;
      return [label, known?.label ?? id].filter(Boolean).join(" · ");
    },
  };
}
