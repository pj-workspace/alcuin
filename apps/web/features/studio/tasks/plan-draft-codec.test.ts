import assert from "node:assert/strict";
import test from "node:test";

import { decodePlan, encodePlan, type SavedPlan } from "./plan-draft-codec.ts";

const scope = { agentId: "agent", threadId: "thread" };

function sample(): SavedPlan {
  return {
    submissionId: crypto.randomUUID(), submitting: false,
    proposal: {
      phase: "review", error: "discard this", scope: { agentId: "old", threadId: "old" },
      goal: "Original", model: "example/model:v1",
      profile: { model_override: "example/model:v1", provider_override: "openai-compatible", reasoning_effort: "high" },
      draft: { goal: " Edited ", steps: [{ id: "client", ordinal: 7, title: "First", description: "Notes" }] },
      requestText: " next ",
    },
  };
}

function withPreview() {
  const saved = sample();
  saved.proposal.undo = {
    draft: { goal: "Earlier", steps: [{ id: "old", ordinal: 2, title: "Previous", description: "" }] },
    instruction: "Earlier request", profile: {}, model: null,
  };
  saved.proposal.refinement = {
    phase: "preview", instruction: "Add a step", changes: [],
    result: {
      goal: "Edited", model: "m2", reasoning_effort: null,
      steps: [{ title: "First", description: "Notes" }, { title: "Next", description: "" }],
    },
  };
  return saved;
}

test("review restores text, model and unresolved submission without client or foreign state", () => {
  const saved = sample();
  saved.submitting = true;
  Object.assign(saved.proposal.profile, { goal: "injected" });
  const { text, memoryOnly } = encodePlan(saved);
  assert.equal(memoryOnly, false);
  assert.doesNotMatch(text, /old|scope|error|discard this|client|ordinal|injected/);
  const data = JSON.parse(text);
  data.proposal.scope = { agentId: "other", threadId: "other" };
  data.proposal.profile.steps = [];
  data.proposal.draft.steps[0].id = "foreign";
  const restored = decodePlan(JSON.stringify(data), scope);
  assert.deepEqual(restored, {
    ...saved, proposal: {
      ...saved.proposal, scope, error: null,
      profile: sample().proposal.profile,
      draft: { goal: " Edited ", steps: [{ id: "proposal:0", ordinal: 0, title: "First", description: "Notes" }] },
    },
  });
});

test("unfinished manual edits survive, with oversized text kept in memory", () => {
  const saved = sample();
  const { proposal } = saved;
  proposal.profile = {};
  proposal.model = null;
  proposal.draft = { goal: "", steps: [{ id: "manual", ordinal: 0, title: "  ", description: "" }] };
  assert.equal(decodePlan(encodePlan(saved).text, scope)?.proposal.draft?.steps[0].title, "  ");
  proposal.draft.steps[0].title = "🌱".repeat(160);
  assert.equal(encodePlan(saved).memoryOnly, false);
  proposal.draft.steps[0].title += "a";
  const { text, memoryOnly } = encodePlan(saved);
  assert.equal(memoryOnly, true);
  assert.equal(decodePlan(text, scope)?.proposal.draft?.steps[0].title, proposal.draft.steps[0].title);
});

test("preview recomputes changes and preserves independent undo settings and steps", () => {
  const saved = withPreview();
  const { text } = encodePlan(saved);
  assert.doesNotMatch(text, /changes|ordinal/);
  const restored = decodePlan(text, scope)?.proposal;
  assert.deepEqual(restored?.undo, {
    ...saved.proposal.undo,
    draft: { goal: "Earlier", steps: [{ id: "proposal:0", ordinal: 0, title: "Previous", description: "" }] },
  });
  assert.deepEqual(restored?.refinement, {
    ...saved.proposal.refinement,
    changes: [
      { kind: "unchanged", beforeIndex: 0, afterIndex: 0 },
      { kind: "added", beforeIndex: null, afterIndex: 1 },
    ],
  });
});

test("interrupted refinement restores only the editable instruction", () => {
  const saved = sample();
  for (const phase of ["pending", "error", "editing"] as const) {
    saved.proposal.refinement = { phase, instruction: " Keep me " };
    assert.deepEqual(decodePlan(encodePlan(saved).text, scope)?.proposal.refinement, {
      phase: "editing", instruction: " Keep me ",
    });
  }
});

test("sensitive fields in current, previous and proposed plans prevent persistence", () => {
  const secret = "example-password";
  const edits: Array<(p: SavedPlan["proposal"]) => void> = [
    p => p.goal = secret,
    p => p.profile.model_override = secret,
    p => p.draft!.steps[0].description = secret,
    p => p.requestText = secret,
    p => p.undo!.instruction = secret,
    p => p.undo!.draft.goal = secret,
    p => p.refinement!.instruction = secret,
    p => {
      if (p.refinement?.phase === "preview") p.refinement.result.steps[0].title = secret;
    },
  ];
  for (const edit of edits) {
    const saved = withPreview();
    assert.equal(encodePlan(saved).memoryOnly, false);
    edit(saved.proposal);
    assert.equal(encodePlan(saved).memoryOnly, true);
  }
});

test("invalid records are rejected atomically", () => {
  const { text } = encodePlan(withPreview());
  const data = JSON.parse(text);
  const p = data.proposal;
  const badDraft = { ...p.draft, steps: Array(9).fill(p.draft.steps[0]) };
  const badResult = { ...p.refinement.result, steps: [{ title: " ", description: "" }] };
  for (const value of [
    null, {}, { ...data, version: 2 }, { ...data, submitting: 1 },
    { ...data, submissionId: "00000000-0000-1000-8000-000000000000" },
    { ...data, submissionId: "00000000-0000-4000-0000-000000000000" },
    ...[
      { phase: "generating" }, { goal: 42 }, { draft: badDraft }, { draft: { goal: "", steps: [] } },
      { profile: [] }, { profile: { provider_override: "unknown" } }, { profile: { reasoning_effort: "unknown" } },
      { model: "bad model" }, { profile: { model_override: "a".repeat(201) } },
      { requestText: false }, { undo: { ...p.undo, draft: badDraft } },
      { refinement: { ...p.refinement, result: badResult } }, { refinement: { phase: "unsupported" } },
    ].map(patch => ({ ...data, proposal: { ...p, ...patch } })),
  ]) assert.equal(decodePlan(JSON.stringify(value), scope), null);
  assert.equal(decodePlan("{", scope), null);
});
