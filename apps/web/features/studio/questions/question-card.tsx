"use client";

import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowRight, Check, CircleMinus, MessageCircleQuestion, PencilLine } from "lucide-react";
import { useI18n } from "@/shared/lib/i18n";
import type { MessageReferencePart, RunStatus } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";
import { AnswerPassage } from "./answer-passage";
import { EarlierReplyQuote } from "./earlier-reply-quote";
import { AnswerReplyReceipt } from "./answer-reply-receipt";
import { EMPTY_QUESTION_DRAFT, questionDraftStore, validQuestionDraftScope, type QuestionDraftScope } from "./question-draft";
import type { QuestionRecord } from "./question-model";
import type { CitationSource } from "../citations/citation-model";
import { AnswerActions } from "./answer-update";
import { answerTitle } from "./answer-history";
import { AnswerHistoryContext } from "./answer-history-context";
import { useResponseEditor } from "../request-draft-focus";
import { responseDraftKey } from "../shared/response-draft-key";

import "./interaction-card.css";

type QuestionCardProps = {
  record: QuestionRecord;
  source?: CitationSource;
  draftScope?: { workspaceId: string; threadId: string | null; runId: string } | null;
  runStatus?: RunStatus | "submitting";
  onAnswer: (answer: string, skip: boolean, reference?: MessageReferencePart) => Promise<void>;
  stepReference?: MessageReferencePart | null;
  stepLabel?: (part: MessageReferencePart) => string | undefined;
};

const serverDraft = () => EMPTY_QUESTION_DRAFT;
const unsubscribeNothing = () => {};
export function QuestionCard(props: QuestionCardProps) {
  const { workspaceId, threadId, runId } = props.draftScope ?? {};
  const inputId = props.record.id;
  const scope = useMemo<QuestionDraftScope | null>(() => {
    if (!workspaceId || !threadId || !runId) return null;
    const candidate = { workspaceId, threadId, runId, inputId };
    return validQuestionDraftScope(candidate) ? candidate : null;
  }, [workspaceId, threadId, runId, inputId]);
  return <QuestionCardBody key={JSON.stringify([workspaceId, threadId, runId, inputId])} {...props} scope={scope} />;
}

function QuestionCardBody({ record, scope, runStatus, onAnswer, source, stepReference, stepLabel }: QuestionCardProps & { scope: QuestionDraftScope | null }) {
  const { t, locale } = useI18n();
  const history = useContext(AnswerHistoryContext);
  const id = useId();
  const root = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const answerField = useRef<HTMLTextAreaElement>(null);
  const focusAfterRetry = useRef(false);
  const lock = useRef(false);
  const focusReceipt = useRef(false);
  const [localAnswer, setLocalAnswer] = useState("");
  const [edited, setEdited] = useState(false);
  const subscribe = useCallback((listener: () => void) =>
    scope ? questionDraftStore.subscribe(scope, listener) : unsubscribeNothing, [scope]);
  const pending = record.state === "pending";
  const draft = useSyncExternalStore(subscribe, () => scope && pending ? questionDraftStore.read(scope, record) : EMPTY_QUESTION_DRAFT, serverDraft);
  const answer = scope ? draft.answer : localAnswer;
  const [editorRequested, setEditorRequested] = useState(false);
  const hasOptions = record.options.length > 0;
  const showEditor = !hasOptions || editorRequested || draft.persistence === "unavailable" ||
    Boolean(answer && !record.options.includes(answer));
  useEffect(() => {
    if (!editorRequested || draft.restoring) return;
    // The editor is disabled while decrypting. Return focus once it can
    // accept input, unless the user has already moved elsewhere.
    if (focusAfterRetry.current) {
      focusAfterRetry.current = false;
      const active = document.activeElement;
      if (active && active !== document.body && !root.current?.contains(active)) return;
    }
    answerField.current?.focus({ preventScroll: true });
  }, [editorRequested, draft.restoring]);
  const restored = Boolean(scope && answer && !edited);
  const editAnswer = (value: string, source: "typed" | "option") => {
    setEdited(true);
    if (source === "typed") setEditorRequested(true);
    if (scope) questionDraftStore.write(scope, record, value, source);
    else setLocalAnswer(value);
  };
  useEffect(() => {
    if (scope && (record.state === "answered" || record.state === "skipped" ||
      runStatus === "completed" || runStatus === "failed" || runStatus === "cancelled")) {
      questionDraftStore.clear(scope);
    }
  }, [scope, record.state, runStatus]);
  const [busy, setBusy] = useState(false);
  useResponseEditor(root, pending && scope ? responseDraftKey(scope.workspaceId, scope.threadId, scope.runId, scope.inputId) : null, field => {
    if (field !== "answer" || busy || !pending) return "skip";
    if (draft.restoring) return "wait";
    if (!draft.answer.trim() && !draft.passage) return "skip";
    if (!showEditor) setEditorRequested(true);
    return "open";
  });
  const disabled = busy || Boolean(draft.restoring);
  const part = pending ? draft.passage : stepReference;
  const [failure, setFailure] = useState<{ message: string; quote?: MessageReferencePart } | null>(null);
  const error = failure && (!failure.quote || failure.quote === part) ? failure.message : null;
  useEffect(() => {
    if (!focusReceipt.current || (record.state !== "answered" && record.state !== "skipped")) return;
    focusReceipt.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || root.current?.contains(active)) {
      heading.current?.focus({ preventScroll: true });
    }
  }, [record.state]);
  const submit = async (skip: boolean) => {
    if (!pending || disabled || lock.current || (!skip && !answer.trim())) return;
    lock.current = true;
    focusReceipt.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await onAnswer(skip ? "" : answer.trim(), skip, skip ? undefined : part ?? undefined);
      if (scope) questionDraftStore.clear(scope, draft.revision);
    } catch (cause) {
      focusReceipt.current = false;
      if (!skip && part && cause instanceof AlcuinApiError && [404, 409, 422].includes(cause.status)) {
        setFailure({ quote: part, message: locale === "zh" ? "无法核对这段引用。请重新选择或移除引用后再提交。"
          : "Couldn’t verify this quote. Select the passage again or remove it before answering." });
      } else setFailure({ message: cause instanceof Error ? cause.message : t("Unable to save your answer. Try again.") });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const date = record.answeredAt ? new Date(record.answeredAt) : null;
  return (
    <section className="agent-question interaction-card" ref={root} data-question-id={record.id} data-state={record.state} aria-labelledby={`${id}-heading`} aria-busy={busy}>
      <div className="agent-question-heading interaction-heading">
        {record.state === "answered" ? <Check size={17} aria-hidden /> : pending ? <MessageCircleQuestion size={17} aria-hidden /> : <CircleMinus size={17} aria-hidden />}
        <h3 id={`${id}-heading`} ref={heading} tabIndex={-1}>{source?.answerReference
          ? answerTitle(source.answerReference, history, locale === "zh")
          : t(pending ? "A question for you" : record.state === "answered" ? "Your answer" : record.state === "skipped" ? "Continued without an answer" : "This question is closed")}</h3>
        {date && Number.isFinite(date.getTime()) && <time dateTime={record.answeredAt}>{date.toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", { hour: "2-digit", minute: "2-digit" })}</time>}
      </div>
      <p className="agent-question-prompt" id={`${id}-prompt`} tabIndex={-1}>{record.question}</p>
      {pending ? <form onSubmit={(event) => { event.preventDefault(); void submit(false); }}>
        {hasOptions && <fieldset disabled={disabled} className="agent-question-options" aria-describedby={`${id}-options-hint`}><legend className="visually-hidden">{t("Suggested answers")}</legend>
          {record.options.map((option) => <label key={option} data-selected={answer === option}>
            <input type="radio" name={`${id}-option`} value={option} checked={answer === option} onChange={() => editAnswer(option, "option")} />
            <span className="interaction-choice-mark" aria-hidden="true">{answer === option && <Check size={11} strokeWidth={3} />}</span><span>{option}</span>
          </label>)}
        </fieldset>}
        {hasOptions && <span id={`${id}-options-hint`} className="visually-hidden">{t("Choose a suggestion to fill in the answer. You can edit it before sending.")}</span>}
        {part && scope && <AnswerPassage part={part} question={record.taskId ? undefined : scope} stepLabel={stepLabel?.(part)} disabled={disabled} onRemove={() => {
          if (questionDraftStore.setPassage(scope, record, null)) {
            setFailure(null);
            (answerField.current ?? root.current?.querySelector<HTMLElement>(".question-edit-answer"))?.focus({ preventScroll: true });
          }
        }} />}
        <div className="question-answer-tools">
          {hasOptions && !showEditor && <button type="button" className="question-edit-answer" disabled={disabled}
            onClick={() => setEditorRequested(true)}>
            <PencilLine size={14} aria-hidden />{locale === "zh" ? "补充说明" : "Add details"}
          </button>}
          {scope && !record.taskId && <EarlierReplyQuote scope={scope} record={record} part={part}
            disabled={disabled || draft.persistence === "unavailable"} onPick={next => {
              if (lock.current || questionDraftStore.read(scope, record).passage !== draft.passage ||
                !questionDraftStore.setPassage(scope, record, next)) return false;
              setFailure(null);
              return true;
            }} />}
        </div>
        {showEditor && <>
          <label className="agent-question-answer-label" htmlFor={`${id}-answer`}>{t("Your answer or additional details")}</label>
          <textarea data-response-field="answer" ref={answerField} id={`${id}-answer`} rows={2} maxLength={4000} value={answer} aria-keyshortcuts="Control+Enter Meta+Enter" onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey ||
              event.nativeEvent.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            if (!event.repeat) event.currentTarget.form?.requestSubmit();
          }} onChange={(event) => editAnswer(event.target.value, "typed")} disabled={disabled} aria-describedby={`${id}-prompt ${id}-hint`} />
          <small id={`${id}-hint`}>{t("Do not enter passwords or API keys.")}{answer && (!scope || draft.persistence === "memory") && <> {t("This draft is only available until you refresh or close this page.")}</>}</small>
        </>}
        {scope && draft.persistence === "unavailable" && <div className="agent-question-recovery">
          <span role="status">{t("Couldn’t restore your draft. You can enter a new answer.")}</span>
          <button type="button" className="button secondary" disabled={busy} onClick={() => {
            focusAfterRetry.current = true;
            setEditorRequested(true);
            questionDraftStore.retry(scope, record);
          }}>{t("Retry recovery")}</button>
        </div>}
        {restored && <p role="status" className="agent-question-restored">{t("Unsent answer restored. You can keep editing.")}</p>}
        {error && <p role="alert" className="action-confirmation-error">{error}</p>}
        <div className="agent-question-actions">
          <button className="button secondary" type="button" disabled={disabled} onClick={() => void submit(true)}>{t("Skip and let AI continue")}</button>
          <button className="button dark" type="submit" title={locale === "zh" ? "Ctrl / ⌘ + Enter 提交回答" : "Submit with Ctrl / ⌘ + Enter"} disabled={disabled || !answer.trim()}>{t(busy ? "Saving answer…" : "Answer and continue")}{!busy && <ArrowRight size={14} aria-hidden />}</button>
        </div>
      </form> : record.state === "answered" ? <>
        <blockquote className="agent-question-receipt" dir="auto">{record.answer}</blockquote>
        {part && <AnswerPassage part={part} stepLabel={stepLabel?.(part)} />}
        {scope && record.hasReplyReference && !record.taskId && <AnswerReplyReceipt scope={scope} />}
        {source && record.answer && <AnswerActions source={source} original={record.answer}
          editable={!record.taskId && runStatus === "completed"} />}
      </> : null}
    </section>
  );
}
