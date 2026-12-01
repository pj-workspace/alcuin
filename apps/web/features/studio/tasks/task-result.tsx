"use client";

import { CheckCircle2, ChevronDown, FileOutput } from "lucide-react";
import { useId, useState } from "react";
import type { ExecutionEvent, Task } from "@alcuin/contracts";

import { MarkdownContent } from "@/shared/components/markdown-content";
import { useI18n } from "@/shared/lib/i18n";
import { CitationResponse } from "../citations/citation-response";
import { hasCitationReferences } from "../citations/citation-cache";
import { TaskDocumentList, type TaskDocumentListProps } from "./task-document-list";
import { taskCopy } from "./task-copy";
import { taskResultModel } from "./task-result-model";
import "./task-result-reading.css";

const noEvents: ExecutionEvent[] = [];

function StepMarkdown({ content, runId, hasSources = false }: { content: string; runId?: string | null; hasSources?: boolean }) {
  if (!hasSources && !hasCitationReferences(content)) return <MarkdownContent content={content} variant="artifact" />;
  return <CitationResponse key={runId ?? "unattributed"} content={content} events={noEvents} runId={runId}
    preloadSources={Boolean(runId)} variant="artifact" />;
}

function StepReading({ step }: { step: NonNullable<ReturnType<typeof taskResultModel>>["steps"][number] }) {
  const { locale } = useI18n();
  const [state, setState] = useState<"unread" | "open" | "closed">("unread");
  const open = state === "open";
  const id = useId();
  return <section className="task-result-step" data-expanded={open}>
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setState(open ? "closed" : "open")}>
      <span className="task-result-step-number">{locale === "zh" ? `第 ${step.ordinal + 1} 步` : `Step ${step.ordinal + 1}`}</span>
      <strong>{step.title}</strong><ChevronDown size={16} aria-hidden />
    </button>
    <div id={id} className="task-result-step-body" inert={!open} aria-hidden={!open}>
      <div>{state !== "unread" && <StepMarkdown content={step.content} runId={step.runId} hasSources={step.hasSources}/>}</div>
    </div>
  </section>;
}

export function TaskResult({ task, ...documentProps }: TaskDocumentListProps & { task: Task }) {
  const { locale } = useI18n();
  const copy = taskCopy(locale);
  const display = taskResultModel(task);
  if (!display) return <div className="task-result-empty"><FileOutput size={17}/><p>{copy.noResult}</p></div>;
  const { source } = display;
  const title = display.title && display.title !== "Task result" ? display.title : source?.title ?? copy.result;
  return <article className="task-result" data-completed={task.status === "completed" || undefined}>
    <header>
      <span>{task.status === "completed" ? <CheckCircle2 size={15}/> : <FileOutput size={15}/>}</span>
      <div>{title !== copy.result && <small>{copy.result}</small>}<h3 tabIndex={-1}>{title}</h3></div>
    </header>
    <TaskDocumentList {...documentProps} stepTitles={new Map(task.plan.steps.map(step => [step.id, step.title]))} />
    {display.contentType === "application/json" ? <pre>{display.content}</pre>
      : display.contentType === "text/plain" ? <p className="task-result-plain">{display.content}</p>
        : <StepMarkdown content={display.content} runId={source?.runId} hasSources={source?.hasSources}/>}
    {display.steps.length > 0 && <section className="task-result-history">
      <h4>{locale === "zh" ? "步骤结果" : "Step results"}</h4>
      {display.steps.map(step => <StepReading key={step.id} step={step}/>)}
    </section>}
  </article>;
}
