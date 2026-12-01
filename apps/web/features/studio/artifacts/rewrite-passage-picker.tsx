"use client";

import { useId, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { FileText, TextSelect, X } from "lucide-react";
import { useAttachmentDialog } from "../attachments/use-attachment-dialog";
import motion from "../attachments/attachment-dialog-motion.module.css";
import { isValidPassageRange, markdownParagraphs, rawTextareaRange, type PassageRange } from "./rewrite-passage-model";
import "./rewrite-passage.css";

type PickerProps = {
  documentTitle: string;
  content: string;
  zh: boolean;
  onContinue: (range: PassageRange) => void;
};

export function RewritePassagePicker(props: PickerProps) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const label = props.zh ? "改写选段" : "Rewrite passage";
  return <>
    <button type="button" className="button secondary artifact-use-button" aria-haspopup="dialog" onClick={event => setTrigger(event.currentTarget)}>
      <TextSelect size={14} />{label}
    </button>
    {trigger && <PassageDialog {...props} label={label} trigger={trigger} onClose={() => setTrigger(null)} />}
  </>;
}

function PassageDialog({ content, documentTitle, zh, label, trigger, onContinue, onClose }: PickerProps & {
  label: string; trigger: HTMLButtonElement; onClose: () => void;
}) {
  const { dialog, closing, close } = useAttachmentDialog(trigger, onClose);
  const title = useId();
  const group = useId();
  const [precise, setPrecise] = useState(false);
  const [range, setRange] = useState<PassageRange | null>(null);
  const paragraphs = useMemo(() => markdownParagraphs(content), [content]);
  const validRange = range && isValidPassageRange(content, range);

  function continueInChat() {
    if (!range || !validRange) return;
    // Keep focus transfer inside the initiating gesture so iOS can open the keyboard.
    flushSync(onClose);
    onContinue(range);
  }

  return <dialog ref={dialog} className={`rewrite-passage-dialog ${motion.dialog}`} data-closing={closing || undefined}
    aria-labelledby={title} onCancel={event => { event.preventDefault(); close(); }}
    onClickCapture={event => { if (closing) event.stopPropagation(); }}
    onClick={event => { if (event.target === dialog.current) close(); }}>
    <div className="rewrite-panel">
      <header>
        <div><div className="rewrite-filename"><FileText size={14} aria-hidden /><span>{documentTitle}</span></div><h3 id={title}>{label}</h3></div>
        <button type="button" className="icon-button quiet" aria-label={zh ? "关闭" : "Close"} onClick={close}><X size={17} /></button>
      </header>
      <div className="rewrite-body">
        <div className="rewrite-mode" role="group" aria-label={zh ? "选取方式" : "Selection mode"}>
          {[false, true].map(mode => <button key={String(mode)} type="button" aria-pressed={precise === mode} onClick={() => {
            if (mode !== precise) {
              setPrecise(mode);
              setRange(null);
            }
          }}>{mode ? (zh ? "自由选取" : "Select text") : (zh ? "选择段落" : "Paragraphs")}</button>)}
        </div>
        {precise ? <label className="rewrite-source">{zh ? "在原文中选取要改写的文字" : "Select the text to rewrite"}
          <textarea readOnly value={content} onSelect={event => {
            const field = event.currentTarget;
            setRange(rawTextareaRange(content, field.selectionStart, field.selectionEnd));
          }} />
        </label> : <fieldset className="rewrite-paragraphs" aria-label={zh ? "选择段落" : "Choose a paragraph"}>
          {paragraphs.map(p => <label key={p.start}>
            <input type="radio" name={group} checked={range?.start === p.start} onChange={() => setRange(p)} />
            <span>{content.slice(p.start, p.end)}</span>
          </label>)}
        </fieldset>}
        {range && <div className="rewrite-preview"><strong>{zh ? "所选原文" : "Selected text"}</strong>
          <div tabIndex={0}><mark>{content.slice(range.start, range.end)}</mark></div></div>}
      </div>
      <footer>
        {range && !validRange && <p role="status">{zh ? "这段文字太长了，请只选取需要改写的部分。" : "This passage is too long. Select just the part you want to rewrite."}</p>}
        <button className="button dark" type="button" disabled={!validRange || closing} onClick={continueInChat}>{zh ? "继续到对话" : "Continue in chat"}</button>
      </footer>
    </div>
  </dialog>;
}
