"use client";

import { AlcuinApiError } from "@alcuin/sdk";
import type { AttachmentResource } from "@alcuin/contracts";
import NextImage from "next/image";
import { ArrowLeft, Image as ImageIcon, Pencil, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ContextType } from "react";
import { clsx } from "clsx";

import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { ImageEditPanel } from "../media/image-edit-panel";
import type { SentImageEditContext } from "./sent-image-edit-context";
import styles from "./attachment-preview.module.css";

type Props = {
  attachmentId: string;
  name: string;
  url: string;
  edit?: ContextType<typeof SentImageEditContext>;
  onClose: (restoreFocus?: boolean) => void;
};

export function AttachmentPreviewDialog({ attachmentId, name, url, edit, onClose }: Props) {
  const { t, locale } = useI18n();
  const zh = locale === "zh";
  const [closing, setClosing] = useState(false);
  const [metadata, setMetadata] = useState<AttachmentResource | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [originalUrl, setOriginalUrl] = useState("");
  const [originalError, setOriginalError] = useState<"changed" | "unavailable" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [originalAttempt, setOriginalAttempt] = useState(0);
  const editButton = useRef<HTMLButtonElement>(null);
  const originalButton = useRef<HTMLButtonElement>(null);
  const returnButton = useRef<HTMLButtonElement>(null);
  const generation = metadata?.generation;
  const source = generation?.source;
  const editorAvailable = Boolean(edit && metadata?.workspace_id === edit.workspaceId);
  const editorOpen = editing && editorAvailable;
  useEffect(() => {
    if (editorOpen) return;
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, [editorOpen]);
  useEffect(() => {
    if (closing) return;
    const controller = new AbortController();
    void alcuinApi.getAttachment(attachmentId, controller.signal).then((value) => {
      if (controller.signal.aborted) return;
      if (value.id !== attachmentId || value.kind !== "image") throw new Error("Unexpected image metadata");
      setMetadata(value);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attachmentId, attempt, closing]);

  useEffect(() => {
    if (!showOriginal || !source || closing) return;
    returnButton.current?.focus();
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void alcuinApi.getAttachmentContent(source.attachment_id, controller.signal, source.sha256).then(blob => {
      if (controller.signal.aborted) return;
      if (!blob.type.startsWith("image/")) throw new Error("Unexpected original content");
      objectUrl = URL.createObjectURL(blob);
      setOriginalUrl(objectUrl);
    }).catch(error => {
      if (!controller.signal.aborted) setOriginalError(error instanceof AlcuinApiError && error.status === 412 ? "changed" : "unavailable");
    });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [showOriginal, source, originalAttempt, closing]);

  const close = useCallback(() => {
    if (!closing) setClosing(true);
  }, [closing]);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => closeRef.current(), window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180);
    return () => window.clearTimeout(timer);
  }, [closing]);

  if (editing && editorAvailable && edit && metadata) return <ImageEditPanel
    workspaceId={edit.workspaceId} threadId={edit.threadId} source={{ id: metadata.id, name: metadata.name, url }}
    onClose={() => { setEditing(false); requestAnimationFrame(() => editButton.current?.focus()); }}
    attachDisabledReason={edit.attachDisabledReason} onAttach={(resource, blob) => {
      if (!edit.onAttach(resource, blob)) return false;
      onClose(false);
      return true;
    }}/>;

  const title = showOriginal && source ? source.name : name;
  const back = () => {
    setShowOriginal(false);
    setOriginalUrl("");
    setOriginalError(null);
    requestAnimationFrame(() => originalButton.current?.focus());
  };
  return (
    <dialog ref={dialog} className={clsx("attachment-preview-backdrop", styles.lightbox, closing && "closing")} aria-label={title} onMouseDown={close}
      onCancel={event => { event.preventDefault(); if (showOriginal) back(); else close(); }}
      onKeyDown={event => {
        if (event.key === "Escape") event.stopPropagation();
        if (event.key !== "Tab") return;
        const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>
      <div className={clsx("attachment-preview", (generation || failed || editorAvailable) && styles.generated)} onMouseDown={(event) => event.stopPropagation()}>
        <button type="button" autoFocus onClick={close} aria-label={t("Close preview")}><X aria-hidden="true" size={16} /></button>
        {showOriginal && !originalUrl ? <div className={styles.originalStatus}>
          {originalError ? <><span role="alert">{originalError === "changed"
            ? (zh ? "原图与修改时的记录不符" : "The original image no longer matches the image used for this edit.")
            : (zh ? "原图暂时无法查看" : "Original image unavailable")}</span>
            <button type="button" onClick={() => { setOriginalError(null); setOriginalAttempt(value => value + 1); }}>{zh ? "重试" : "Retry"}</button></>
            : <span role="status">{zh ? "正在加载原图…" : "Loading original image…"}</span>}
        </div> : <NextImage src={showOriginal ? originalUrl : url} alt={title} width={1200} height={900} unoptimized
          onError={showOriginal ? () => { setOriginalUrl(""); setOriginalError("unavailable"); } : undefined}/>}
        <div className={styles.previewCaption}>
          <span>{title}</span>
          {showOriginal ? <button ref={returnButton} type="button" onClick={back}><ArrowLeft aria-hidden="true" size={15}/>{zh ? "返回修改后的图" : "Back to edited image"}</button>
            : editorAvailable && <button ref={editButton} type="button" onClick={() => setEditing(true)}><Pencil aria-hidden="true" size={15}/>{zh ? "编辑这张图" : "Edit this image"}</button>}
        </div>
        {!showOriginal && failed && <div className={styles.retrySource}>
          <span role="alert">{zh ? "暂时无法加载图片来源" : "Image source is temporarily unavailable"}</span>
          <button type="button" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>
            {zh ? "重新加载" : "Reload image source"}
          </button>
        </div>}
        {!showOriginal && generation && (
          <section className={styles.source} aria-label={t("AI-generated")}>
            <div><strong>{t("AI-generated")}</strong><span>{generation.model}</span></div>
            <dl>
              <dt>{source ? (zh ? "本次调整" : "Edit instructions") : t("Original prompt")}</dt>
              <dd>{generation.prompt}</dd>
            </dl>
            {source && <button className={styles.originalLink} ref={originalButton} type="button" onClick={() => setShowOriginal(true)}>
              <ImageIcon aria-hidden="true" size={15}/>{zh ? "查看原图" : "View original"} · {source.name}
            </button>}
          </section>
        )}
      </div>
    </dialog>
  );
}
