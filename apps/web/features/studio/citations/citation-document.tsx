"use client";

import { ArrowLeft, BookOpen } from "lucide-react";
import { createContext, useId, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { useAttachmentDialog } from "../attachments/use-attachment-dialog";
import { AddCitationReference } from "./citation-followup";
import styles from "./citation-document-followup.module.css";
import { CitationPassageExcerpt } from "./citation-passage";
import { citationPageLabel, type CitationSource } from "./citation-model";

export const CitationThreadContext = createContext<string | null>(null);

export function DocumentPassageButton({ threadId, source, zh, onLeavePreview }: {
  threadId: string; source: CitationSource; zh: boolean; onLeavePreview?: () => void;
}) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  return <>
    <button type="button" className="citation-document-launch" aria-haspopup="dialog" aria-expanded={Boolean(trigger)} onClick={event => setTrigger(event.currentTarget)}>
      <BookOpen size={14} aria-hidden/>{zh ? "阅读原文" : "Read in document"}
    </button>
    {trigger && <DocumentDialog threadId={threadId} source={source} zh={zh} trigger={trigger} onLeavePreview={onLeavePreview} onClose={() => setTrigger(null)} />}
  </>;
}

function DocumentDialog({ threadId, source, zh, trigger, onClose, onLeavePreview }: {
  threadId: string; source: CitationSource; zh: boolean; trigger: HTMLButtonElement; onClose(): void; onLeavePreview?: () => void;
}) {
  const back = useRef<HTMLButtonElement>(null);
  const title = useId();
  const { dialog, closing, close, closeThen } = useAttachmentDialog(trigger, onClose);
  return createPortal(<dialog ref={dialog} className="citation-document-dialog" aria-labelledby={title} data-closing={closing}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <header>
      <div><span>{source.kind === "attachment" ? (zh ? "对话文件" : "Conversation file") : (zh ? "知识库原文" : "Knowledge document")}{source.pageNumber !== null ? ` · ${citationPageLabel(source, zh)}` : source.chunkIndex !== null ? (zh ? ` · 片段 ${source.chunkIndex + 1}` : ` · Passage ${source.chunkIndex + 1}`) : ""}</span><h2 id={title}>{source.title || (zh ? "未命名文档" : "Untitled document")}</h2></div>
      <button type="button" ref={back} onClick={close}><ArrowLeft size={15} aria-hidden/>{zh ? "返回" : "Back"}</button>
    </header>
    <div className="citation-document-body"><dl>
      <CitationPassageExcerpt threadId={threadId} pointer={{ run_id: source.runId, event_id: source.eventId }} snippet={source.snippet ?? ""} zh={zh} documentBack={back}/>
    </dl></div>
    <footer className={styles.actions}>
      <AddCitationReference source={source} onAsk={focusComposer => {
        function returnToDraft() {
          flushSync(onClose);
          onLeavePreview?.();
          focusComposer();
        }
        // Keep touch keyboard activation within the original tap.
        if (window.matchMedia("(pointer: coarse)").matches) returnToDraft();
        else closeThen(returnToDraft);
      }}/>
    </footer>
  </dialog>, document.body);
}
