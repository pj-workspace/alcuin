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
    const decision = interactions.find(event => event.run_id === request.run_id && event.sequence > request.sequence
      && event.type === "approval.decided" && event.payload.approval_id === record.id
      && (!event.payload.call_id || event.payload.call_id === payload.call_id)
      && (!event.payload.tool || event.payload.tool === record.tool)
      && ["approved", "denied"].includes(event.payload.decision));
    if (decision) {
      record.state = record.decision = decision.payload.decision;
      record.note = typeof decision.payload.note === "string" ? decision.payload.note : undefined;
      record.decidedAt = typeof decision.payload.decided_at === "string" ? decision.payload.decided_at : decision.timestamp;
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

export function argumentFields(arguments_: Record<string, unknown>, labels?: Record<string, string>) {
  return Object.entries(arguments_).map(([key, value]) => ({
    label: typeof labels?.[key] === "string" ? labels[key] : key.replace(/[_-]+/g, " "),
    value: typeof value === "string" ? value : JSON.stringify(value) ?? "",
  }));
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
