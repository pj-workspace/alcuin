import { replyModelReceipt } from "./reply-model-receipt.ts";
import assert from "node:assert/strict";
import test from "node:test";

import type { ExecutionEvent } from "@alcuin/contracts";
import type { ProviderStatus } from "@alcuin/sdk";

import { isComposerPreferenceUnavailable, modelChoiceId, modelsForAgent, runProfileFromEvents } from "./run-profile-model.ts";

const providers: ProviderStatus[] = [{
  id: "deepseek",
  configured: true,
  base_url: "https://api.deepseek.com",
  default_model: "deepseek-flash",
  protocol: "openai-compatible",
  input_modalities: ["text", "image"],
  models: [
    { id: "deepseek-pro", label: "Pro", tier: "pro", input_modalities: ["text"], reasoning_efforts: ["low", "medium", "high"] },
    { id: "deepseek-vision", label: "Vision", tier: "vision", input_modalities: ["text", "image"], reasoning_efforts: ["none", "low", "medium", "high"] },
    { id: "deepseek-flash", label: "Flash", tier: "flash", input_modalities: ["text"], reasoning_efforts: ["none", "low"] },
  ],
}];

test("modelsForAgent exposes only the configured Agent provider in profile order", () => {
  assert.deepEqual(
    modelsForAgent(providers, "deepseek").map((model) => model.model),
    ["deepseek-flash", "deepseek-vision", "deepseek-pro"],
  );
  assert.deepEqual(modelsForAgent(providers, "openai"), []);
});

test("default chat keeps model identities distinct across configured providers", () => {
  const base = providers[0]!;
  const secondary = { ...base, id: "secondary", models: [base.models[0]!] };
  const catalog = [{ ...base, configured: false, id: "offline" }, secondary, base];
  const choices = modelsForAgent(catalog, base.id, true);
  assert.deepEqual(choices.map(model => model.provider), ["deepseek", "deepseek", "deepseek", "secondary"]);
  const sameName = choices.filter(model => model.model === "deepseek-pro");
  assert.equal(new Set(sameName.map(model => model.id)).size, 2);
  assert.deepEqual(sameName.map(model => model.label), ["Pro · deepseek", "Pro · secondary"]);
  assert.deepEqual(modelsForAgent(catalog, "secondary").map(model => model.model), ["deepseek-pro"]);
});

test("runProfileFromEvents reads the effective runtime selection safely", () => {
  const events = [{
    id: "evt_started",
    run_id: "run_test",
    sequence: 1,
    type: "run.started",
    timestamp: "2026-08-29T00:00:00Z",
    payload: { model: "deepseek-pro", provider: "deepseek", reasoning_effort: "max" },
  }] as ExecutionEvent[];

  assert.deepEqual(runProfileFromEvents(events), {
    model: "deepseek-pro",
    provider: "deepseek",
    reasoningEffort: "max",
  });
  assert.deepEqual(runProfileFromEvents([]), { model: null, provider: null, reasoningEffort: null });
});

test("restored conversation preferences require their exact provider, model and effort", () => {
  const catalog = modelsForAgent(providers, "deepseek");
  const key = modelChoiceId("deepseek", "deepseek-flash");
  assert.equal(isComposerPreferenceUnavailable(catalog, key, { provider: "offline", model: "deepseek-flash" }, null), true);
  assert.equal(isComposerPreferenceUnavailable(catalog, key, { provider: "deepseek", model: "deepseek-flash" }, "max"), true);
  assert.equal(isComposerPreferenceUnavailable(catalog, key, null, "low"), false);
  assert.equal(isComposerPreferenceUnavailable([], key, null, "low"), true);
  assert.equal(isComposerPreferenceUnavailable([], key, null, null), false);
});

test("reply provenance requires matching evidence that the provider produced the reply", () => {
  const event = (type: string, payload: ExecutionEvent["payload"], run_id = "first"): ExecutionEvent =>
    ({ id: type, type, payload, run_id, sequence: type === "run.started" ? 1 : 2, timestamp: "" });
  const start = event("run.started", { model: "original-model", provider: "original-provider", reasoning_effort: "xhigh" });
  const completed = event("run.completed", { mode: "provider" });
  assert.deepEqual(replyModelReceipt("first", [start, completed]), {
    kind: "provider", model: "original-model", provider: "original-provider", reasoningEffort: "xhigh",
  });
  assert.deepEqual(replyModelReceipt("first", [start, event("run.completed", { mode: "provider" }, "other")]), { kind: "unrecorded" });
  assert.deepEqual(replyModelReceipt("first", [event("run.started", { model: "partial" }), completed]), {
    kind: "provider", model: "partial", provider: null, reasoningEffort: null,
  });
  for (const type of ["run.completed", "run.failed", "run.cancelled"]) {
    assert.deepEqual(replyModelReceipt("first", [start, event(type, {})]), { kind: "unrecorded" });
  }
  assert.deepEqual(replyModelReceipt("first", [start, event("run.completed", { mode: "local_preview" })]), { kind: "preview" });
  assert.deepEqual(replyModelReceipt("first", [start, event("run.completed", { mode: "tool_receipt" })]), { kind: "tool" });
  assert.deepEqual(replyModelReceipt("first", [start, event("run.completed", { approval: "denied" })]), { kind: "approval" });
  assert.deepEqual(replyModelReceipt("first", [event("run.started", { invocation: "requested_tool" }), completed]), { kind: "tool" });
});
