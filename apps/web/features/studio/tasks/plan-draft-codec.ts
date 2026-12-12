import type { ReasoningEffort, TaskPlanProposal } from "@alcuin/contracts";

import { planChanges } from "./plan-changes.ts";
import { sensitivePlanText } from "./plan-draft-store.ts";
import type { TaskPlanDraft } from "./task-session-reducer";
import type { ProposalState } from "./use-task-proposal";

export type SavedPlan = { proposal: ProposalState; submissionId: string; submitting: boolean };

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const modelName = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const maxSteps = 8;
const goalLimit = 4000;
const titleLimit = 160;
const descriptionLimit = 2000;
const instructionLimit = 2000;

// The API counts Unicode code points. Avoid copying a large paste just to count it.
function withinLimit(value: string, limit: number) {
  return value.length <= limit || (value.length <= limit * 2 && Array.from(value).length <= limit);
}

function savedProfile({ provider_override, model_override, reasoning_effort }: ProposalState["profile"]) {
  return { provider_override, model_override, reasoning_effort };
}

export function encodePlan({ proposal, submissionId, submitting }: SavedPlan) {
  const { draft, goal, model, profile, requestText, refinement, undo } = proposal;
  if (proposal.phase !== "review" || !draft) return { text: "", memoryOnly: true };

  // Keep unfinished edits intact, even if they cannot yet be submitted.
  let memoryOnly = false;
  function field(value: string, limit: number) {
    if (!withinLimit(value, limit)) memoryOnly = true;
    return value;
  }
  function plan(value: Pick<TaskPlanProposal, "goal" | "steps">) {
    return {
      goal: field(value.goal, goalLimit),
      steps: value.steps.map(({ title, description }) => ({
        title: field(title, titleLimit), description: field(description, descriptionLimit),
      })),
    };
  }
  const preview = refinement?.phase === "preview" ? refinement.result : undefined;
  const text = JSON.stringify({
    version: 1, submissionId, submitting,
    proposal: {
      phase: "review", goal: field(goal, goalLimit), draft: plan(draft), model, profile: savedProfile(profile),
      requestText: requestText === undefined ? undefined : field(requestText, instructionLimit),
      undo: undo && {
        draft: plan(undo.draft), instruction: field(undo.instruction, instructionLimit),
        profile: savedProfile(undo.profile), model: undo.model,
      },
      refinement: refinement && {
        phase: preview ? "preview" : "editing",
        instruction: field(refinement.instruction, instructionLimit),
        result: preview && { ...plan(preview), model: preview.model, reasoning_effort: preview.reasoning_effort },
      },
    },
  }, (_, value) => {
    if (!memoryOnly && typeof value === "string" && sensitivePlanText(value)) memoryOnly = true;
    return value;
  });
  return { text, memoryOnly };
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("Invalid plan draft");
}

function record(value: unknown): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function string(value: unknown, limit = Infinity) {
  check(typeof value === "string" && withinLimit(value, limit));
  return value;
}

function model(value: unknown) {
  check(typeof value === "string" && modelName.test(value));
  return value;
}

function effort(value: unknown): ReasoningEffort | null {
  check(value === null || value === "none" || value === "low" || value === "medium"
    || value === "high" || value === "xhigh" || value === "max");
  return value;
}

function settings(source: Record<string, unknown>) {
  const { provider_override, model_override, reasoning_effort } = record(source.profile);
  check(provider_override == null || provider_override === "deepseek" || provider_override === "openai-compatible");
  const profile: ProposalState["profile"] = {};
  if (provider_override !== undefined) profile.provider_override = provider_override;
  if (model_override !== undefined) profile.model_override = model_override === null ? null : model(model_override);
  if (reasoning_effort !== undefined) profile.reasoning_effort = effort(reasoning_effort);
  return { profile, model: source.model === null ? null : model(source.model) };
}

function steps(value: unknown, preview = false) {
  check(Array.isArray(value) && value.length >= 1 && value.length <= maxSteps);
  return value.map(item => {
    const step = record(item);
    const title = string(step.title, preview ? titleLimit : Infinity);
    if (preview) check(title.trim());
    return { title, description: string(step.description, preview ? descriptionLimit : Infinity) };
  });
}

function draft(value: unknown): TaskPlanDraft {
  const data = record(value);
  return {
    goal: string(data.goal),
    steps: steps(data.steps).map((step, ordinal) => ({ ...step, id: `proposal:${ordinal}`, ordinal })),
  };
}

function refinement(value: unknown, current: TaskPlanDraft): ProposalState["refinement"] {
  const data = record(value);
  const instruction = string(data.instruction, instructionLimit);
  if (data.phase === "editing") return { phase: "editing", instruction };
  check(data.phase === "preview" && instruction.trim());
  const preview = record(data.result);
  const result = {
    goal: string(preview.goal, goalLimit), steps: steps(preview.steps, true),
    model: model(preview.model), reasoning_effort: effort(preview.reasoning_effort),
  };
  check(result.goal.trim());
  return { phase: "preview", instruction, result, changes: planChanges(current.steps, result.steps) };
}

export function decodePlan(text: string, scope: { agentId: string; threadId: string }): SavedPlan | null {
  try {
    const { version, submissionId, submitting, proposal: raw } = record(JSON.parse(text));
    check(version === 1 && typeof submissionId === "string" && uuidV4.test(submissionId) && typeof submitting === "boolean");
    const data = record(raw);
    check(data.phase === "review");
    const current = draft(data.draft);
    const proposal: ProposalState = {
      phase: "review", scope, error: null, goal: string(data.goal), draft: current, ...settings(data),
    };
    check(proposal.goal.trim());
    if (data.requestText !== undefined) proposal.requestText = string(data.requestText, instructionLimit);
    if (data.refinement !== undefined) proposal.refinement = refinement(data.refinement, current);
    if (data.undo !== undefined) {
      const undo = record(data.undo);
      const instruction = string(undo.instruction, instructionLimit);
      check(instruction.trim());
      proposal.undo = { draft: draft(undo.draft), instruction, ...settings(undo) };
    }
    return { proposal, submissionId, submitting };
  } catch {
    return null;
  }
}
