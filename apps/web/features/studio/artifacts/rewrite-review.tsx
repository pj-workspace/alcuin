"use client";

import type { ArtifactReferenceMessagePart } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";
import { Check, FilePenLine, FileText, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { useAttachmentDialog } from "../attachments/use-attachment-dialog";
import type { CanvasRewriteTarget } from "../citations/canvas-citation-position";
import { artifactDraftStore } from "./artifact-draft-store";
import { compareRewrite } from "./rewrite-diff";
import styles from "./rewrite-review.module.css";

export type OpenReviewDocument = (artifactId: string, target?: CanvasRewriteTarget, originRunId?: string) => void;

type Receipt = { artifact_id: string; applied_version: number };
type ReviewProps = {
  runId: string;
  reference: ArtifactReferenceMessagePart;
  replacement: string;
  workspaceId: string;
  threadId: string;
  onApplied: () => void;
  onOpenDocument?: OpenReviewDocument;
};
type Status = "checking" | "ready" | "applying" | "conflict" | "draft" | "ineligible" | "failed" | "checkFailed";

export function RewriteReview(props: ReviewProps) {
  return props.reference.selection && props.replacement.trim() ? <ReviewAction key={props.runId} {...props} /> : null;
}

function ReviewAction(props: ReviewProps) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const button = useRef<HTMLButtonElement>(null);
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [applying, setApplying] = useState(false);
  useEffect(() => {
    const node = button.current;
    if (!node) return;
    const controller = new AbortController();
    function read() {
      void alcuinApi.rewriteReceipt(props.runId, controller.signal).then(saved => {
        if (saved && !controller.signal.aborted) setReceipt(saved);
      }).catch(() => { /* Opening the review checks the receipt again. */ });
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); read(); }
    });
    observer.observe(node);
    return () => { observer.disconnect(); controller.abort(); };
  }, [props.runId]);

  const label = receipt ? (zh ? "查看已应用的修改" : "View applied change") : (zh ? "审阅修改" : "Review change");
  return <>
    <button ref={button} data-rewrite-review={props.runId} className={`button secondary ${styles.trigger}`} type="button" aria-haspopup="dialog" onClick={event => setTrigger(event.currentTarget)}>
      {receipt ? <Check size={15} /> : <FilePenLine size={15} />}{label}
    </button>
    {trigger && <ReviewDialog {...props} zh={zh} trigger={trigger} receipt={receipt} applying={applying} setApplying={setApplying} onReceipt={setReceipt} onClose={() => setTrigger(null)} />}
  </>;
}

function ReviewDialog({ runId, reference, workspaceId, threadId, onApplied, onOpenDocument, replacement, zh, trigger, receipt, applying, setApplying, onReceipt, onClose }: ReviewProps & {
  applying: boolean; setApplying: (value: boolean) => void;
  zh: boolean; trigger: HTMLButtonElement; receipt: Receipt | null; onReceipt: (receipt: Receipt) => void; onClose: () => void;
}) {
  const { dialog, closing, close, closeThen } = useAttachmentDialog(trigger, onClose);
  const title = useId();
  const [status, setStatus] = useState<Status>("checking");
  const [revision, setRevision] = useState(0);
  const [proposal, setProposal] = useState<string | null>(null);
  const range = reference.selection!;
  const original = reference.content.slice(range.start, range.end);
  const diff = useMemo(() => proposal === null ? null : compareRewrite(original, proposal), [original, proposal]);
  const busy = useRef(false);
  function openDocument() {
    const target = receipt && receipt.artifact_id === reference.artifact_id && proposal !== null ? {
      version: receipt.applied_version, start: range.start,
      end: range.start + proposal.length, text: proposal,
    } : undefined;
    closeThen(() => {
      flushSync(onClose);
      onOpenDocument?.(reference.artifact_id, target, runId);
    });
  }
  const hasDraft = useCallback(() => Boolean(artifactDraftStore.read({ workspaceId, threadId, artifactId: reference.artifact_id }).draft),
    [workspaceId, threadId, reference.artifact_id]);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    async function inspect() {
      setStatus("checking");
      try {
        const [saved, preview] = await Promise.all([
          alcuinApi.rewriteReceipt(runId, signal),
          alcuinApi.rewritePreview(runId, signal).catch(error => {
            if (error instanceof AlcuinApiError && error.status === 409) return null;
            throw error;
          }),
        ]);
        if (controller.signal.aborted) return;
        if (saved) onReceipt(saved);
        if (!preview) { setStatus("ineligible"); return; }
        if (preview.artifact_id !== reference.artifact_id || preview.source_version !== reference.version) {
          setStatus("conflict");
          return;
        }
        setProposal(preview.replacement);
        if (saved) { setStatus("ready"); return; }
        const current = await alcuinApi.getArtifact(reference.artifact_id, signal);
        if (controller.signal.aborted) return;
        if (current.thread_id !== threadId || current.workspace_id !== workspaceId || current.version !== reference.version) {
          setStatus("conflict");
        } else setStatus(hasDraft() ? "draft" : "ready");
      } catch { if (!controller.signal.aborted) setStatus("checkFailed"); }
    }
    void inspect();
    return () => controller.abort();
  }, [runId, reference.artifact_id, reference.version, threadId, workspaceId, revision, onReceipt, hasDraft]);

  async function apply() {
    if (busy.current || applying || receipt || proposal === null || proposal === original || (status !== "ready" && status !== "failed")) return;
    if (hasDraft()) { setStatus("draft"); return; }
    busy.current = true;
    setApplying(true);
    setStatus("applying");
    let saved: Receipt | null;
    try {
      saved = await alcuinApi.applyRewrite(runId, AbortSignal.timeout(15_000));
    } catch (error) {
      try {
        saved = await alcuinApi.rewriteReceipt(runId, AbortSignal.timeout(10_000));
      } catch {
        setApplying(false);
        busy.current = false;
        setStatus("checkFailed");
        return;
      }
      if (!saved) setStatus(error instanceof AlcuinApiError && error.status === 409 ? "conflict" : "failed");
    }
    setApplying(false);
    busy.current = false;
    if (saved) { onReceipt(saved); setStatus("ready"); onApplied(); }
  }

  const unchanged = proposal === original;
  const description = receipt && status === "checkFailed" ? (zh ? "已应用修改，暂时无法加载原文对照。" : "The change was applied. The comparison could not be loaded.")
    : receipt ? (zh ? "已更新画布中的选段" : "Passage updated in Canvas")
    : status === "ineligible" ? (zh ? "这条建议无法直接应用。可以在画布中手动编辑。" : "This suggestion cannot be applied directly. You can edit the document in Canvas.")
    : unchanged ? (zh ? "建议与所选原文相同，无需修改。" : "The suggestion matches the original passage. No changes to apply.")
    : status === "conflict" ? (zh ? "这段文字所在的文档有更新，请打开画布重新选段。" : "The document has changed. Select a passage in the latest version.")
    : status === "draft" ? (zh ? "此文档有未保存的草稿。请先处理画布中的草稿。" : "This document has an unsaved draft. Resolve the draft in Canvas first.")
    : status === "checkFailed" ? (zh ? "暂时无法确认应用状态。请重新检查。" : "Could not confirm whether the change was applied. Check again.")
    : status === "failed" ? (zh ? "修改未应用，可以重试。" : "The change was not applied. You can try again.")
    : status === "applying" ? (zh ? "正在更新画布中的选段…" : "Updating the passage in Canvas…")
    : status === "checking" ? (zh ? "正在读取原文和建议…" : "Loading the original and suggestion…") : status === "ready" ? (zh ? "仅更新所选段落。" : "Only the selected passage will change.") : "";
  return <dialog ref={dialog} className={styles.dialog} data-closing={closing} aria-labelledby={title}
    onCancel={event => { event.preventDefault(); close(); }}
    onClickCapture={event => { if (closing) event.stopPropagation(); }}
    onClick={event => { if (event.target === dialog.current) close(); }}>
    <header><div><small className={styles.documentName}><FileText size={14} aria-hidden />{reference.title}</small><h2 id={title}>{zh ? "审阅修改" : "Review change"}</h2></div>
      <button type="button" className="icon-button quiet" aria-label={zh ? "关闭" : "Close"} onClick={close}><X size={18} /></button>
    </header>
    <div className={styles.comparison}>
      <section><h3>{zh ? "所选原文" : "Original passage"}</h3><pre>{diff ? diff.original.map((run, index) => run.changed ? <del key={index}>{run.text}</del> : run.text) : original}</pre></section>
      <section><h3>{zh ? "建议修改" : "Suggested replacement"}</h3><pre aria-busy={proposal === null && status === "checking"}>{diff ? diff.suggested.map((run, index) => run.changed ? <ins key={index}>{run.text}</ins> : run.text) : proposal ?? (status === "ineligible" ? replacement : "…")}</pre></section>
    </div>
    <footer><p role="status" className={receipt ? styles.applied : undefined}>{receipt && status === "ready" && <Check size={16} aria-hidden />}{description}</p>
      {status !== "checkFailed" && (receipt || status === "ineligible" || status === "conflict" || status === "draft") && onOpenDocument ? <button type="button" disabled={status === "checking"} className="button secondary" onClick={openDocument}>{zh ? "在画布中查看" : "View in Canvas"}</button>
        : status === "checkFailed" ? <button type="button" className="button secondary" onClick={() => setRevision(value => value + 1)}>{zh ? "重新检查" : "Check again"}</button>
        : !receipt && !unchanged && status !== "ineligible" && <button type="button" className="button dark" disabled={applying || (status !== "ready" && status !== "failed")} onClick={() => void apply()}>
          {applying ? (zh ? "正在应用…" : "Applying…") : (zh ? "应用修改" : "Apply change")}
        </button>}
    </footer>
  </dialog>;
}
