"use client";

import { ArrowUpRight, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { composerDrafts, type DraftCitation } from "../composer-draft-store";
import { matchesUpdate } from "../questions/answer-history";
import type { CitationSource } from "./citation-model";

export function AnswerSwitch({ latest, item, draftKey, disabled, onReplaced }: {
  latest: CitationSource; item: DraftCitation; draftKey: string; disabled: boolean; onReplaced(): void;
}) {
  const zh = useI18n().locale === "zh";
  const request = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<"idle" | "checking" | "failed">("idle");
  useEffect(() => () => request.current?.abort(), []);
  async function replace() {
    if (!latest.answerReference || request.current || disabled) return;
    const controller = new AbortController();
    request.current = controller;
    setStatus("checking");
    try {
      const snapshot = await alcuinApi.previewCitation(latest.answerReference.threadId,
        { run_id: latest.runId, event_id: latest.eventId }, controller.signal);
      if (controller.signal.aborted) return;
      if (matchesUpdate(snapshot, latest) && composerDrafts.replaceCitation(draftKey, item, snapshot)) {
        onReplaced();
        return;
      }
    } catch {
      // Keep the previously verified selection and offer another attempt.
    } finally {
      request.current = null;
    }
    if (!controller.signal.aborted) setStatus("failed");
  }
  const busy = status === "checking";
  const time = latest.answerReference?.answeredAt;
  return <div className="citation-answer-switch">
    <strong>{zh ? "最新回答" : "Latest answer"}</strong>
    {latest.answerReference?.truncated && <small>{zh ? "仅引用前 1200 字" : "First 1,200 characters only"}</small>}
    <p dir="auto">{latest.snippet}</p>
    {time && <time dateTime={time}>{new Date(time).toLocaleString(zh ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" })}</time>}
    <button type="button" onClick={replace} disabled={disabled || busy} aria-busy={busy}>
      {busy ? <RefreshCw size={14} aria-hidden/> : <ArrowUpRight size={15} aria-hidden/>}
      {busy ? (zh ? "正在核对…" : "Checking…") : (zh ? "改用最新回答" : "Use latest answer")}
    </button>
    {status === "failed" && <small role="alert">{zh ? "未能核对最新回答，已保留原选择。请重试。" : "Couldn't verify the update. Your selection is unchanged. Try again."}</small>}
  </div>;
}
