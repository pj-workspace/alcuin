"use client";

import { ArrowUpLeft, CheckCircle2, ChevronDown, FileOutput, LoaderCircle, MessageSquarePlus, RotateCw } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ExecutionEvent, Task, ThreadReply } from "@alcuin/contracts";

import { MarkdownContent } from "@/shared/components/markdown-content";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { CitationResponse } from "../citations/citation-response";
import { hasCitationReferences } from "../citations/citation-cache";
import { ReplyQuoteAction } from "../reply-quote-action";
import { replyQuoteLimit } from "../reply-quote-picker";
import { ReplySelectionShortcut } from "../reply-selection-shortcut";
import { TaskDocumentList, type TaskDocumentListProps } from "./task-document-list";
import { guidanceForTask } from "./task-guidance";
import { taskCopy } from "./task-copy";
import { availableStepReplies, guidanceMatchesReply, matchesStepReply, resultDecisionGroups, taskResultModel, type StepResult } from "./task-result-model";
import { ResultDecisions } from "./task-result-decisions";
import decisionStyles from "./task-result-decisions.module.css";
import { quotedResultStep, resultQuoteSelection, type ResultQuoteLanding } from "./task-result-quote";
import { ResultQuoteLocation } from "./task-result-quote-landing";
import "./task-result-reading.css";

const noEvents: ExecutionEvent[] = [];
const copyReply = (text: string) => navigator.clipboard.writeText(text);

function StepMarkdown({ content, runId, hasSources = false }: { content: string; runId?: string | null; hasSources?: boolean }) {
  if (!hasSources && !hasCitationReferences(content)) return <MarkdownContent content={content} variant="artifact" />;
  return <CitationResponse key={runId ?? "unattributed"} content={content} events={noEvents} runId={runId}
    preloadSources={Boolean(runId)} variant="step" />;
}

type ReadingProps = {
  task: Task;
  step: StepResult;
  text?: string;
  quoteLanding?: ResultQuoteLanding | null;
  onLoaded: (reply: ThreadReply) => void;
  onBack?: () => void;
  fromGuidance?: boolean;
  primary?: boolean;
};

function StepInstructions({ task, step, fromGuidance }: Pick<ReadingProps, "task" | "step" | "fromGuidance">) {
  const zh = useI18n().locale === "zh";
  const [open, setOpen] = useState(Boolean(fromGuidance));
  const id = useId();
  const notes = guidanceForTask(task).filter(item => guidanceMatchesReply(task.id, item, step));
  if (!notes.length) return null;
  return <div className="task-result-notes" data-expanded={open}>
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      <MessageSquarePlus size={15} aria-hidden />
      {zh ? "这一步收到的补充" : "Guidance for this step"} · {notes.length}
      <ChevronDown size={15} aria-hidden />
    </button>
    <div className="task-result-step-body" id={id} inert={!open} aria-hidden={!open}>
      <div>{notes.map(note => <p dir="auto" key={note.id}>{note.message}</p>)}</div>
    </div>
  </div>;
}

function StepReply({ task, step, text, onLoaded, quoteLanding, onBack, primary, fromGuidance }: ReadingProps) {
  const zh = useI18n().locale === "zh";
  const [failed, setFailed] = useState(false);
  const { runId, completedReply, messageId, content } = step;
  const selection = useMemo(() => quoteLanding && text
    ? resultQuoteSelection(text, quoteLanding.part, replyQuoteLimit) : undefined, [quoteLanding, text]);
  const load = completedReply && step.needsFullText && !text && !failed;
  useEffect(() => {
    if (!load || !runId) return;
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
    // Effects can be disposed before the first paint. Only the live reader fetches.
    queueMicrotask(() => {
      if (request.signal.aborted) return;
      void alcuinApi.getThreadReply(task.thread_id, runId, signal).then(reply => {
        if (request.signal.aborted) return;
        if (matchesStepReply({ runId, completedReply, messageId, content }, task.thread_id, reply)) onLoaded(reply);
        else setFailed(true);
      }, () => { if (!request.signal.aborted) setFailed(true); });
    });
    return () => request.abort();
  }, [load, runId, task.thread_id, completedReply, messageId, content, onLoaded]);

  if (!runId || !step.completedReply) return <StepMarkdown content={step.content} runId={runId} hasSources={step.hasSources} />;
  const stepName = (zh ? `第 ${step.ordinal + 1} 步` : `Step ${step.ordinal + 1}`) + " · " + step.title;
  return <div className="task-result-reply" data-step-reply={runId} tabIndex={-1} role="group" aria-label={stepName}
    onKeyDown={event => {
      if (onBack && event.key === "Escape" && !event.defaultPrevented && event.currentTarget === event.target) {
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }
    }}>
    {onBack && <div className={decisionStyles.returnRow}>
      <button type="button" className={decisionStyles.back} data-back-to-decision={fromGuidance ? undefined : ""} onClick={onBack}>
        <ArrowUpLeft size={15} aria-hidden />{fromGuidance ? (zh ? "返回补充记录" : "Back to guidance") : (zh ? "返回记录" : "Back to record")}
      </button>
      {primary && <span title={stepName}>{fromGuidance ? (zh ? `第 ${step.ordinal + 1} 步` : `Step ${step.ordinal + 1}`) : stepName}</span>}
    </div>}
    {fromGuidance && <h3 dir="auto">{step.title}</h3>}
    <StepInstructions task={task} step={step} fromGuidance={fromGuidance} />
    {selection && text && <ResultQuoteLocation selection={selection} text={text} />}
    {text ? <CitationResponse content={text} events={noEvents} runId={runId} variant="step" withSourcePositions
      preloadSources={step.hasSources || hasCitationReferences(text)} onCopy={copyReply}
      extraAction={<ReplyQuoteAction threadId={task.thread_id} runId={runId} text={text} taskStep={stepName}
        defaultRange={selection?.range} />} />
      : <>
        <div role="status" className="task-reply-loading">
          {failed ? <>
            {content ? (zh ? "暂时只能显示摘要" : "Only the preview is available")
              : (zh ? "暂时无法核对这一步的回复。" : "Couldn’t verify this reply.")}
            <button type="button" onClick={() => setFailed(false)}>
              <RotateCw size={14} aria-hidden />{zh ? "重试加载全文" : "Retry full reply"}
            </button>
          </> : <><LoaderCircle size={15} aria-hidden />{zh ? "正在读取完整回复…" : "Loading full reply…"}</>}
        </div>
        {content && <StepMarkdown content={content} runId={runId} hasSources={step.hasSources} />}
      </>}
  </div>;
}

function StepReading({ expanded, onToggle, ...props }: ReadingProps & { expanded?: boolean; onToggle(): void }) {
  const { step } = props;
  const { locale } = useI18n();
  const open = expanded === true;
  const id = useId();
  return <section className="task-result-step" data-expanded={open} data-from-decision={Boolean(props.onBack) || undefined}>
    <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle}>
      <span className="task-result-step-number">{locale === "zh" ? `第 ${step.ordinal + 1} 步` : `Step ${step.ordinal + 1}`}</span>
      <strong>{step.title}</strong><ChevronDown size={16} aria-hidden />
    </button>
    <div id={id} className="task-result-step-body" inert={!open} aria-hidden={!open}>
      <div>{expanded !== undefined && <StepReply {...props} />}</div>
    </div>
  </section>;
}

type TaskResultProps = { task: Task } & (
  | (TaskDocumentListProps & { quoteLanding?: never; reviewing?: never; fromGuidance?: { id: string; onBack: () => void } })
  | { quoteLanding: ResultQuoteLanding; fromGuidance?: never; reviewing?: never }
  | { reviewing: StepResult; quoteLanding?: never; fromGuidance?: never }
);

function scrollToRecord(target: Element, inset: number) {
  const panel = target.closest(".task-canvas-body");
  if (!panel) return;
  const offset = Math.max(0, Math.min(inset, panel.clientHeight - target.clientHeight));
  const delta = target.getBoundingClientRect().top - panel.getBoundingClientRect().top - offset;
  const animate = Math.abs(delta) < 2 * panel.clientHeight && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  panel.scrollTo({ top: panel.scrollTop + delta, behavior: animate ? "smooth" : "instant" });
}

export function TaskResult(props: TaskResultProps) {
  const { task, quoteLanding, reviewing } = props;
  const { locale } = useI18n();
  const copy = taskCopy(locale);
  const surface = useRef<HTMLElement>(null);
  const guidanceId = props.fromGuidance?.id;
  const display = useMemo(() => {
    if (reviewing || guidanceId) {
      const item = guidanceForTask(task).find(note => note.id === guidanceId);
      const source = reviewing ?? (item && availableStepReplies(task).find(reply => guidanceMatchesReply(task.id, item, reply)));
      return source ? { source, title: source.title, steps: [], content: source.content, contentType: "text/markdown" } : null;
    }
    const model = taskResultModel(task);
    if (!model || !quoteLanding) return model;
    const source = quotedResultStep(task.thread_id, [model.source, ...model.steps], quoteLanding);
    return source ? { ...model, source, title: source.title, steps: [] } : null;
  }, [task, quoteLanding, guidanceId, reviewing]);
  const groups = useMemo(() => display ? resultDecisionGroups(task, [display.source, ...display.steps], locale) : [], [display, task, locale]);
  const [expanded, setExpanded] = useState(() => new Map<string, boolean>());
  const [visit, setVisit] = useState<{ step: StepResult; trigger: HTMLButtonElement; inset: number } | null>(null);
  useLayoutEffect(() => {
    if (guidanceId) surface.current?.querySelector<HTMLElement>("[data-step-reply]")?.focus({ preventScroll: true });
  }, [guidanceId]);
  useLayoutEffect(() => {
    if (!visit?.step.runId) return;
    const reply = surface.current?.querySelector<HTMLElement>(`[data-step-reply="${CSS.escape(visit.step.runId)}"]`);
    if (!reply) return;
    reply.focus({ preventScroll: true });
    scrollToRecord(reply.closest(".task-result-step") ?? reply, 10);
  }, [visit]);
  function viewReply(step: StepResult, trigger: HTMLButtonElement) {
    setExpanded(current => new Map(current).set(step.id, true));
    const panel = trigger.closest(".task-canvas-body");
    const inset = trigger.getBoundingClientRect().top - (panel?.getBoundingClientRect().top ?? 0);
    setVisit({ step, trigger, inset });
  }
  function returnToRecord() {
    setVisit(null);
    if (!visit?.trigger.isConnected) return;
    visit.trigger.focus({ preventScroll: true });
    scrollToRecord(visit.trigger, visit.inset);
  }
  const [loaded, setLoaded] = useState(() => new Map<string, ThreadReply>());
  const onLoaded = useCallback((reply: ThreadReply) => {
    setLoaded(current => new Map(current).set(reply.run_id, reply));
  }, []);
  const replies = useMemo(() => {
    const texts = new Map<string, string>();
    if (display) for (const step of [display.source, ...display.steps]) {
      if (!step?.completedReply || !step.runId) continue;
      const reply = loaded.get(step.runId);
      if (!step.needsFullText) texts.set(step.runId, step.content);
      else if (reply && matchesStepReply(step, task.thread_id, reply)) texts.set(step.runId, reply.text);
    }
    return texts;
  }, [display, loaded, task.thread_id]);
  if (props.fromGuidance && !display?.source) return <div className="task-result-quote-status" role="status">
    {locale === "zh" ? "无法核对这条补充对应的回复。" : "This reply could not be verified."}
    <button type="button" className={decisionStyles.back} onClick={props.fromGuidance.onBack}>
      <ArrowUpLeft size={15} aria-hidden />{locale === "zh" ? "返回补充记录" : "Back to guidance"}
    </button>
  </div>;
  if (quoteLanding && !display) return <div className="task-result-quote-status" role="status">
    {locale === "zh" ? "无法确认引用对应的步骤结果。" : "The quoted step result could not be verified."}
  </div>;
  if (!display) return <div className="task-result-empty"><FileOutput size={17}/><p>{copy.noResult}</p></div>;
  const { source } = display;
  const title = display.title && display.title !== "Task result" ? display.title : source?.title ?? copy.result;
  const reading = (step: StepResult) => ({
    task, step, text: step.runId ? replies.get(step.runId) : undefined, onLoaded,
    onBack: visit?.step.id === step.id && visit.step.runId === step.runId ? returnToRecord : undefined,
  });
  if (props.fromGuidance && source) return <article ref={surface} className="task-result" data-guidance-reader="">
    <StepReply key={source.id} {...reading(source)} primary fromGuidance onBack={props.fromGuidance.onBack} />
    <ReplySelectionShortcut timelineRef={surface} stepReplies={replies} />
  </article>;
  return <article ref={surface} className="task-result" data-completed={!reviewing && task.status === "completed" || undefined}>
    <header>
      <span>{reviewing || task.status === "completed" ? <CheckCircle2 size={15}/> : <FileOutput size={15}/>}</span>
      <div>{(reviewing || quoteLanding || title !== copy.result) && <small>{reviewing ? copy.completed : copy.result}
        {source?.completedReply && (locale === "zh" ? ` · 第 ${source.ordinal + 1} 步` : ` · Step ${source.ordinal + 1}`)}
      </small>}<h3 tabIndex={-1}>{title}</h3></div>
    </header>
    <ResultDecisions groups={groups} onView={reviewing ? undefined : viewReply} onClose={() => setVisit(null)} />
    {!props.quoteLanding && !props.reviewing && <TaskDocumentList {...props} stepTitles={new Map(task.plan.steps.map(step => [step.id, step.title]))} />}
    {source ? <StepReply key={source.id} {...reading(source)} primary quoteLanding={quoteLanding} />
      : display.contentType === "application/json" ? <pre>{display.content}</pre>
        : display.contentType === "text/plain" ? <p className="task-result-plain">{display.content}</p>
          : <StepMarkdown content={display.content} />}
    {display.steps.length > 0 && <section className="task-result-history">
      <h4>{locale === "zh" ? "步骤结果" : "Step results"}</h4>
      {display.steps.map(step => <StepReading key={step.id} {...reading(step)} expanded={expanded.get(step.id)}
        onToggle={() => {
          if (visit?.step.id === step.id) setVisit(null);
          setExpanded(current => new Map(current).set(step.id, !current.get(step.id)));
        }} />)}
    </section>}
    <ReplySelectionShortcut timelineRef={surface} stepReplies={replies} />
  </article>;
}
