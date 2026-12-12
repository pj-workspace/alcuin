import type { Task } from "@alcuin/contracts";
import { useLayoutEffect, useMemo, useRef } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { reviewMarkers, reviewSelection } from "../citations/citation-selection";
import { verifiedQuoteMarkers } from "../citations/quoted-sources";
import { questionDraftStore } from "../questions/question-draft";
import type { AnswerQuoteTarget } from "../reply-quote-context";
import type { StepResult } from "./task-result-model";

// Bind the destination to the question that opened the reader, even if the
// task advances to another identically worded question while it is open.
export function useStepAnswerQuote(task: Task, step: StepResult | undefined, inputId: string | undefined,
  onReturn: (inputId: string) => void, zh: boolean) {
  const input = inputId && task.status === "waiting_for_user"
    ? task.clarifications?.find(item => item.id === inputId && item.status === "pending"
      && item.step_id === task.current_step_id) : undefined;
  const current = input && task.plan.steps.find(item => item.id === input.step_id);
  const attempt = current?.attempts.at(-1);
  const sourceRun = current && step && step.ordinal < current.ordinal && attempt && input &&
    attempt.id === input.attempt_id && attempt.run_id === input.run_id ? step.runId : null;
  const { id: taskId, workspace_id: workspaceId, thread_id: threadId } = task;
  const active = useRef<AbortController | null>(null);
  const target = useMemo(() => {
    if (!input || !sourceRun) return null;
    const scope = { workspaceId, threadId, runId: input.run_id, inputId: input.id };
    const prompt = { id: input.id, taskId, question: input.question, options: input.options, state: "pending" as const };
    const draft = questionDraftStore.read(scope, prompt);
    const actions: AnswerQuoteTarget = {
      mode: draft.stepReference ? "replace" : "attach",
      threadId,
      async add(pointer, expected, signal) {
        const invalid = zh ? "无法核对这段原文，请重新选取。" : "Couldn’t verify this passage. Select it again.";
        const controller = active.current;
        if (!controller || pointer.run_id !== sourceRun || pointer.thread_id !== threadId || pointer.role !== "assistant") {
          throw new Error(invalid);
        }
        const request = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(12_000)]);
        const context = await alcuinApi.getMessageReferenceContext(pointer, request).catch(() => null);
        if (!context?.reference || request.aborted) throw new Error(zh ? "暂时无法读取原文，请重试。" : "Couldn’t load the passage. Try again.");
        const markers = verifiedQuoteMarkers(pointer, expected, context);
        const windowMarkers = reviewMarkers(context.reference, context);
        if (!markers || !windowMarkers) throw new Error(invalid);
        const selection = reviewSelection(context, windowMarkers, [], zh);
        if (selection.splitMarker || selection.splitNewline) throw new Error(invalid);
        const previous = questionDraftStore.read(scope, prompt);
        if (previous.stepReference !== draft.stepReference || !questionDraftStore.setStepReference(scope, prompt,
          { ...context.reference, citation_markers: markers })) {
          throw new Error(zh ? "请先返回提问，检查恢复的草稿。" : "Return to the question to check your draft first.");
        }
      },
      returnToAnswer() { onReturn(input.id); },
    };
    return actions;
  }, [input, sourceRun, taskId, workspaceId, threadId, zh, onReturn]);
  useLayoutEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    active.current = controller;
    return () => { controller.abort(); active.current = null; };
  }, [target]);
  return target;
}
