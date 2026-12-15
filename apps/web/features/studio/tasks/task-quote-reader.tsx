"use client";

import type { MessageReferencePart, Task, TaskStepOrigin } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";
import { ArrowLeft, LoaderCircle, RotateCw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import type { ConversationTurn } from "../thread-session-reducer";
import { taskResultModel } from "./task-result-model";
import type { QuoteReturn } from "./task-quote-context";
import { createTaskQuoteTurnSelector, indexTaskQuoteSources } from "./task-quote-sources";
import { TaskResult } from "./task-result";
import styles from "./task-quote-reader.module.css";

type Visit = {
  id: number;
  workspaceId: string;
  origin: TaskStepOrigin;
  part: MessageReferencePart;
  back: QuoteReturn;
};

export function useTaskQuoteReader(workspaceId: string, threadId: string | null, turns: ConversationTurn[], task: Task | null, onOpen: () => void) {
  const [visit, setVisit] = useState<Visit | null>(null);
  const sequence = useRef(0);
  const selectQuotes = useMemo(() => createTaskQuoteTurnSelector(), []);
  const quoteTurns = selectQuotes(turns);
  const focus = useRef<QuoteReturn | null>(null);
  const active = visit?.workspaceId === workspaceId && visit.part.thread_id === threadId ? visit : null;
  useLayoutEffect(() => {
    setVisit(null);
    focus.current = null;
  }, [workspaceId, threadId]);
  useLayoutEffect(() => {
    const back = focus.current;
    if (active || !back) return;
    focus.current = null;
    const target = back.trigger;
    if (!target.isConnected || target.closest("[inert]")) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: back.kind === "source" ? "center" : "nearest", inline: "nearest", behavior: "instant" });
    if (back.kind === "source") back.reopen?.();
  }, [active]);
  const context = useMemo(() => {
    if (!threadId) return null;
    const origins = new Map<string, TaskStepOrigin>();
    for (const turn of quoteTurns) {
      if (turn.taskStep && turn.runId) {
        origins.set(turn.runId, turn.taskStep);
      }
    }
    // Task events can settle before the thread has refreshed its saved messages.
    if (task?.thread_id === threadId && task.workspace_id === workspaceId && task.status === "completed") {
      const result = taskResultModel(task);
      if (result) for (const step of [result.source, ...result.steps]) {
        if (!step?.completedReply || !step.runId || origins.has(step.runId)) continue;
        origins.set(step.runId, { task_id: task.id, step_id: step.id, ordinal: step.ordinal, title: step.title });
      }
    }
    const sources = indexTaskQuoteSources(threadId, quoteTurns);
    if (!origins.size && !sources.size) return null;
    return {
      threadId, origins, sources,
      view(part: MessageReferencePart, back: QuoteReturn) {
        const origin = origins.get(part.run_id);
        if (!origin || part.thread_id !== threadId || part.role !== "assistant") return;
        setVisit({ id: ++sequence.current, workspaceId, origin, part, back });
        onOpen();
      },
    };
  }, [threadId, workspaceId, quoteTurns, task, onOpen]);
  const close = useCallback((restore = true) => {
    focus.current = restore ? active?.back ?? null : null;
    setVisit(null);
  }, [active]);
  return { context, active, close };
}

type Result = Task | "loading" | "unavailable" | "error";

export function TaskQuoteReader({ visit, currentTask, onBack }: {
  visit: Visit; currentTask: Task | null; onBack(): void;
}) {
  const { origin, part, workspaceId } = visit;
  const zh = useI18n().locale === "zh";
  const back = useRef<HTMLButtonElement>(null);
  const [result, setResult] = useState<Result>(() =>
    currentTask?.id === origin.task_id && currentTask.status === "completed" ? currentTask : "loading");
  const landing = useMemo(() => ({ part, stepId: origin.step_id }), [part, origin.step_id]);
  useLayoutEffect(() => { back.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    if (result !== "loading") return;
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
    queueMicrotask(() => {
      if (request.signal.aborted) return;
      void alcuinApi.getTask(origin.task_id, signal).then(task => {
        if (!request.signal.aborted) setResult(task);
      }, error => {
        if (!request.signal.aborted) setResult(error instanceof AlcuinApiError && [403, 404].includes(error.status)
          ? "unavailable" : "error");
      });
    });
    return () => request.abort();
  }, [result, origin.task_id]);
  const verified = typeof result !== "string" && result.workspace_id === workspaceId &&
    result.thread_id === part.thread_id && result.id === origin.task_id && result.status === "completed" &&
    result.plan.steps.some(step => step.id === origin.step_id && step.ordinal === origin.ordinal && step.task_id === result.id);
  return <section data-task-quote-reader className={`task-canvas ${styles.reader}`}
    aria-label={zh ? "引用所在步骤" : "Quoted step"}
    onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)
        || document.querySelector("dialog:modal, .citation-preview")) return;
      event.preventDefault();
      onBack();
    }}>
    <div className={styles.toolbar}>
      <button type="button" ref={back} onClick={onBack}>
        <ArrowLeft size={16} aria-hidden />{visit.back.kind === "source"
          ? (zh ? "返回来源" : "Back to source")
          : (zh ? "返回引用" : "Back to quote")}
      </button>
      {verified && <span title={result.goal}>{result.goal}</span>}
    </div>
    <div className="task-canvas-body">
      {verified ? <TaskResult task={result} quoteLanding={landing} />
        : <div role="status" className={styles.status}>
          {result === "loading" ? <><LoaderCircle size={16} aria-hidden />{zh ? "正在读取原步骤…" : "Opening step…"}</>
            : result === "error" ? <>
              {zh ? "暂时无法读取这一步。" : "Couldn’t load this step."}
              <button type="button" onClick={() => { back.current?.focus(); setResult("loading"); }}>
                <RotateCw size={15} aria-hidden />{zh ? "重试" : "Retry"}
              </button>
            </> : (zh ? "无法核对这一步，请返回引用查看原消息。" : "Couldn’t verify this step. Return to the quote to open the original message.")}
        </div>}
    </div>
  </section>;
}
