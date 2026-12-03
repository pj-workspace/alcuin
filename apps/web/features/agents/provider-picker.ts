import type { ProviderStatus } from "@alcuin/sdk";

export function providerName(provider: Pick<ProviderStatus, "id" | "base_url">) {
  if (provider.id === "deepseek") return "DeepSeek";
  if (provider.id !== "openai-compatible") return provider.id;
  try {
    if (new URL(provider.base_url ?? "").origin === "https://api.openai.com") return "OpenAI";
  } catch {
    // An absent or invalid endpoint cannot establish the service identity.
  }
  return "Generic OpenAI-compatible";
}

export function modelChoices(provider: ProviderStatus | undefined, current: string) {
  const choices = new Map(provider?.models.map(({ id, label }) => [id, label]));
  for (const id of [provider?.default_model, current]) {
    if (id && !choices.has(id)) choices.set(id, id);
  }
  return Array.from(choices, ([id, label]) => ({ id, label }));
}
