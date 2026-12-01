"use client";

import type { AttachmentResource } from "@alcuin/contracts";
import { ArrowLeft, Check, Download, ImagePlus, LoaderCircle, Paperclip, Pencil, X } from "lucide-react";
import Image from "next/image";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { imageSessions, useImageSession } from "./image-generation-session";
import "./image-generation.css";

const copy = {
  en: {
    title: "Generate an image", close: "Close image generator", label: "Image description",
    placeholder: "What would you like to see? Describe the subject, setting and light.",
    generate: "Generate image", pending: "Generating image…", retry: "Try again",
    failed: "Image generation failed. You can edit your description and try again.",
    loading: "Loading preview…", previewFailed: "Your image was saved, but the preview could not load.",
    reload: "Reload preview", download: "Download image", attach: "Attach to draft",
    original: "Original description", ready: "Image ready", edit: "Edit description", back: "Back to image",
    background: "You can close this panel and keep writing while the image is being created. Keep this tab open.",
    restoring: "Opening your saved image…", lost: "This image is no longer available here. Already sent images stay in the conversation.",
    offline: "Your saved image could not be opened. Try loading it again.", newImage: "Start another image",
    replacement: "Generating again will replace this preview.", expired: "This image can no longer be attached. You can still download the preview.",
  },
  zh: {
    title: "生成图片", close: "关闭图片生成器", label: "图片描述",
    placeholder: "想看到什么画面？可以描述主体、环境和光线。",
    generate: "生成图片", pending: "正在生成图片…", retry: "重试",
    failed: "图片生成失败，可以修改描述后重试。",
    loading: "正在加载预览…", previewFailed: "图片已保存，但预览加载失败。",
    reload: "重新加载预览", download: "下载图片", attach: "附加到草稿",
    original: "原始描述", ready: "图片已就绪", edit: "调整描述", back: "返回图片",
    background: "可以先关闭面板，回到对话继续写。生成期间请保留这个标签页。",
    restoring: "正在打开已保存的图片…", lost: "此处的图片已不可用。已发送的图片仍可在对话中查看。",
    offline: "暂时无法打开已保存的图片，可以重新加载。", newImage: "创建新图片",
    replacement: "再次生成会替换当前预览。", expired: "这张图片已超过待发送时限，仍可下载当前预览。",
  },
};

export function ImageGenerationPanel({ scopeKey, onClose, onAttach, attachDisabledReason }: {
  scopeKey: string; onClose: () => void;
  onAttach: (attachment: AttachmentResource, previewBlob: Blob) => boolean;
  attachDisabledReason?: string;
}) {
  const { locale } = useI18n();
  const words = copy[locale];
  const session = useImageSession(scopeKey);
  const { image, phase, error } = session;
  const result = phase === "ready" ? image : null;
  const waiting = phase === "generating";
  const restoreIssue = error === "recovery" || error === "unavailable";
  const restoring = phase === "restoring";
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const input = useRef<HTMLTextAreaElement>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const [closing, setClosing] = useState(false);
  const [preview, setPreview] = useState<{ key: string; url: string; blob: Blob } | null>(null);
  const [failedPreview, setFailedPreview] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [decoded, setDecoded] = useState(false);
  const [expiredId, setExpiredId] = useState<string | null>(null);
  const picture = preview && preview.key === result?.id ? preview : null;

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => { window.clearTimeout(closeTimer.current); node.close(); };
  }, []);
  useLayoutEffect(() => {
    if (phase === "editing") input.current?.focus({ preventScroll: true });
    if (phase === "ready" && !dialog.current?.contains(document.activeElement)) {
      resultHeading.current?.focus({ preventScroll: true });
    }
  }, [phase]);
  useEffect(() => {
    if (!result) return;
    const expiresAt = Date.parse(result.expires_at);
    let timer: number | undefined;
    const checkExpiry = () => {
      const remaining = expiresAt - Date.now();
      if (remaining > 0) timer = window.setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
      else setExpiredId(result.id);
    };
    checkExpiry();
    return () => window.clearTimeout(timer);
  }, [result]);
  useEffect(() => {
    if (restoring) void imageSessions.restore(scopeKey);
  }, [scopeKey, restoring]);
  useEffect(() => {
    if (!result) return;
    const controller = new AbortController();
    let url: string | undefined;
    setFailedPreview(false);
    setDecoded(false);
    setPreview(null);
    void alcuinApi.getAttachmentContent(result.id, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])).then(blob => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setPreview({ key: result.id, url, blob });
    }).catch(() => { if (!controller.signal.aborted) setFailedPreview(true); });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [result, attempt]);

  function dismiss() {
    if (closing) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { onClose(); return; }
    setClosing(true);
    closeTimer.current = window.setTimeout(onClose, 160);
  }
  const reason = attachDisabledReason || (result && expiredId === result.id ? words.expired : undefined);
  const action = waiting ? words.pending : error === "generation" ? words.retry : words.generate;
  return createPortal(<dialog ref={dialog} className="image-generation-dialog" data-result={Boolean(result)}
    data-closing={closing} aria-labelledby={id}
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
    <div className="image-generation-body" inert={closing}>
      <header><h2 id={id}>{words.title}</h2>
        <button type="button" className="icon-button quiet" onClick={dismiss} aria-label={words.close}><X aria-hidden="true" size={18} /></button>
      </header>
      <div className="image-generation-scroll">
        {result?.generation ? <div className="image-generation-result">
          <div className="image-generation-preview">
            {failedPreview ? <div><p role="alert">{words.previewFailed}</p>
              <button type="button" className="button secondary" onClick={() => setAttempt(n => n + 1)}>{words.reload}</button></div>
              : picture ? <Image src={picture.url} alt={result.generation.prompt} width={1024} height={1024} unoptimized
                onLoad={() => setDecoded(true)} onError={() => setFailedPreview(true)} />
              : <span role="status">{words.loading}</span>}
          </div>
          <div className="image-generation-source">
            <p className="image-generation-success" role="status"><Check size={15} aria-hidden />{words.ready}</p>
            <div className="image-generation-source-head">
              <h3 ref={resultHeading} tabIndex={-1}>{words.original}</h3>
              <button type="button" className="image-generation-edit" onClick={() => imageSessions.edit(scopeKey, result.generation!.prompt)}>
                <Pencil size={14} aria-hidden />{words.edit}</button>
            </div>
            <p className="image-generation-description">{result.generation.prompt}</p>
            <span className="image-generation-model">{result.generation.model}</span>
          </div>
        </div> : restoreIssue || restoring ? <div className="image-generation-recovery">
          <p role={restoreIssue ? "alert" : "status"}>{restoring ? words.restoring : error === "recovery" ? words.offline : words.lost}</p>
          {restoreIssue && <button type="button" className="button secondary" onClick={() => error === "recovery"
            ? void imageSessions.restore(scopeKey) : imageSessions.edit(scopeKey, "")}>{error === "recovery" ? words.reload : words.newImage}</button>}
        </div> : <div className="image-generation-form">
          {image && !waiting && <button type="button" className="image-generation-edit" onClick={() => imageSessions.showResult(scopeKey)}><ArrowLeft aria-hidden="true" size={15} />{words.back}</button>}
          <label htmlFor={id + "-prompt"}>{words.label}</label>
          <textarea id={id + "-prompt"} ref={input} value={session.prompt} maxLength={4000} readOnly={waiting}
            placeholder={words.placeholder} onChange={event => imageSessions.edit(scopeKey, event.target.value)} />
          {waiting ? <div className="image-generation-progress" role="status"><span aria-hidden /><p>{words.background}</p></div>
            : <p className="image-generation-format">{image ? words.replacement : "1024 × 1024 · JPEG"}</p>}
          {error === "generation" && <p role="alert">{words.failed}</p>}
        </div>}
      </div>
      {result ? <footer>
        {reason && <p id={id + "-reason"}>{reason}</p>}
        <div className="image-generation-controls">
          {picture && decoded && !failedPreview && <a className="button secondary" href={picture.url} download={result.name}><Download aria-hidden="true" size={15} />{words.download}</a>}
          <button type="button" className="button image-generation-primary" disabled={!picture || !decoded || failedPreview || Boolean(reason)}
            aria-describedby={reason ? id + "-reason" : undefined} onClick={() => {
              if (picture && onAttach(result, picture.blob)) imageSessions.consume(scopeKey, result.id);
            }}><Paperclip aria-hidden="true" size={15} />{words.attach}</button>
        </div>
      </footer> : !restoring && !restoreIssue && <footer><button type="button" className="button image-generation-primary"
        disabled={waiting || !session.prompt.trim()} onClick={() => void imageSessions.generate(scopeKey)}>
        {waiting ? <LoaderCircle aria-hidden="true" size={16} className="image-generation-spinner" /> : <ImagePlus aria-hidden="true" size={16} />}{action}
      </button></footer>}
    </div>
  </dialog>, document.body);
}
