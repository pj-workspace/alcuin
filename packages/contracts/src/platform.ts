import type { MessageReferencePart } from "./index";

export const AGENT_SCHEMA_VERSION = "2026-08-28" as const;

export const EXECUTION_EVENT_TYPES = [
  "run.started",
  "context.compaction.started",
  "context.compaction.completed",
  "context.compaction.failed",
  "context.assembled",
  "reasoning.delta",
  "message.delta",
  "tool.requested",
  "tool.completed",
  "approval.required",
  "approval.decided",
  "input.required",
  "input.answered",
  "artifact.updated",
  "citation.created",
  "run.completed",
  "run.failed",
  "run.cancel_requested",
  "run.cancelled",
] as const;

export type ExecutionEventType = (typeof EXECUTION_EVENT_TYPES)[number];

export const TASK_STATUSES = [
  "draft",
  "planning",
  "ready",
  "running",
  "pause_requested",
  "paused",
  "waiting_for_approval",
  "waiting_for_user",
  "cancel_requested",
  "cancelled",
  "completed",
  "failed",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export type TaskActivityScope = "all" | "open" | "finished";

export interface TaskActivityItem {
  task_id: string;
  thread_id: string;
  title: string;
  status: TaskStatus;
  /** Resolved steps in the current plan, including skipped steps. */
  completed_steps: number;
  total_steps: number;
  current_step_title: string | null;
  updated_at: string;
}

export interface TaskActivityPage {
  /** Workspace total, independent of filter and page position. */
  open_count: number;
  items: TaskActivityItem[];
  next_cursor: string | null;
}

export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max";

export const TASK_STEP_STATUSES = [
  "pending",
  "running",
  "waiting_for_approval",
  "waiting_for_user",
  "completed",
  "failed",
  "skipped",
  "cancelled",
] as const;

export type TaskStepStatus = (typeof TASK_STEP_STATUSES)[number];

export type TaskAttemptStatus =
  | "queued"
  | "running"
  | "waiting_for_approval"
  | "waiting_for_user"
  | "completed"
  | "failed"
  | "interrupted"
  | "cancelled";

export type TaskEvidenceKind =
  | "artifact"
  | "citation"
  | "tool_result"
  | "checkpoint"
  | "note";

export type TaskInterventionKind = "queue" | "steer" | "interrupt";
export type TaskInterventionStatus = "pending" | "applied" | "rejected";
export type TaskCommandName =
  | "start"
  | "pause"
  | "resume"
  | "cancel"
  | "retry"
  | "queue"
  | "steer"
  | "interrupt"
  | "withdraw";

export const TASK_EVENT_TYPES = [
  "task.created",
  "task.plan.updated",
  "task.started",
  "task.pause_requested",
  "task.paused",
  "task.resumed",
  "task.waiting_for_approval",
  "task.waiting_for_user",
  "task.cancel_requested",
  "task.cancelled",
  "task.completed",
  "task.failed",
  "task.step.started",
  "task.step.completed",
  "task.step.failed",
  "task.step.retry_requested",
  "task.step.skipped",
  "task.attempt.started",
  "task.attempt.completed",
  "task.attempt.failed",
  "task.checkpoint.created",
  "task.evidence.added",
  "task.intervention.queued",
  "task.intervention.steered",
  "task.intervention.interrupt_requested",
  "task.intervention.applied",
  "task.intervention.rejected",
] as const;

export type TaskEventType = (typeof TASK_EVENT_TYPES)[number];

export interface TaskStepDraft {
  title: string;
  description?: string;
}

export interface TaskCreate {
  /** UUID v4 scoped to this workspace and thread. Reuse only for identical retries. */
  submission_id?: string | null;
  goal: string;
  steps?: TaskStepDraft[];
  provider_override?: string | null;
  model_override?: string | null;
  reasoning_effort?: ReasoningEffort | null;
}

/** Planning is read-only: a proposal does not create or start a Task. */
export type TaskPlanProposalRequest = Pick<TaskCreate, "goal" | "provider_override" | "model_override" | "reasoning_effort"> & {
  /** Only the explicitly submitted draft and request are used, never earlier conversation turns. */
  refinement?: { instruction: string; steps: TaskStepDraft[] } | null;
};

export interface TaskPlanProposal {
  goal: string;
  steps: Array<{ title: string; description: string }>;
  model: string;
  reasoning_effort: ReasoningEffort | null;
}

export interface TaskPlanUpdate {
  /** Internal compare-and-swap guard, not a product version. */
  expected_revision: number;
  goal?: string | null;
  steps: TaskStepDraft[];
}

export type ApprovalLabels = Partial<Record<"zh" | "en", {
  title?: string;
  fields?: Record<string, string>;
}>>;

export interface TaskApproval {
  id: string;
  run_id: string;
  step_id: string;
  attempt_id: string;
  step_title: string;
  tool: string;
  title: string;
  description: string;
  arguments: Record<string, unknown>;
  arguments_partial?: boolean;
  approval_labels?: ApprovalLabels;
  state: "pending" | "approved" | "denied" | "succeeded" | "failed" | "unavailable";
  decision?: "approved" | "denied" | null;
  note?: string | null;
  requested_at?: string | null;
  decided_at?: string | null;
  completed_at?: string | null;
}

export interface TaskClarification {
  id: string;
  step_title?: string | null;
  run_id: string;
  step_id: string;
  attempt_id: string;
  status: "pending" | "answered" | "skipped" | "cancelled";
  question: string;
  options: string[];
  answer: string | null;
  /** The original excerpt attached by the person, verified separately from their own answer. */
  step_reference?: MessageReferencePart | null;
  created_at: string;
  answered_at: string | null;
}

export interface TaskEvidence {
  id: string;
  task_id: string;
  step_id: string;
  attempt_id?: string | null;
  kind: TaskEvidenceKind;
  label: string;
  summary: string;
  resource_id?: string | null;
  source_uri?: string | null;
  created_at: string;
}

export interface TaskAttempt {
  id: string;
  task_id: string;
  step_id: string;
  run_id?: string | null;
  number: number;
  status: TaskAttemptStatus;
  started_at?: string | null;
  completed_at?: string | null;
  error?: string | null;
}

export interface TaskStep {
  id: string;
  task_id: string;
  ordinal: number;
  title: string;
  description: string;
  status: TaskStepStatus;
  attempts: TaskAttempt[];
  evidence: TaskEvidence[];
  started_at?: string | null;
  completed_at?: string | null;
}

export interface TaskPlan {
  id: string;
  task_id: string;
  steps: TaskStep[];
  updated_at: string;
}

/** Only the display fields eligible for the optional report appendix. */
export interface TaskReportReceipt {
  key: string;
  step_id: string;
  run_id: string;
  status: "answered" | "skipped" | "approved" | "denied" | "succeeded" | "failed";
  prompt: string;
  answer: string | null;
  at: string | null;
}

/** The server resolves each full reply and its cited sources from the selected plan. */
export interface TaskReportRequest {
  plan_id: string;
  steps: { step_id: string; run_id: string }[];
  /** Omit to keep answers and decisions out of the document. */
  receipt_keys?: string[];
  title: string;
  format: "docx" | "md";
  locale: "en" | "zh";
}

export interface TaskCheckpoint {
  id: string;
  task_id: string;
  sequence: number;
  /** Internal compare-and-swap snapshot, not a product version. */
  task_revision: number;
  after_step_id?: string | null;
  next_step_id?: string | null;
  completed_step_ids: string[];
  created_at: string;
}

export interface TaskIntervention {
  id: string;
  task_id: string;
  kind: TaskInterventionKind;
  status: TaskInterventionStatus;
  message: string;
  /** The user's choice, before assignment. A request alone is not proof of delivery. */
  requested_step_id?: string | null;
  target_step_id?: string | null;
  target_attempt_id?: string | null;
  target_run_id?: string | null;
  reason?: string | null;
  created_at: string;
  applied_at?: string | null;
}

export type TaskCommand = {
  idempotency_key: string;
  /** Internal compare-and-swap guard, not a product version. */
  expected_revision: number;
  expected_status?: TaskStatus | null;
} & (
  | { command: "withdraw"; intervention_id: string; step_id?: never; message?: never; requested_step_id?: never }
  | { command: "queue" | "steer"; message: string; requested_step_id?: string | null; intervention_id?: never; step_id?: never }
  | {
      command: Exclude<TaskCommandName, "withdraw" | "queue" | "steer">;
      intervention_id?: never;
      requested_step_id?: never;
      step_id?: string | null;
      message?: string | null;
    }
);

export interface Task {
  id: string;
  workspace_id: string;
  thread_id: string;
  goal: string;
  /** Persisted for every step, retry, and resume of this Task. */
  provider_override?: string | null;
  model_override?: string | null;
  reasoning_effort?: ReasoningEffort | null;
  status: TaskStatus;
  plan: TaskPlan;
  current_step_id?: string | null;
  result?: Record<string, unknown> | null;
  latest_checkpoint?: TaskCheckpoint | null;
  clarifications?: TaskClarification[];
  approvals?: TaskApproval[];
  pending_intervention?: TaskIntervention | null;
  interventions?: TaskIntervention[];
  /** Internal compare-and-swap guard, not a product version. */
  revision: number;
  created_at: string;
  updated_at: string;
  completed_at?: string | null;
  error?: string | null;
}

export interface TaskEvent {
  id: string;
  workspace_id: string;
  task_id: string;
  sequence: number;
  type: TaskEventType;
  timestamp: string;
  step_id?: string | null;
  attempt_id?: string | null;
  payload: Record<string, unknown>;
}

export const TERMINAL_TASK_STATUSES = ["cancelled", "completed", "failed"] as const;
export const COMPLETABLE_TASK_STEP_STATUSES = ["completed", "skipped"] as const;

export const TASK_STATUS_TRANSITIONS = {
  draft: ["planning", "ready", "cancel_requested"],
  planning: ["ready", "cancel_requested", "failed"],
  ready: ["planning", "running", "cancel_requested", "failed"],
  running: [
    "pause_requested",
    "waiting_for_approval",
    "waiting_for_user",
    "cancel_requested",
    "completed",
    "failed",
  ],
  pause_requested: ["paused", "cancel_requested", "failed"],
  paused: ["running", "cancel_requested", "failed"],
  waiting_for_approval: ["running", "pause_requested", "cancel_requested", "failed"],
  waiting_for_user: ["running", "pause_requested", "cancel_requested", "failed"],
  cancel_requested: ["cancelled", "failed"],
  cancelled: [],
  completed: [],
  failed: [],
} as const satisfies Record<TaskStatus, readonly TaskStatus[]>;

export function canCompleteTask(
  stepStatuses: readonly TaskStepStatus[],
  result: Readonly<Record<string, unknown>> | null | undefined,
): boolean {
  return Boolean(result && Object.keys(result).length > 0) && stepStatuses.every((status) =>
    (COMPLETABLE_TASK_STEP_STATUSES as readonly TaskStepStatus[]).includes(status),
  );
}

export function canTransitionTask(
  current: TaskStatus,
  target: TaskStatus,
  stepStatuses: readonly TaskStepStatus[] = [],
  result?: Readonly<Record<string, unknown>> | null,
): boolean {
  if (!(TASK_STATUS_TRANSITIONS[current] as readonly TaskStatus[]).includes(target)) {
    return false;
  }
  return target !== "completed" || canCompleteTask(stepStatuses, result);
}
