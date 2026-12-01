"use client";

import type { AttachmentResource } from "@alcuin/contracts";
import NextImage from "next/image";
import { X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { clsx } from "clsx";

import { alcuinApi } from "@/shared/lib/api";
import styles from "./attachment-preview.module.css";
import { useI18n } from "@/shared/lib/i18n";

export function AttachmentPreviewDialog({ attachmentId, name, url, onClose }: { attachmentId: string; name: string; url: string; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [closing, setClosing] = useState(false);
  const [generation, setGeneration] = useState<AttachmentResource["generation"]>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (closing) return;
    const controller = new AbortController();
    void alcuinApi.getAttachment(attachmentId, controller.signal).then((metadata) => {
      if (controller.signal.aborted) return;
      if (metadata.id !== attachmentId || metadata.kind !== "image") throw new Error("Unexpected image metadata");
      setGeneration(metadata.generation);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attachmentId, attempt, closing]);
  const close = useCallback(() => {
    if (closing) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setClosing(true);
    window.setTimeout(onClose, reduced ? 0 : 180);
  }, [closing, onClose]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close]);
  return (
    <div className={clsx("attachment-preview-backdrop", closing && "closing")} role="dialog" aria-modal="true" aria-label={name} onMouseDown={close}>
      <div className={clsx("attachment-preview", (generation || failed) && styles.generated)} onMouseDown={(event) => event.stopPropagation()}>
        <button type="button" autoFocus onClick={close} aria-label={t("Close preview")}><X size={16} /></button>
        <NextImage src={url} alt={name} width={1200} height={900} unoptimized />
        <span>{name}</span>
        {failed && <div className={styles.retrySource}>
          <span role="alert">{locale === "zh" ? "暂时无法加载图片来源" : "Image source is temporarily unavailable"}</span>
          <button type="button" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>
            {locale === "zh" ? "重新加载" : "Reload image source"}
          </button>
        </div>}
        {generation && (
          <section className={styles.source} aria-label={t("AI-generated")}>
            <div><strong>{t("AI-generated")}</strong><span>{generation.model}</span></div>
            <dl>
              <dt>{t("Original prompt")}</dt>
              <dd>{generation.prompt}</dd>
            </dl>
          </section>
        )}
      </div>
    </div>
  );
}
