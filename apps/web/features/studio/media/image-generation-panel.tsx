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

const editCopy = {
  en: {
    title: "Edit this image", close: "Close image editor", label: "Requested change",
    placeholder: "What would you like to change in this image?",
    generate: "Generate edit", pending: "Editing image…", ready: "Edit ready",
    failed: "The edit could not be generated. Your original image is still available.",
    original: "Requested change", edit: "Revise instruction", back: "Back to edit",
    replacement: "Generating again will edit the same original and replace this preview.",
    share: "Generating sends this image and your instruction to OpenAI.",
    sourceLabel: "Original", editedLabel: "Edited", compare: "Compare images",
    downloadEdit: "Download edit", attachEdit: "Attach edited image",
  },
  zh: {
    title: "编辑这张图", close: "关闭图片编辑器", label: "修改要求",
    placeholder: "你想改动图片的哪个部分？",
    generate: "生成修改图", pending: "正在修改图片…", ready: "修改图已就绪",
    failed: "这次修改未能完成，可以重试，原图仍在对话中。",
    original: "修改要求", edit: "调整要求", back: "返回修改图",
    replacement: "再次生成会基于同一张原图，替换这次预览。",
    share: "生成时会将这张图片和修改要求发送给 OpenAI。",
    sourceLabel: "原图", editedLabel: "修改后", compare: "对比图片",
    downloadEdit: "下载修改图", attachEdit: "附加修改图",
  },
};

export function ImageGenerationPanel({ scopeKey, source, onClose, onAttach, attachDisabledReason }: {
  scopeKey: string;
  source?: { id: string; name: string; url: string };
  onClose: () => void;
  onAttach: (attachment: AttachmentResource, previewBlob: Blob) => boolean;
  attachDisabledReason?: string;
}) {
  const { locale } = useI18n();
  const editWords = editCopy[locale];
  const words = source ? { ...copy[locale], ...editWords } : copy[locale];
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
  const [viewingOriginal, setViewingOriginal] = useState(false);
  const [failedPreview, setFailedPreview] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [decoded, setDecoded] = useState(false);
  const [expiredId, setExpiredId] = useState<string | null>(null);
  const showOriginal = Boolean(source && viewingOriginal);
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
  return createPortal(<dialog ref={dialog} className="image-generation-dialog" data-result={Boolean(result)} data-edit={Boolean(source)}
    data-closing={closing} aria-labelledby={id}
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
    <div className="image-generation-body" inert={closing}>
      <header><h2 id={id}>{words.title}</h2>
        <button type="button" className="icon-button quiet" onClick={dismiss} aria-label={words.close}><X aria-hidden="true" size={18} /></button>
      </header>
      <div className="image-generation-scroll">
        {result?.generation ? <div className="image-generation-result">
          <div className="image-generation-comparison">
            <div className="image-generation-preview">
            {showOriginal && source && <Image src={source.url} alt={source.name} width={1024} height={1024} unoptimized />}
            <div className="image-generation-output" hidden={showOriginal}>
            {failedPreview ? <div><p role="alert">{words.previewFailed}</p>
              <button type="button" className="button secondary" onClick={() => setAttempt(n => n + 1)}>{words.reload}</button></div>
              : picture ? <Image src={picture.url} alt={result.generation.prompt} width={1024} height={1024} unoptimized
                onLoad={() => setDecoded(true)} onError={() => setFailedPreview(true)} />
              : <span role="status">{words.loading}</span>}
            </div>
            </div>
            {source && <div className="image-generation-toggle" role="group" aria-label={editWords.compare}>
              <button type="button" aria-pressed={showOriginal} onClick={() => setViewingOriginal(true)}>{editWords.sourceLabel}</button>
              <button type="button" aria-pressed={!showOriginal} onClick={() => setViewingOriginal(false)}>{editWords.editedLabel}</button>
            </div>}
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
          {source && <div className="image-edit-reference">
            <Image src={source.url} alt="" width={64} height={52} unoptimized />
            <div><small>{editWords.sourceLabel}</small><strong>{source.name}</strong></div>
          </div>}
          <label htmlFor={id + "-prompt"}>{words.label}</label>
          <textarea id={id + "-prompt"} ref={input} value={session.prompt} maxLength={4000} readOnly={waiting}
            placeholder={words.placeholder} onChange={event => imageSessions.edit(scopeKey, event.target.value)} />
          {waiting ? <div className="image-generation-progress" role="status"><span aria-hidden /><p>{words.background}</p></div>
            : <p className="image-generation-format">{image ? words.replacement : source ? editWords.share : "1024 × 1024 · JPEG"}</p>}
          {error === "generation" && <p role="alert">{words.failed}</p>}
        </div>}
      </div>
      {result ? <footer>
        {reason && <p id={id + "-reason"}>{reason}</p>}
        <div className="image-generation-controls">
          {picture && decoded && !failedPreview && <a className="button secondary" href={picture.url} download={result.name}><Download aria-hidden="true" size={15} />{source ? editWords.downloadEdit : words.download}</a>}
          <button type="button" className="button image-generation-primary" disabled={!picture || !decoded || failedPreview || Boolean(reason)}
            aria-describedby={reason ? id + "-reason" : undefined} onClick={() => {
              if (picture && onAttach(result, picture.blob)) imageSessions.consume(scopeKey, result.id);
            }}><Paperclip aria-hidden="true" size={15} />{showOriginal ? editWords.attachEdit : words.attach}</button>
        </div>
      </footer> : !restoring && !restoreIssue && <footer><button type="button" className="button image-generation-primary"
        disabled={waiting || !session.prompt.trim()} onClick={() => { setViewingOriginal(false); void imageSessions.generate(scopeKey); }}>
        {waiting ? <LoaderCircle aria-hidden="true" size={16} className="image-generation-spinner" /> : <ImagePlus aria-hidden="true" size={16} />}{action}
      </button></footer>}
    </div>
  </dialog>, document.body);
}
