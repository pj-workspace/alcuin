import type { ApprovalLabels, ExecutionEvent, RunStatus, TaskApproval } from "@alcuin/contracts";

export type ApprovalDecision = "approved" | "denied";
export type ApprovalState = "pending" | "approved" | "denied" | "succeeded" | "failed" | "unavailable";
export type ApprovalRecord = {
  id: string;
  tool: string;
  title: string;
  description: string;
  arguments: Record<string, unknown>;
  partial: boolean;
  labels?: ApprovalLabels;
  source?: "form" | "task";
  state: ApprovalState;
  decision?: ApprovalDecision;
  note?: string;
  canCorrect?: boolean;
  correction?: string;
  revision?: {
    approvalId: string;
    instruction: string;
    previous: Record<string, unknown>;
    partial: boolean;
  };
  requestedAt?: string;
  decidedAt?: string;
  completedAt?: string;
};

function preview(value: unknown, partial: unknown) {
  // Only the public display projection is eligible. Older events may still
  // carry an execution payload in "arguments", even alongside a blank preview.
  if (!value || typeof value !== "object" || Array.isArray(value)) return { arguments: {}, partial: true };
  const entries = Object.entries(value);
  const visible = entries.filter(([, field]) => typeof field === "string" || typeof field === "boolean"
    || (typeof field === "number" && Number.isFinite(field))).slice(0, 12);
  return { arguments: Object.fromEntries(visible), partial: partial !== false || visible.length !== entries.length };
}

export function taskApprovalRecord(item: TaskApproval): ApprovalRecord {
  return {
    id: item.id, tool: item.tool, title: item.title, description: item.description, state: item.state,
    source: "task", labels: item.approval_labels,
    ...preview(typeof item.arguments_partial === "boolean" ? item.arguments : null, item.arguments_partial),
    decision: item.decision ?? undefined, note: item.note ?? undefined, requestedAt: item.requested_at ?? undefined,
    decidedAt: item.decided_at ?? undefined, completedAt: item.completed_at ?? undefined,
  };
}

/** A human decision and a tool outcome are independent receipts in the same Run. */
export function approvalRecords(events: ExecutionEvent[], runStatus: RunStatus | "submitting"): ApprovalRecord[] {
  // Token deltas dominate long streams. Only sort the interaction events.
  const interactions = events.filter(event => ["approval.required", "approval.decided", "tool.completed"].includes(event.type))
    .sort((a, b) => a.sequence - b.sequence);
  const required = interactions.filter(event => event.type === "approval.required" && typeof event.payload.approval_id === "string");
  const terminal = ["completed", "failed", "cancelled", "cancel_requested"].includes(runStatus);
  const preceding = new Map<string, { record: ApprovalRecord; decided: number }>();
  return required.map(request => {
    const payload = request.payload;
    const record: ApprovalRecord = {
      id: payload.approval_id,
      tool: typeof payload.tool === "string" ? payload.tool : "",
      title: typeof payload.title === "string" ? payload.title : "",
      description: typeof payload.description === "string" ? payload.description : "",
      ...preview(payload.display_arguments, payload.arguments_partial),
      labels: payload.approval_labels,
      source: payload.task_id ? "task" : payload.source === "extension.ui_block" ? "form" : undefined,
      requestedAt: request.timestamp,
      state: "pending",
    };
    const prior = preceding.get(request.run_id);
    preceding.delete(request.run_id);
    if (!record.source && payload.can_correct === true) record.canCorrect = true;
    // A new proposal must refer to a specific refusal. Repeated tool and call
    // names alone do not establish a connection to an earlier request.
    if (!record.source && prior?.record.correction && prior.decided < request.sequence
      && prior.record.id === payload.corrected_from_approval_id && prior.record.id !== record.id
      && record.tool && prior.record.tool === record.tool) {
      record.revision = {
        approvalId: prior.record.id, instruction: prior.record.correction,
        previous: prior.record.arguments, partial: prior.record.partial || record.partial,
      };
    }
    const decision = interactions.find(event => event.run_id === request.run_id && event.sequence > request.sequence
      && event.type === "approval.decided" && event.payload.approval_id === record.id
      && (!event.payload.call_id || event.payload.call_id === payload.call_id)
      && (!event.payload.tool || event.payload.tool === record.tool)
      && ["approved", "denied"].includes(event.payload.decision));
    if (decision) {
      record.state = record.decision = decision.payload.decision;
      record.note = typeof decision.payload.note === "string" ? decision.payload.note : undefined;
      record.decidedAt = typeof decision.payload.decided_at === "string" ? decision.payload.decided_at : decision.timestamp;
      if (record.decision === "denied" && !record.source && typeof decision.payload.correction === "string"
        && decision.payload.correction.trim()) {
        record.correction = decision.payload.correction;
        preceding.set(request.run_id, { record, decided: decision.sequence });
      }
    }

    // A legacy receipt without an approval ID is usable only for a unique call.
    // Never let a second receipt overwrite the first or borrow a sibling's time.
    if (record.decision !== "denied" && typeof payload.call_id === "string" && payload.call_id) {
      const matches = interactions.filter(event => event.run_id === request.run_id && event.type === "tool.completed"
        && event.sequence > (decision ?? request).sequence && event.payload.call_id === payload.call_id
        && (!event.payload.tool || event.payload.tool === record.tool)
        && ["succeeded", "failed"].includes(event.payload.status));
      const exact = matches.filter(event => event.payload.approval_id === record.id);
      const unique = !required.some(other => other !== request && other.run_id === request.run_id && other.payload.call_id === payload.call_id);
      const receipts = !exact.length && unique ? matches.filter(event => event.payload.approval_id == null) : exact;
      if (receipts.length === 1) {
        record.state = receipts[0].payload.status;
        record.completedAt = receipts[0].timestamp;
      } else if (receipts.length > 1) record.state = "unavailable";
    }
    if (terminal && (record.state === "approved" || record.state === "pending")) record.state = "unavailable";
    return record;
  });
}

type CorrectionPointer = { run_id: string; approval_id: string; event_id: string };

export function correctionPointers(event: ExecutionEvent | undefined): CorrectionPointer[] {
  const refs = event?.payload.approval_corrections;
  if (event?.type !== "context.assembled" || !Array.isArray(refs)) return [];
  const seen = new Set<string>();
  return refs.slice(-6).filter(ref => {
    if (!ref || ![ref.run_id, ref.approval_id, ref.event_id].every(id => typeof id === "string" && id.trim())
      || event.run_id === ref.run_id || seen.has(ref.event_id)) return false;
    seen.add(ref.event_id);
    return true;
  });
}

/** A pointer is not a source of text. Resolve only an unambiguous, matching decision. */
export function correctionRecord(ref: CorrectionPointer, events: ExecutionEvent[]) {
  const pair = events.filter(e => e.run_id === ref.run_id && e.payload.approval_id === ref.approval_id
    && (e.type === "approval.required" || e.type === "approval.decided"));
  const request = pair.find(e => e.type === "approval.required");
  const decision = pair.find(e => e.type === "approval.decided" && e.id === ref.event_id);
  if (pair.length !== 2 || !request || !decision || decision.sequence <= request.sequence
    || [request, decision].some(e => e.payload.source || e.payload.task_id || e.payload.step_id || e.payload.attempt_id)
    || !request.payload.call_id || request.payload.call_id !== decision.payload.call_id
    || !request.payload.tool || request.payload.tool !== decision.payload.tool) return;
  const record = approvalRecords(events.filter(e => e.run_id === ref.run_id), "completed")
    .find(item => item.id === ref.approval_id);
  if (record?.canCorrect && record.correction && record.state === "denied") return record;
}

export function argumentFields(arguments_: Record<string, unknown>, labels?: Record<string, string>) {
  return Object.entries(arguments_).map(([key, value]) => ({
    label: typeof labels?.[key] === "string" ? labels[key] : key.replace(/[_-]+/g, " "),
    value: typeof value === "string" ? value : JSON.stringify(value) ?? "",
  }));
}

export type ActionField = {
  key: string;
  label: string;
  value?: string;
  before?: string;
  change?: "added" | "removed" | "changed";
};

export function actionFields(record: ApprovalRecord, locale: "en" | "zh"): ActionField[] {
  const labels = record.labels?.[locale]?.fields;
  const keys = Object.keys(record.arguments);
  const current: ActionField[] = argumentFields(record.arguments, labels).map((field, index) => ({ ...field, key: keys[index] }));
  if (!record.revision) return current;
  const { previous, partial } = record.revision;
  const oldKeys = Object.keys(previous);
  const old = new Map(argumentFields(previous).map((field, index) => [oldKeys[index], field]));
  for (const field of current) {
    const prior = old.get(field.key);
    if (!prior && !partial) field.change = "added";
    if (prior && !Object.is(previous[field.key], record.arguments[field.key])) {
      field.change = "changed";
      field.before = prior.value;
    }
    old.delete(field.key);
  }
  // A missing field in a filtered preview may still be present in the action.
  if (!partial) {
    for (const [key, field] of old) {
      current.push({ key, label: field.label, before: field.value, change: "removed" });
    }
  }
  return current;
}

export function approvalPreviewTitle(title: string, tool: string): string | undefined {
  const customTitle = title.trim();
  if (customTitle && !["Approve tool execution", "Approve extension action"].includes(customTitle)) return customTitle;
  const leaf = tool.trim().split(/[./]/).at(-1);
  const words = leaf?.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : undefined;
}

export function approvalParameterHint(partial: boolean | undefined, visibleCount: number, locale: "zh" | "en"): string | undefined {
  if (partial && visibleCount > 0) {
    return locale === "zh" ? "部分参数不可查看，请先核对操作范围。" : "Some parameters are hidden. Check the scope before allowing this action.";
  }
  if (partial) {
    return locale === "zh" ? "这条记录没有可查看的参数，请先核对操作范围。" : "No parameters are available in this record. Check the scope before allowing this action.";
  }
  if (partial === false && visibleCount === 0) {
    return locale === "zh" ? "此操作无需参数。" : "This action takes no parameters.";
  }
}
