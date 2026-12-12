import type { ExecutionEvent } from "@alcuin/contracts";
import type { ProviderModelProfile, ProviderStatus, ReasoningEffort } from "@alcuin/sdk";

export const effortNames = {
  none: ["Off", "关闭"], low: ["Low", "低"], medium: ["Medium", "中"], high: ["High", "高"],
  xhigh: ["Extra high", "超高"], max: ["Max", "最高"],
} as const satisfies Record<ReasoningEffort, readonly [string, string]>;

const TIER_ORDER = new Map([
  ["flash", 0],
  ["vision", 1],
  ["pro", 2],
  ["standard", 3],
]);

export type ComposerModel = ProviderModelProfile & { provider: string; model: string };

// Model identifiers only have to be unique within one provider.
export function modelChoiceId(provider: string, model: string): string {
  return JSON.stringify([provider, model]);
}

export function modelsForAgent(
  providers: ProviderStatus[] | null | undefined,
  boundProvider: string,
  isDefaultChat = false,
): ComposerModel[] {
  const available = (providers ?? [])
    .filter(provider => provider.configured && (provider.id === boundProvider || isDefaultChat))
    .sort((left, right) => Number(right.id === boundProvider) - Number(left.id === boundProvider));
  const models = available.flatMap(provider =>
    [...provider.models].sort((left, right) => {
      const tier = (TIER_ORDER.get(left.tier) ?? 99) - (TIER_ORDER.get(right.tier) ?? 99);
      return tier || left.label.localeCompare(right.label);
    }).map(model => ({ ...model, provider: provider.id, model: model.id, id: modelChoiceId(provider.id, model.id) }))
  );
  const counts = new Map<string, number>();
  for (const model of models) counts.set(model.label, (counts.get(model.label) ?? 0) + 1);
  return models.map(model => counts.get(model.label)! > 1 ? { ...model, label: model.label + " · " + model.provider } : model);
}

export function isComposerPreferenceUnavailable(
  models: ComposerModel[], defaultModelKey: string, selection: { provider: string; model: string } | null,
  effort: ReasoningEffort | null,
): boolean {
  if (!selection && !effort) return false;
  const key = selection ? modelChoiceId(selection.provider, selection.model) : defaultModelKey;
  const model = models.find(profile => profile.id === key);
  return !model || (effort !== null && !model.reasoning_efforts.includes(effort));
}

export type EffectiveRunProfile = {
  provider: string | null;
  model: string | null;
  reasoningEffort: ReasoningEffort | null;
};

export function runProfileFromEvents(events: ExecutionEvent[]): EffectiveRunProfile {
  const started = events.find(event => event.type === "run.started");
  const provider = started?.payload.provider;
  const model = started?.payload.model;
  const effort = started?.payload.reasoning_effort;
  return {
    provider: typeof provider === "string" ? provider : null,
    model: typeof model === "string" ? model : null,
    reasoningEffort: effort === "none" || effort === "low" || effort === "medium" || effort === "high"
      || effort === "max" || effort === "xhigh" ? effort : null,
  };
}
