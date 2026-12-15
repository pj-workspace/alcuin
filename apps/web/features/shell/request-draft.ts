"use client";

import type { PendingRequestItem } from "@alcuin/contracts";
import { useCallback, useSyncExternalStore } from "react";
import { approvalDrafts, correctionDrafts } from "@/features/studio/approvals/approval-draft";
import { responseDraftKey } from "@/features/studio/shared/response-draft-key";
import { questionDraftStore } from "@/features/studio/questions/question-draft";
import { prepareResponseFocus, type ResponseField } from "@/features/studio/request-draft-focus";
import { requestHref } from "./request-trip";

export function requestDraft(workspaceId: string, item: PendingRequestItem): ResponseField | "both" | null {
  const { thread_id: threadId, run_id: runId, request_id: inputId } = item;
  if (item.kind === "question") {
    return questionDraftStore.hasDraft({ workspaceId, threadId, runId, inputId }) ? "answer" : null;
  }
  const key = responseDraftKey(workspaceId, threadId, runId, inputId);
  const reason = approvalDrafts.hasDraft(key);
  const change = !item.task_id && correctionDrafts.hasDraft(key);
  if (change) return reason ? "both" : "correction";
  return reason ? "reason" : null;
}

export function useRequestDraft(workspaceId: string, item: PendingRequestItem) {
  const { thread_id: threadId, run_id: runId, request_id: inputId, kind } = item;
  const subscribe = useCallback((notify: () => void) => {
    if (kind === "question") return questionDraftStore.subscribe({ workspaceId, threadId, runId, inputId }, notify);
    const reason = approvalDrafts.subscribe(notify);
    const change = correctionDrafts.subscribe(notify);
    return () => { reason(); change(); };
  }, [kind, workspaceId, threadId, runId, inputId]);
  return useSyncExternalStore(subscribe, () => requestDraft(workspaceId, item), () => null);
}

export function resumeLabel(field: ResponseField, zh: boolean) {
  if (field === "answer") return zh ? "继续回答" : "Resume answer";
  if (field === "reason") return zh ? "继续写原因" : "Resume reason";
  return zh ? "继续写修改要求" : "Resume edit";
}

export function visitRequest(event: { preventDefault(): void }, workspaceId: string,
  item: PendingRequestItem, field?: ResponseField) {
  const href = requestHref(item);
  prepareResponseFocus(href, responseDraftKey(workspaceId, item.thread_id, item.run_id, item.request_id), field);
  if (window.location.pathname + window.location.search === href) {
    event.preventDefault();
    window.dispatchEvent(new Event("alcuin:reveal-request"));
  }
}
