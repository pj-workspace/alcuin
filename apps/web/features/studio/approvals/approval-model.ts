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
  series?: ApprovalRecord[];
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

function identified(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

function standalone({ payload }: ExecutionEvent) {
  return !["source", "task_id", "step_id", "attempt_id"].some(key => key in payload);
}

// Tool receipts do not interrupt adjacency, but a different approval event does.
function approvalOrder(interactions: ExecutionEvent[]) {
  const next = new Map<ExecutionEvent, ExecutionEvent>();
  const ambiguous = new Set<string>();
  const runs = new Map<string, { ids: Set<string>; sequences: Set<number>; last?: ExecutionEvent }>();
  for (const event of interactions) {
    const { run_id, id, sequence } = event;
    let run = runs.get(run_id);
    if (!run) {
      run = { ids: new Set(), sequences: new Set() };
      runs.set(run_id, run);
    }
    if (!identified(id) || !Number.isSafeInteger(sequence) || run.ids.has(id) || run.sequences.has(sequence)) {
      ambiguous.add(run_id);
    }
    run.ids.add(id);
    run.sequences.add(sequence);
    if (event.type === "tool.completed") continue;
    if (run.last) next.set(run.last, event);
    run.last = event;
  }
  return { next, ambiguous };
}

function sameAction(request: ExecutionEvent, event: ExecutionEvent) {
  return standalone(event) && event.sequence > request.sequence
    && event.payload.call_id === request.payload.call_id && event.payload.tool === request.payload.tool;
}

/** A human decision and a tool outcome are independent receipts in the same Run. */
export function approvalRecords(events: ExecutionEvent[], runStatus: RunStatus | "submitting"): ApprovalRecord[] {
  // Token deltas dominate long streams. Only sort the interaction events.
  const interactions = events.filter(event => ["approval.required", "approval.decided", "tool.completed"].includes(event.type))
    .sort((a, b) => a.sequence - b.sequence);
  const required = interactions.filter(event => event.type === "approval.required");
  const terminal = ["completed", "failed", "cancelled", "cancel_requested"].includes(runStatus);
  const { next, ambiguous } = approvalOrder(interactions);
  const preceding = new Map<ExecutionEvent, { record: ApprovalRecord; verified: boolean; chain?: ApprovalRecord[] }>();
  const chains: ApprovalRecord[][] = [];
  const records: ApprovalRecord[] = [];
  for (const request of required) {
    const prior = preceding.get(request);
    if (!identified(request.payload.approval_id)) continue;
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
    if (standalone(request) && payload.can_correct === true) record.canCorrect = true;
    const related = interactions.filter(e => e.run_id === request.run_id && e.payload.approval_id === record.id);
    const decisions = related.filter(e => e.type === "approval.decided");
    const decision = decisions.find(event => event.sequence > request.sequence
      && (!event.payload.call_id || event.payload.call_id === payload.call_id)
      && (!event.payload.tool || event.payload.tool === record.tool)
      && ["approved", "denied"].includes(event.payload.decision));
    const distinct = standalone(request) && identified(request.run_id) && identified(record.tool) && identified(payload.call_id)
      && related.filter(e => e.type === "approval.required").length === 1;
    const receipts = related.filter(e => e.type === "tool.completed");
    const [receipt] = receipts;
    const following = decision && next.get(decision);
    const consistentReceipt = !receipts.length || (receipts.length === 1 && !!decision && sameAction(request, receipt)
      && receipt.sequence > decision.sequence && (!following || receipt.sequence < following.sequence)
      && (decision.payload.decision === "denied" ? receipt.payload.status === "denied"
        : ["succeeded", "failed"].includes(receipt.payload.status)));
    const verified = distinct && !ambiguous.has(request.run_id) && consistentReceipt && (decisions.length === 0
      ? !next.has(request)
      : decisions.length === 1 && !!decision && next.get(request) === decision && sameAction(request, decision)
        && !(decision.payload.decision === "approved" && "correction" in decision.payload));
    let chain: ApprovalRecord[] | undefined;
    if (verified && prior?.record.correction
      && prior.record.id === payload.corrected_from_approval_id && prior.record.tool === record.tool) {
      record.revision = {
        approvalId: prior.record.id, instruction: prior.record.correction,
        previous: prior.record.arguments, partial: prior.record.partial || record.partial,
      };
      // Older comparisons may lack a call or tool on the decision. Only fully
      // identified decisions can establish a history spanning several actions.
      if (prior.verified) {
        chain = prior.chain ?? [prior.record];
        if (!prior.chain) chains.push(chain);
        chain.push(record);
      }
    }
    if (decision) {
      record.state = record.decision = decision.payload.decision;
      record.note = typeof decision.payload.note === "string" ? decision.payload.note : undefined;
      record.decidedAt = typeof decision.payload.decided_at === "string" ? decision.payload.decided_at : decision.timestamp;
      if (record.decision === "denied" && !record.source && typeof decision.payload.correction === "string"
        && decision.payload.correction.trim()) {
        record.correction = decision.payload.correction;
        if (record.canCorrect && distinct && decisions.length === 1 && standalone(decision)
          && next.get(request) === decision && following?.type === "approval.required" && consistentReceipt
          && required.filter(e => e.run_id === request.run_id && e.payload.corrected_from_approval_id === record.id).length === 1) {
          preceding.set(following, { record, verified, chain });
        }
      }
    }

    if (payload.corrected_from_approval_id != null) {
      if (verified && record.decision === "approved" && receipt) {
        record.state = receipt.payload.status;
        record.completedAt = receipt.timestamp;
      } else if (record.state !== "denied" && (receipts.length || !verified)) record.state = "unavailable";
    } else if (record.decision !== "denied" && typeof payload.call_id === "string" && payload.call_id) {
      // A legacy receipt without an approval ID is usable only for a unique call outside a correction.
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
    records.push(record);
  }
  for (const chain of chains) {
    const series = chain.map(record => ({ ...record }));
    for (const record of chain) record.series = series;
  }
  return records;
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
  if (![ref.run_id, ref.approval_id, ref.event_id].every(identified) || pair.length !== 2 || !request || !decision
    || !identified(request.id) || request.id === decision.id
    || !Number.isSafeInteger(request.sequence) || !Number.isSafeInteger(decision.sequence)
    || !standalone(request) || !identified(request.payload.call_id) || !identified(request.payload.tool)
    || !sameAction(request, decision)) return;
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
