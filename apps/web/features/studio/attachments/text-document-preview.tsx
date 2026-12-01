"use client";

import { Download, Eye, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { alcuinApi } from "@/shared/lib/api";
import { useAttachmentDialog } from "./use-attachment-dialog";
import motion from "./attachment-dialog-motion.module.css";
import { useI18n } from "@/shared/lib/i18n";
import { readTextPreview } from "./text-preview-model";
import styles from "./attachment-preview.module.css";

export function saveAttachment(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_500);
}

type PreviewProps = { id: string; name: string };

export function TextDocumentPreview({ id, name }: PreviewProps) {
  const { t } = useI18n();
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const label = t("Preview {name}", { name });
  return <>
    <button className={styles.icon} type="button" aria-label={label} title={label} onClick={(event) => setTrigger(event.currentTarget)}><Eye size={16} /></button>
    {trigger && createPortal(<TextDocumentPreviewDialog key={id} id={id} name={name} trigger={trigger} onClose={() => setTrigger(null)} />, document.body)}
  </>;
}

type Result = { state: "loading" | "failed" } | { state: "ready"; blob: Blob; text: string; truncated: boolean };

export function TextDocumentPreviewDialog({ id, name, trigger, onClose }: PreviewProps & { trigger: HTMLButtonElement; onClose: () => void }) {
  const { t, locale } = useI18n();
  const { dialog, closing, close: dismiss } = useAttachmentDialog(trigger, onClose);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result>({ state: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const { blob, truncated } = await alcuinApi.getTextAttachmentPreview(id, controller.signal);
        if (controller.signal.aborted) return;
        const preview = await readTextPreview(blob, truncated);
        if (!controller.signal.aborted) setResult({ state: "ready", blob, ...preview });
      } catch {
        if (!controller.signal.aborted) setResult({ state: "failed" });
      }
    };
    // Fast unmounts and Strict Mode's first setup can end before the request starts.
    queueMicrotask(() => { if (!controller.signal.aborted) void load(); });
    return () => controller.abort();
  }, [id, attempt]);
  const downloadRequest = useRef<AbortController | null>(null);
  const [downloadState, setDownloadState] = useState<"idle" | "loading" | "failed">("idle");
  useLayoutEffect(() => () => downloadRequest.current?.abort(), [id]);
  function close() {
    downloadRequest.current?.abort();
    dismiss();
  }
  async function downloadOriginal() {
    if (result.state !== "ready" || downloadRequest.current) return;
    if (!result.truncated) {
      saveAttachment(result.blob, name);
      return;
    }
    const controller = new AbortController();
    downloadRequest.current = controller;
    setDownloadState("loading");
    try {
      const original = await alcuinApi.getAttachmentContent(id, controller.signal);
      if (controller.signal.aborted) return;
      saveAttachment(original, name);
      setDownloadState("idle");
    } catch {
      if (!controller.signal.aborted) setDownloadState("failed");
    } finally {
      if (downloadRequest.current === controller) downloadRequest.current = null;
    }
  }
  const download = locale === "zh" ? `下载 ${name}` : `Download ${name}`;
  return <dialog ref={dialog} data-closing={closing || undefined} className={`${styles.textDialog} ${motion.dialog}`}
    onClickCapture={(event) => { if (closing) event.stopPropagation(); }} aria-label={name} onCancel={(event) => { event.preventDefault(); close(); }}
    onClick={(event) => { if (event.target === dialog.current) close(); }}>
    <div className={styles.panel}>
      <header><strong>{name}</strong><button type="button" autoFocus className={styles.icon} aria-label={t("Close preview")} onClick={close}><X size={18} /></button></header>
      {result.state === "loading" && <p role="status">{t("Loading…")}</p>}
      {result.state === "failed" && <div><p role="alert">{t("Preview unavailable")}</p><button type="button" onClick={() => { setResult({ state: "loading" }); setAttempt((value) => value + 1); }}>{t("Retry {name}", { name })}</button></div>}
      {result.state === "ready" && <>
        <pre tabIndex={0}>{result.text}</pre>
        {result.truncated && <small>{locale === "zh" ? "预览仅显示前 64 KiB。下载原文件可查看全文。" : "Showing the first 64 KiB. Download the original to read the full file."}</small>}
        <button type="button" className={styles.download} aria-label={download} disabled={downloadState === "loading"} onClick={() => void downloadOriginal()}><Download size={15} />{downloadState === "loading" ? t("Loading…") : (locale === "zh" ? "下载原文件" : "Download original")}</button>
        {downloadState === "failed" && <small role="alert">{t("Download failed · retry")}</small>}
      </>}
    </div>
  </dialog>;
}
