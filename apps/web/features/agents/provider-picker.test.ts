import assert from "node:assert/strict";
import type { ProviderStatus } from "@alcuin/sdk";
import { modelChoices, providerName } from "./provider-picker.ts";

const provider: ProviderStatus = {
  id: "openai-compatible", configured: false, base_url: "https://api.openai.com/v1",
  default_model: "configured-model", protocol: "chat_completions", input_modalities: ["text"],
  models: [{ id: "catalog-model", label: "Catalog Model", tier: "standard", input_modalities: ["text"], reasoning_efforts: [] }],
};
assert.equal(providerName(provider), "OpenAI");
for (const base_url of [null, "invalid", "http://api.openai.com/v1", "https://api.openai.com.proxy.test/v1"]) {
  assert.equal(providerName({ ...provider, base_url }), "Generic OpenAI-compatible");
}
assert.deepEqual(modelChoices(provider, "legacy"), [
  { id: "catalog-model", label: "Catalog Model" },
  { id: "configured-model", label: "configured-model" },
  { id: "legacy", label: "legacy" },
]);
assert.equal(modelChoices(provider, "catalog-model").length, 2);
assert.deepEqual(modelChoices(undefined, "legacy"), [{ id: "legacy", label: "legacy" }]);
