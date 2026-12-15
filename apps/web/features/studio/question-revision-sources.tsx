"use client";

import type { CitationReferencePointer, ExecutionEvent, MessageReferencePointer } from "@alcuin/contracts";
import { Check, ChevronDown, Plus } from "lucide-react";
import { useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { AnswerHistoryContext } from "./questions/answer-history-context";
import { answerTitle, type AnswerHistory } from "./questions/answer-history";
import { loadRunCitations } from "./citations/citation-access";
import { collectCitationSources, isHumanAnswerCitation, isInternalCitationUrl, savedAnswer } from "./citations/citation-model";
import { composerDrafts, messagePointer, messagePointerKey, sameCitation } from "./composer-draft-store";
import type { ConversationTurn } from "./thread-session-reducer";
import styles from "./question-revision-sources.module.css";

type Candidate = { title: string; excerpt: string } & (
  { kind: "message"; pointer: MessageReferencePointer } | { kind: "citation"; pointer: CitationReferencePointer }
);

function keyFor(item: Candidate) {
  return item.kind === "message" ? messagePointerKey(item.pointer) : JSON.stringify([item.pointer.run_id, item.pointer.event_id]);
}

function sourceOptions(turn: ConversationTurn, history: ExecutionEvent[], threadId: string | null, zh: boolean, answers: AnswerHistory) {
  const fallback = zh ? "来源" : "Source";
  const options = new Map<string, Candidate>();
  function add(item: Candidate) {
    const key = keyFor(item);
    if (!options.has(key)) options.set(key, item);
  }
  for (const part of turn.messageReferences ?? []) {
    add({ kind: "message", pointer: messagePointer(part), title: part.thread_title, excerpt: part.excerpt });
  }
  for (const part of turn.citationReferences ?? []) {
    // Only offer answers the user explicitly included in this question.
    if (isHumanAnswerCitation(part.metadata, part.locator)) {
      const answer = savedAnswer(part, threadId);
      if (answer) add({ kind: "citation", pointer: { run_id: part.run_id, event_id: part.event_id },
        title: answerTitle(answer, answers, zh) + " · " + answer.question, excerpt: part.snippet });
      continue;
    }
    const title = [part.metadata.filename, part.label, part.source].find((s): s is string => typeof s === "string" && !!s.trim() && !isInternalCitationUrl(s));
    add({ kind: "citation", pointer: { run_id: part.run_id, event_id: part.event_id }, title: title ?? fallback, excerpt: part.snippet });
  }
  const events = [...turn.events, ...history];
  const payloads = new Map(events.map(event => [event.id, event.payload]));
  for (const source of collectCitationSources(events)) {
    if (!source.snippet || source.kind === "other" || source.kind === "human_answer") continue;
    const title = source.title && !isInternalCitationUrl(source.title) ? source.title : fallback;
    if (source.messageReference) {
      add({ kind: "message", pointer: source.messageReference, title, excerpt: source.snippet });
    } else {
      const payload = payloads.get(source.eventId);
      const pointer = typeof payload?.source_run_id === "string" && typeof payload.source_event_id === "string"
        ? { run_id: payload.source_run_id, event_id: payload.source_event_id }
        : { run_id: source.runId, event_id: source.eventId };
      add({ kind: "citation", pointer, title, excerpt: source.snippet });
    }
  }
  return [...options.values()];
}

export function QuestionRevisionSources({ turn, threadId, draftKey, disabled }: {
  turn: ConversationTurn; threadId: string | null; draftKey: string; disabled: boolean;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const [expanded, setExpanded] = useState(false);
  const [history, setHistory] = useState<ExecutionEvent[]>([]);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [limit, setLimit] = useState("");
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const runId = turn.runId;
  const needsHistory = !turn.events.some(event => event.type === "citation.created");
  useEffect(() => {
    if (!runId || !needsHistory) return;
    let active = true;
    void loadRunCitations(runId).then(events => { if (active) { setHistory(events); setHistoryFailed(false); } },
      () => { if (active) setHistoryFailed(true); });
    return () => { active = false; };
  }, [runId, needsHistory, attempt]);
  const answers = useContext(AnswerHistoryContext);
  const options = useMemo(() => sourceOptions(turn, history, threadId, zh, answers), [turn, history, threadId, zh, answers]);
  const read = () => composerDrafts.read(draftKey);
  const draft = useSyncExternalStore(composerDrafts.subscribe, read, read);
  if ((!options.length && !historyFailed) || !runId || draft.questionRevision?.runId !== runId) return null;

  function toggle(item: Candidate) {
    const current = read();
    if (disabled || current.questionRevision?.runId !== runId) return;
    setLimit("");
    if (item.kind === "message") {
      const row = current.messages.find(r => messagePointerKey(r.pointer) === messagePointerKey(item.pointer));
      if (row) composerDrafts.removeMessages(draftKey, [row]);
      else if (!composerDrafts.addMessages(draftKey, [item.pointer])) setLimit(zh ? "最多可选 4 个消息片段，请先移除一个。" : "Remove an excerpt before adding a fifth.");
    } else {
      const row = current.citations.find(r => sameCitation(r.pointer, item.pointer));
      if (row) composerDrafts.removeCitations(draftKey, [row]);
      else if (!composerDrafts.addCitation(draftKey, item.pointer)) setLimit(zh ? "最多可选 4 个来源，请先移除一个。" : "Remove a source before adding a fifth.");
    }
  }

  return <div className={styles.sources} onKeyDown={event => {
    if (expanded && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setExpanded(false);
      trigger.current?.focus({ preventScroll: true });
    }
  }}>
    <button ref={trigger} className={styles.trigger} type="button" aria-expanded={expanded} aria-controls={id}
      disabled={disabled} onClick={() => setExpanded(!expanded)}>
      {zh ? "沿用原引用" : "Reuse sources"}<ChevronDown size={14} aria-hidden="true"/>
    </button>
    <div id={id} inert={!expanded} aria-hidden={!expanded} data-open={expanded} className={styles.disclosure}>
      <div className={styles.panel}>
      {options.map(item => {
        const selected = item.kind === "citation" ? draft.citations.some(r => sameCitation(r.pointer, item.pointer))
          : draft.messages.some(r => messagePointerKey(r.pointer) === messagePointerKey(item.pointer));
        return <button key={keyFor(item)} type="button" className={styles.row} disabled={disabled}
          aria-pressed={selected} onClick={() => toggle(item)}>
          {selected ? <Check size={15} aria-hidden="true"/> : <Plus size={15} aria-hidden="true"/>}
          <span><strong>{item.title}</strong><small>{item.excerpt}</small></span>
        </button>;
      })}
      {historyFailed && <button type="button" className={styles.trigger} disabled={disabled} onClick={() => {
        setAttempt(n => n + 1);
      }}>{zh ? "重试加载原回复来源" : "Retry loading reply sources"}</button>}
      {limit && <small role="alert">{limit}</small>}
      </div>
    </div>
  </div>;
}
