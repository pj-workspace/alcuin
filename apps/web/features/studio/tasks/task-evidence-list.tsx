"use client";

import { ChevronRight, ExternalLink, FileText, Flag, Hammer, Link2, MessageCircleQuestion, StickyNote } from "lucide-react";
import { useState } from "react";
import type { CitationReferencePointer, Task, TaskClarification, TaskEvidence } from "@alcuin/contracts";

import { useI18n } from "@/shared/lib/i18n";
import { CitationOriginDialog } from "../citations/citation-origin";
import { taskCitationPointer } from "./task-citation-pointer";
import { taskCopy } from "./task-copy";

export function TaskEvidenceList({
  task,
  evidence,
  empty = true,
  clarifications,
  onOpenClarification,
}: {
  task: Task;
  evidence: TaskEvidence[];
  clarifications?: readonly TaskClarification[];
  onOpenClarification?: (inputId: string, stepId: string) => void;
  empty?: boolean;
}) {
  const { locale } = useI18n();
  const copy = taskCopy(locale);

  if (evidence.length === 0) {
    return empty ? <p className="task-evidence-empty">{copy.noEvidence}</p> : null;
  }

  const priority = (item: TaskEvidence) => {
    if (item.kind === "citation" || (item.kind === "tool_result" && clarifications?.some(input => input.id === item.resource_id && input.step_id === item.step_id))) return 0;
    return item.kind === "tool_result" ? 2 : 1;
  };
  return (
    <ol className="task-evidence-list" aria-label={copy.evidence}>
      {[...evidence].sort((left, right) => priority(left) - priority(right)).map((item) => {
        const pointer = taskCitationPointer(task, item);
        if (pointer) return <CitationEvidence key={JSON.stringify([task.thread_id, item.id, pointer])} item={item} pointer={pointer} threadId={task.thread_id} />;
        const input = item.kind === "tool_result" && clarifications?.find(candidate => candidate.id === item.resource_id && candidate.step_id === item.step_id);
        if (input && onOpenClarification) {
          return <li className="task-question-source" data-resource-id={item.resource_id} key={item.id}>
            <button type="button" className="task-evidence-open" onClick={() => onOpenClarification(input.id, input.step_id)}>
              <MessageCircleQuestion size={16} aria-hidden />
              <span className="task-evidence-copy"><strong>{input.question}</strong>
                <span>{input.status === "skipped" ? (locale === "zh" ? "已跳过" : "Skipped") : input.answer}</span>
              </span>
              <ChevronRight size={16} aria-hidden />
            </button>
          </li>;
        }
        const href = safeHref(item.source_uri);
        return (
          <li className="task-evidence-item" data-kind={item.kind} data-resource-id={item.resource_id} key={item.id}>
            <span className="task-evidence-icon"><EvidenceIcon kind={item.kind} /></span>
            <span className="task-evidence-copy">
              <strong>{item.label}</strong>
              {item.summary && <span>{item.summary}</span>}
            </span>
            {href && (
              <a href={href} target="_blank" rel="noreferrer" aria-label={`${copy.source}: ${item.label}`}>
                <ExternalLink size={13} />
              </a>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function CitationEvidence({ item, pointer, threadId }: { item: TaskEvidence; pointer: CitationReferencePointer; threadId: string }) {
  const { locale } = useI18n();
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const action = locale === "zh" ? "查看检索记录" : "View retrieval record";
  return <li data-kind="citation" data-resource-id={item.resource_id}>
    <button type="button" className="task-evidence-open" aria-haspopup="dialog" aria-expanded={Boolean(trigger)}
      aria-label={`${action} · ${item.label}`} onClick={event => setTrigger(event.currentTarget)}>
      <Link2 size={16} aria-hidden />
      <span className="task-evidence-copy"><strong>{item.label}</strong>{item.summary && <span>{item.summary}</span>}</span>
      <ChevronRight size={16} aria-hidden />
    </button>
    {trigger && <CitationOriginDialog threadId={threadId} pointer={pointer} direct trigger={trigger} onClose={() => setTrigger(null)} />}
  </li>;
}

function EvidenceIcon({ kind }: { kind: string }) {
  if (kind === "citation") return <Link2 size={13} />;
  if (kind === "tool_result") return <Hammer size={13} />;
  if (kind === "artifact") return <FileText size={13} />;
  if (kind === "checkpoint") return <Flag size={13} />;
  return <StickyNote size={13} />;
}

function safeHref(locator?: string | null): string | null {
  if (!locator) return null;
  try {
    const url = new URL(locator);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}
