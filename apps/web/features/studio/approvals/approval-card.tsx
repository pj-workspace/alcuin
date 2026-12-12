"use client";

import { Check, ChevronDown, CircleAlert, CircleMinus, Clock3, LoaderCircle, MessageSquareText, PencilLine, ShieldCheck, X } from "lucide-react";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";

import { approvalDrafts, correctionDrafts, reasonLimit } from "./approval-draft";
import { ActionValue, ChangeSummary, CorrectionEditor } from "./approval-changes";
import { ApprovalReview, type ApprovalOrigin } from "./approval-review";
import { actionFields, approvalParameterHint, approvalPreviewTitle, type ApprovalDecision, type ApprovalRecord } from "./approval-model";
import { useI18n } from "@/shared/lib/i18n";
import { useResponseEditor } from "../request-draft-focus";

import "../questions/interaction-card.css";

export const approvalStateLabels = {
  pending: "Your confirmation is needed",
  approved: "Allowed · waiting for the result",
  denied: "You declined this action",
  succeeded: "Action completed",
  failed: "Action failed",
  unavailable: "This confirmation is closed",
} as const;

const stateIcons = {
  pending: ShieldCheck, approved: Clock3, denied: CircleMinus,
  succeeded: Check, failed: CircleAlert, unavailable: CircleMinus,
} as const;

const emptyNote = () => "";
const noSubscription = () => () => {};

export function ApprovalCard({ record, draftKey, busy, origin, onDecision }: {
  record: ApprovalRecord;
  draftKey: string | null;
  busy: boolean;
  origin?: ApprovalOrigin;
  onDecision: (decision: ApprovalDecision, note?: string, correction?: string) => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const pending = record.state === "pending";
  const [localNote, setLocalNote] = useState("");
  const savedNote = useSyncExternalStore(pending && draftKey ? approvalDrafts.subscribe : noSubscription,
    () => pending ? approvalDrafts.read(draftKey) : "", emptyNote);
  const note = draftKey ? savedNote : localNote;
  const [correcting, setCorrecting] = useState(false);
  const [localCorrection, setLocalCorrection] = useState("");
  const savedCorrection = useSyncExternalStore(pending && draftKey ? correctionDrafts.subscribe : noSubscription,
    () => pending ? correctionDrafts.read(draftKey) : "", emptyNote);
  const correction = draftKey ? savedCorrection : localCorrection;
  const changeToggle = useRef<HTMLButtonElement>(null);
  const [editorRequested, setReasonOpen] = useState<boolean>();
  const reasonOpen = editorRequested ?? Boolean(note);
  useEffect(() => {
    if (!pending) {
      approvalDrafts.clear(draftKey);
      correctionDrafts.clear(draftKey);
    }
  }, [pending, draftKey]);
  const reasonToggle = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (editorRequested) noteRef.current?.focus();
  }, [editorRequested]);
  const [submitting, setSubmitting] = useState<ApprovalDecision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingRef = useRef<HTMLElement | null>(null);
  const focusReceipt = useRef(false);
  const cardRef = useRef<HTMLElement>(null);
  useResponseEditor(cardRef, pending ? draftKey : null, field => {
    if (!pending || busy || submitting) return "skip";
    if (field === "correction" && record.canCorrect && correction.trim()) {
      if (!correcting) setCorrecting(true);
      return "open";
    }
    if (field === "reason" && note.trim()) {
      if (correcting) setCorrecting(false);
      if (!reasonOpen) setReasonOpen(true);
      return "open";
    }
    return "skip";
  });
  const [disclosure, setDisclosure] = useState<{ pending: boolean; open: boolean }>();
  const detailsOpen = disclosure?.pending === pending ? disclosure.open : pending;
  useEffect(() => {
    // Keep keyboard users at the receipt when the clicked button disappears.
    // Loading an older receipt must not steal focus from the conversation.
    if (pending || !focusReceipt.current) return;
    focusReceipt.current = false;
    if (document.activeElement === document.body || cardRef.current?.contains(document.activeElement)) {
      headingRef.current?.focus({ preventScroll: true });
    }
  }, [pending]);
  const labels = record.labels?.[locale];
  const actionTitle = labels?.title || approvalPreviewTitle(record.title, record.tool);
  const fields = actionFields(record, locale);
  const parameterHint = pending ? approvalParameterHint(record.partial, fields.length, locale) : undefined;
  const description = record.description && ![
    `${record.tool} can change an external system.`,
    `The declarative UI requested ${record.tool}.`,
  ].includes(record.description) ? record.description : null;
  const showDetails = Boolean(description || fields.length);
  const reasonLabel = reasonOpen ? (locale === "zh" ? "收起原因" : "Hide reason")
    : note.trim() ? (locale === "zh" ? "编辑原因" : "Edit reason") : (locale === "zh" ? "添加原因" : "Add a reason");
  const hint = pending
    ? parameterHint ?? (record.source === "task" || record.revision ? null : t("This action can change an external system. Review it before allowing it."))
    : record.state === "unavailable" ? t("No confirmed result is available. Check the target before retrying.")
      : record.decision === "approved" ? t("You allowed this action once.")
        : record.correction ? t("You declined this action") : null;
  const submit = async (decision: ApprovalDecision, instruction?: string) => {
    if (busy || submitting) return;
    if (correcting && (!instruction?.trim() || decision !== "denied" || !record.canCorrect)) return;
    focusReceipt.current = true;
    setSubmitting(decision);
    setError(null);
    try {
      await onDecision(decision, note.trim() || undefined, instruction?.trim());
      approvalDrafts.clear(draftKey);
      correctionDrafts.clear(draftKey);
    } catch (cause) {
      focusReceipt.current = false;
      if (instruction && cause instanceof Error && "status" in cause && cause.status === 422) {
        setError(locale === "zh" ? "请检查调整要求和原因，移除密码或密钥后重试。" : "Check your request and reason. Remove any passwords or keys and try again.");
      } else setError(cause instanceof Error ? cause.message : t("Unable to record your decision. Try again."));
    } finally {
      setSubmitting(null);
    }
  };
  const date = record.decidedAt ? new Date(record.decidedAt) : null;
  const dateLabel = date && Number.isFinite(date.getTime()) ? date.toLocaleString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : null;
  const StateIcon = record.correction ? PencilLine : stateIcons[record.state];
  const heading = record.correction ? t("Change requested") : pending && record.revision
    ? t("Review the new proposal") : t(approvalStateLabels[record.state]);
  return (
    <section ref={cardRef} className="action-confirmation interaction-card" data-approval-id={record.id} data-state={record.state} aria-labelledby={`${id}-title`} aria-busy={Boolean(submitting)}>
      <div className="action-confirmation-heading interaction-heading">
        <StateIcon size={18} aria-hidden />
        <div>
          <div className="action-confirmation-top">
            <strong id={`${id}-title`} ref={headingRef} tabIndex={-1} role="status" aria-describedby={actionTitle ? `${id}-action` : undefined}>{heading}</strong>
            <ApprovalReview record={record} origin={origin} />
          </div>
          {actionTitle && <p className="action-confirmation-title" id={`${id}-action`}>{actionTitle}</p>}
          {hint && <p>{hint}</p>}
          {pending && record.revision && <ChangeSummary revision={record.revision} fields={fields} />}
          {dateLabel && <time dateTime={record.decidedAt}>{dateLabel}</time>}
        </div>
      </div>
      {showDetails && <>
        <button type="button" className="action-details-toggle" aria-expanded={detailsOpen} aria-controls={`${id}-details`} onClick={() => setDisclosure({ pending, open: !detailsOpen })}>
          <span>{t("Action details")}</span><ChevronDown size={15} aria-hidden />
        </button>
        <div id={`${id}-details`} className="action-details-motion" data-open={detailsOpen} inert={!detailsOpen}>
          <div className="action-details-inner">
            {description && <p>{description}</p>}
            <dl className="action-fields">
              {fields.map(field => <div key={field.key} data-change={field.change}><dt>{field.label}</dt><dd><ActionValue field={field} /></dd></div>)}
            </dl>
          </div>
        </div>
      </>}
      {record.note && <blockquote className="action-decision-note"><span>{t("Your reason")}</span><p>{record.note}</p></blockquote>}
      {record.correction && <blockquote className="action-decision-note action-correction"><span>{t("Your change request")}</span><p dir="auto">{record.correction}</p></blockquote>}
      {pending && <div className="action-confirmation-form">
        {correcting && record.canCorrect ? <CorrectionEditor value={correction} hasNote={Boolean(note.trim())}
          disabled={busy || Boolean(submitting)} sending={Boolean(submitting)} error={error}
          onChange={text => {
            if (draftKey) correctionDrafts.write(draftKey, text);
            else setLocalCorrection(text);
          }}
          onBack={() => {
            setCorrecting(false);
            setError(null);
            requestAnimationFrame(() => changeToggle.current?.focus());
          }}
          onSend={() => void submit("denied", correction)} /> : <>
          {record.canCorrect && <button ref={changeToggle} type="button" className="task-reason-toggle change-request-toggle"
            disabled={busy || Boolean(submitting)} onClick={() => { setError(null); setCorrecting(true); }}>
            <PencilLine size={14} aria-hidden />{t(correction.trim() ? "Edit change request" : "Request changes")}
          </button>}
          <button ref={reasonToggle} type="button" className="task-reason-toggle" aria-expanded={reasonOpen}
            aria-controls={`${id}-reason`} onClick={() => setReasonOpen(!reasonOpen)}>
            <MessageSquareText size={14} aria-hidden />{reasonLabel}
          </button>
          <div id={`${id}-reason`} className="action-reason-editor" hidden={!reasonOpen}>
            <label htmlFor={`${id}-note`}>{t("Reason (optional)")}</label>
            <textarea data-response-field="reason" ref={noteRef} id={`${id}-note`} value={note} onChange={(event) => {
              // Keep the restored editor open when the user erases its last character.
              setReasonOpen(true);
              if (draftKey) approvalDrafts.write(draftKey, event.currentTarget.value);
              else setLocalNote(event.currentTarget.value);
            }} maxLength={reasonLimit} rows={2} onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
              event.preventDefault();
              event.stopPropagation();
              setReasonOpen(false);
              reasonToggle.current?.focus();
            }} disabled={busy || Boolean(submitting)} aria-describedby={`${id}-hint`} />
            <small id={`${id}-hint`}>{t("Saved with this decision only. Refreshing clears drafts. Do not enter passwords.")}</small>
          </div>
          {record.canCorrect && correction.trim() && <small className="unsent-change">
            {locale === "zh" ? "调整要求尚未发送。以下决定仍针对原操作。" : "Your edit is unsent. The buttons below apply to the original action."}
          </small>}
          {error && <p className="action-confirmation-error" role="alert">{error}</p>}
          <div className="action-confirmation-actions">
            <button type="button" className="button secondary" disabled={busy || Boolean(submitting)} onClick={() => void submit("denied")}>
              {submitting === "denied" ? <LoaderCircle size={14} className="action-saving" aria-hidden /> : <X size={14} aria-hidden />}{t("Do not allow")}
            </button>
            <button type="button" className="button dark" disabled={busy || Boolean(submitting)} onClick={() => void submit("approved")}>
              {submitting === "approved" ? <LoaderCircle size={14} className="action-saving" aria-hidden /> : <Check size={14} aria-hidden />}{t("Allow once")}
            </button>
          </div>
        </>}
      </div>}
    </section>
  );
}
