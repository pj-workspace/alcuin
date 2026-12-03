"use client";

import { FileSearch, FileText, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAttachmentDialog } from "./use-attachment-dialog";
import motion from "./attachment-dialog-motion.module.css";
import { useI18n } from "@/shared/lib/i18n";
import type { ConversationAttachment } from "../thread-session-reducer";
import { AttachmentPassageDialog } from "./attachment-passage-dialog";
import styles from "./attachment-quote-action.module.css";

type Selection = { file: ConversationAttachment; trigger: HTMLButtonElement };

export function AttachmentQuoteAction({ quote, attachments }: { quote: string; attachments: ConversationAttachment[] }) {
  const { locale } = useI18n();
  const label = locale === "zh" ? "在附件中查找" : "Find in attachment";
  const [chooser, setChooser] = useState<HTMLButtonElement | null>(null);
  const [selected, setSelected] = useState<Selection | null>(null);
  const pendingFocus = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (!selected && !chooser && pendingFocus.current) {
      pendingFocus.current();
      pendingFocus.current = null;
    }
  }, [selected, chooser]);
  return <>
    <button type="button" className="document-passage-action" aria-haspopup="dialog" onClick={(event) => {
      const trigger = event.currentTarget;
      if (attachments.length === 1) setSelected({ file: attachments[0]!, trigger });
      else setChooser(trigger);
    }}><FileSearch size={14} aria-hidden="true" />{label}</button>
    {chooser && createPortal(<FileChooser attachments={attachments} trigger={chooser} onChoose={setSelected} onClose={() => setChooser(null)} />, document.body)}
    {selected && createPortal(<AttachmentPassageDialog key={JSON.stringify([selected.file.id, quote])} id={selected.file.id} name={selected.file.name} quote={quote}
      trigger={selected.trigger} onStaged={(focusComposer) => {
        pendingFocus.current = focusComposer;
        setSelected(null);
        setChooser(null);
      }} onClose={() => setSelected(null)} />, document.body)}
  </>;
}

function FileChooser({ attachments, trigger, onChoose, onClose }: {
  attachments: ConversationAttachment[];
  trigger: HTMLButtonElement;
  onChoose: (selection: Selection) => void;
  onClose: () => void;
}) {
  const { locale } = useI18n();
  const label = locale === "zh" ? "选择附件" : "Choose an attachment";
  const { dialog, closing, close } = useAttachmentDialog(trigger, onClose);
  function fileLabel(file: ConversationAttachment, index: number) {
    if (!attachments.some((other) => other.id !== file.id && other.name === file.name)) return file.name;
    return locale === "zh" ? `${file.name}（附件 ${index + 1}）` : `${file.name} (attachment ${index + 1})`;
  }
  return <dialog ref={dialog} data-closing={closing || undefined} className={`${styles.dialog} ${motion.dialog}`}
    onClickCapture={(event) => { if (closing) event.stopPropagation(); }} aria-label={label}
    onCancel={(event) => { event.preventDefault(); close(); }}
    onClick={(event) => { if (event.target === dialog.current) close(); }}>
    <div className={styles.panel}>
      <header><strong>{label}</strong><button type="button" aria-label={locale === "zh" ? "关闭" : "Close"} onClick={close}><X size={18} /></button></header>
      <ul>{attachments.map((file, index) => <li key={file.id}><button type="button" aria-haspopup="dialog"
        onClick={(event) => onChoose({ file, trigger: event.currentTarget })}><FileText size={16} aria-hidden="true" />{fileLabel(file, index)}</button></li>)}</ul>
    </div>
  </dialog>;
}
