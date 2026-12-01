"use client";

import type { AttachmentResource } from "@alcuin/contracts";
import { createPortal } from "react-dom";
import { CitationThreadContext } from "../citations/citation-document";
import { UserDocumentReader } from "./user-document-reader";
import NextImage from "next/image";
import { ChevronRight, Download, FileText, Image as ImageIcon, LoaderCircle } from "lucide-react";
import { useContext, useEffect, useState } from "react";

import type { ConversationAttachment } from "@/features/studio/thread-session-reducer";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { SentImageEditContext } from "./sent-image-edit-context";
import { AttachmentPreviewDialog } from "./attachment-preview-dialog";
import { saveAttachment, TextDocumentPreview } from "./text-document-preview";
import { isPreviewableText } from "./text-preview-model";
import { formatAttachmentSize } from "./attachment-upload-model";

import styles from "./attachment-preview.module.css";

type Preview = { attachment: ConversationAttachment; url: string; trigger: HTMLButtonElement; scope: string | undefined };

export function MessageAttachments({ attachments }: { attachments: ConversationAttachment[] }) {
  const edit = useContext(SentImageEditContext);
  const [preview, setPreview] = useState<Preview | null>(null);
  if (attachments.length === 0) return null;
  return <>
    <div className="message-attachments" data-count={Math.min(attachments.length, 4)}>
      {attachments.map((attachment) => attachment.kind === "image" ? (
        <MessageImage key={attachment.id} attachment={attachment} onPreview={(url, trigger) => setPreview({ attachment, url, trigger, scope: edit?.threadId })} />
      ) : <MessageDocument key={attachment.id} attachment={attachment} />)}
    </div>
    {preview && attachments.some(item => item.id === preview.attachment.id) && createPortal(
      <AttachmentPreviewDialog key={preview.attachment.id}
        attachmentId={preview.attachment.id} name={preview.attachment.name} url={preview.url}
        edit={preview.scope === edit?.threadId ? edit : null}
        onClose={(restoreFocus = true) => { setPreview(null); if (restoreFocus) requestAnimationFrame(() => preview.trigger.focus({ preventScroll: true })); }}/>,
      document.body,
    )}
  </>;
}

function MessageImage({ attachment, onPreview }: { attachment: ConversationAttachment; onPreview: (url: string, trigger: HTMLButtonElement) => void }) {
  const { t } = useI18n();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let nextUrl: string | null = null;
    void alcuinApi.getAttachmentContent(attachment.id).then((blob) => {
      if (!active) return;
      nextUrl = URL.createObjectURL(blob);
      setUrl(nextUrl);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; if (nextUrl) URL.revokeObjectURL(nextUrl); };
  }, [attachment.id]);
  return (
    <button type="button" className="message-image" data-loading={!url && !failed || undefined} onClick={event => { if (url) onPreview(url, event.currentTarget); }} aria-label={t("Preview {name}", { name: attachment.name })} disabled={!url}>
      {url ? <NextImage src={url} alt={attachment.name} width={220} height={150} unoptimized />
        : failed ? <span className="message-attachment-fallback"><ImageIcon size={17} />{t("Preview unavailable")}</span>
          : <LoaderCircle className="attachment-loader" size={16} />}
    </button>
  );
}

function MessageDocument({ attachment }: { attachment: ConversationAttachment }) {
  const { t, locale } = useI18n();
  const threadId = useContext(CitationThreadContext);
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const [metadata, setMetadata] = useState<AttachmentResource | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void alcuinApi.getAttachment(attachment.id).then((value) => { if (active) setMetadata(value); }).catch(() => undefined);
    return () => { active = false; };
  }, [attachment.id]);
  const download = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const blob = await alcuinApi.getAttachmentContent(attachment.id);
      saveAttachment(blob, attachment.name);
    } catch {
      setFailed(true);
    } finally { setBusy(false); }
  };
  const pages = metadata?.document?.page_count;
  const downloadLabel = locale === "zh" ? `下载 ${attachment.name}` : `Download ${attachment.name}`;
  const previewLabel = t("Preview {name}", { name: attachment.name });
  return <div className={styles.messageActions}>
    <button type="button" className="message-attachment-card" data-error={failed || undefined} title={attachment.name}
      aria-label={threadId ? previewLabel : downloadLabel} aria-haspopup={threadId ? "dialog" : undefined} disabled={!threadId && busy}
      onClick={event => { if (threadId) setTrigger(event.currentTarget); else void download(); }}>
      <span><FileText size={15} aria-hidden/></span>
      <div><strong>{attachment.name}</strong><small aria-live="polite">{failed ? t("Download failed · retry") : pages ? t("{size} · {pages} pages", { size: formatAttachmentSize(attachment.sizeBytes), pages }) : formatAttachmentSize(attachment.sizeBytes)}</small></div>
      {threadId ? <ChevronRight size={14} aria-hidden/> : <Download size={14} aria-hidden/>}
    </button>
    {threadId ? <button type="button" className={styles.icon} title={downloadLabel} aria-label={downloadLabel}
      disabled={busy} onClick={() => void download()}>{busy ? <LoaderCircle className="attachment-loader" size={15}/> : <Download size={15}/>}</button>
      : isPreviewableText(attachment) && <TextDocumentPreview id={attachment.id} name={attachment.name}/>}
    {threadId && trigger && createPortal(<UserDocumentReader key={JSON.stringify([threadId, attachment.id])}
      id={attachment.id} threadId={threadId} name={attachment.name} trigger={trigger} onClose={() => setTrigger(null)}
      onDownload={() => void download()} downloading={busy} downloadFailed={failed}/>, document.body)}
  </div>;
}
