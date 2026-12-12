"use client";

import { Check, ChevronDown, CircleAlert, CircleMinus, Clock3, LoaderCircle, MessageSquareText, ShieldCheck, X } from "lucide-react";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";

import { approvalDrafts, reasonLimit } from "./approval-draft";
import { ApprovalReview, type ApprovalOrigin } from "./approval-review";
import { approvalParameterHint, approvalPreviewTitle, argumentFields, type ApprovalDecision, type ApprovalRecord } from "./approval-model";
import { useI18n } from "@/shared/lib/i18n";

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
  onDecision: (decision: ApprovalDecision, note?: string) => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const pending = record.state === "pending";
  const [localNote, setLocalNote] = useState("");
  const savedNote = useSyncExternalStore(pending && draftKey ? approvalDrafts.subscribe : noSubscription,
    () => pending ? approvalDrafts.read(draftKey) : "", emptyNote);
  const note = draftKey ? savedNote : localNote;
  const [editorRequested, setReasonOpen] = useState<boolean>();
  const reasonOpen = editorRequested ?? Boolean(note);
  useEffect(() => {
    if (!pending) approvalDrafts.clear(draftKey);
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
  const fields = argumentFields(record.arguments, labels?.fields);
  const parameterHint = pending ? approvalParameterHint(record.partial, fields.length, locale) : undefined;
  const description = record.description && ![
    `${record.tool} can change an external system.`,
    `The declarative UI requested ${record.tool}.`,
  ].includes(record.description) ? record.description : null;
  const showDetails = Boolean(description || fields.length);
  const reasonLabel = reasonOpen ? (locale === "zh" ? "收起原因" : "Hide reason")
    : note.trim() ? (locale === "zh" ? "编辑原因" : "Edit reason") : (locale === "zh" ? "添加原因" : "Add a reason");
  const submit = async (decision: ApprovalDecision) => {
    if (busy || submitting) return;
    focusReceipt.current = true;
    setSubmitting(decision);
    setError(null);
    try {
      await onDecision(decision, note.trim() || undefined);
      approvalDrafts.clear(draftKey);
    } catch (cause) {
      focusReceipt.current = false;
      setError(cause instanceof Error ? cause.message : t("Unable to record your decision. Try again."));
    } finally {
      setSubmitting(null);
    }
  };
  const date = record.decidedAt ? new Date(record.decidedAt) : null;
  const dateLabel = date && Number.isFinite(date.getTime()) ? date.toLocaleString(locale === "zh" ? "zh-CN" : "en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : null;
  const StateIcon = stateIcons[record.state];
  return (
    <section ref={cardRef} className="action-confirmation interaction-card" data-approval-id={record.id} data-state={record.state} aria-labelledby={`${id}-title`} aria-busy={Boolean(submitting)}>
      <div className="action-confirmation-heading interaction-heading">
        <StateIcon size={18} aria-hidden />
        <div>
          <div className="action-confirmation-top">
            <strong id={`${id}-title`} ref={headingRef} tabIndex={-1} role="status" aria-describedby={actionTitle ? `${id}-action` : undefined}>{t(approvalStateLabels[record.state])}</strong>
            <ApprovalReview record={record} origin={origin} />
          </div>
          {actionTitle && <p className="action-confirmation-title" id={`${id}-action`}>{actionTitle}</p>}
          <p>{pending ? parameterHint ?? (record.source === "task" ? null : t("This action can change an external system. Review it before allowing it.")) : record.state === "unavailable" ? t("No confirmed result is available. Check the target before retrying.") : record.decision === "approved" ? t("You allowed this action once.") : null}</p>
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
              {fields.map((field, index) => <div key={index}><dt>{field.label}</dt><dd dir="auto">{field.value}</dd></div>)}
            </dl>
          </div>
        </div>
      </>}
      {record.note && <blockquote className="action-decision-note"><span>{t("Your reason")}</span><p>{record.note}</p></blockquote>}
      {pending && <div className="action-confirmation-form">
        <button ref={reasonToggle} type="button" className="task-reason-toggle" aria-expanded={reasonOpen}
          aria-controls={`${id}-reason`} onClick={() => setReasonOpen(!reasonOpen)}>
          <MessageSquareText size={14} aria-hidden />{reasonLabel}
        </button>
        <div id={`${id}-reason`} className="action-reason-editor" hidden={!reasonOpen}>
          <label htmlFor={`${id}-note`}>{t("Reason (optional)")}</label>
          <textarea ref={noteRef} id={`${id}-note`} value={note} onChange={(event) => {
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
          <small id={`${id}-hint`}>{t("Saved with your decision. Refreshing clears unsent reasons. Do not enter passwords.")}</small>
        </div>
        {error && <p className="action-confirmation-error" role="alert">{error}</p>}
        <div className="action-confirmation-actions">
          <button type="button" className="button secondary" disabled={busy || Boolean(submitting)} onClick={() => void submit("denied")}>
            {submitting === "denied" ? <LoaderCircle size={14} className="action-saving" aria-hidden /> : <X size={14} aria-hidden />}{t("Do not allow")}
          </button>
          <button type="button" className="button dark" disabled={busy || Boolean(submitting)} onClick={() => void submit("approved")}>
            {submitting === "approved" ? <LoaderCircle size={14} className="action-saving" aria-hidden /> : <Check size={14} aria-hidden />}{t("Allow once")}
          </button>
        </div>
      </div>}
    </section>
  );
}
