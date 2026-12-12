"use client";

import { Maximize2, Minimize2 } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type RefObject, type TextareaHTMLAttributes } from "react";
import { createPortal } from "react-dom";

import { useI18n } from "@/shared/lib/i18n";
import styles from "./message-composer-input.module.css";

type Props = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  draftKey: string;
  value: string;
  onText: (value: string) => void;
  onExpand?: () => void;
};

export function MessageComposerInput({ inputRef, draftKey, value, onText, onExpand, ...inputProps }: Props) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const probe = useRef<HTMLSpanElement>(null);
  const [wide, setWide] = useState(false);
  const [composing, setComposing] = useState(false);
  const [canExpand, setCanExpand] = useState(false);
  const [open, setOpen] = useState(false);
  const selection = useRef<[number, number, "forward" | "backward" | "none"]>([0, 0, "none"]);
  const dialog = useRef<HTMLDialogElement>(null);
  const closing = useRef(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    const slot = probe.current;
    const text = slot?.firstElementChild;
    if (!slot || !text || composing) return;
    // This probe stays in the compact grid column even when the editor spans all columns.
    const measure = () => setWide(value.includes("\n") || text.getBoundingClientRect().width > slot.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    observer.observe(text);
    return () => observer.disconnect();
  }, [composing, value]);

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const resizingNatively = CSS.supports("field-sizing", "content");
    function measure() {
      if (!input) return;
      if (!resizingNatively) {
        input.style.height = "auto";
        input.style.height = input.scrollHeight + "px";
      }
      const style = getComputedStyle(input);
      const contentHeight = input.scrollHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      setCanExpand(contentHeight > 3 * parseFloat(style.lineHeight) + 1);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(input);
    return () => observer.disconnect();
  }, [inputRef, value]);

  useLayoutEffect(() => {
    const modal = dialog.current;
    const field = editor.current;
    if (!open || !modal || !field) return;
    const viewport = window.visualViewport;
    const fitKeyboard = () => {
      if (!viewport) return;
      modal.style.setProperty("--visible-height", viewport.height + "px");
      modal.style.setProperty("--visible-top", viewport.offsetTop + "px");
    };
    fitKeyboard();
    viewport?.addEventListener("resize", fitKeyboard);
    viewport?.addEventListener("scroll", fitKeyboard);
    modal.showModal();
    field.focus({ preventScroll: true });
    field.setSelectionRange(...selection.current);
    return () => {
      viewport?.removeEventListener("resize", fitKeyboard);
      viewport?.removeEventListener("scroll", fitKeyboard);
      modal.close();
    };
  }, [open]);

  function expand() {
    const field = inputRef.current;
    if (!field) return;
    onExpand?.();
    selection.current = [field.selectionStart, field.selectionEnd, field.selectionDirection];
    setOpen(true);
  }

  async function returnToChat() {
    const modal = dialog.current;
    if (!modal?.open || closing.current) return;
    closing.current = true;
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const exit = modal.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(4px)" }], {
        duration: 140, easing: "ease-in", fill: "forwards",
      });
      try { await exit.finished; } catch { /* Navigation can dismiss the editor mid-transition. */ }
    }
    closing.current = false;
    if (!modal.isConnected || !modal.open) return;
    const compact = inputRef.current;
    const field = editor.current;
    modal.close();
    setOpen(false);
    if (compact && field) {
      compact.focus({ preventScroll: true });
      compact.setSelectionRange(field.selectionStart, field.selectionEnd, field.selectionDirection);
    }
  }

  return <>
    <span ref={probe} aria-hidden="true" className={styles.widthProbe}><span>{value}</span></span>
    <div className="composer-writing-field" data-wide={wide || undefined}>
      <textarea {...inputProps} data-message-draft-key={draftKey} ref={inputRef} value={value}
        onCompositionStart={event => { setComposing(true); inputProps.onCompositionStart?.(event); }}
        onCompositionEnd={event => { setComposing(false); inputProps.onCompositionEnd?.(event); }}
        onChange={event => onText(event.currentTarget.value)} />
      {canExpand && <button type="button" className={styles.expand} aria-haspopup="dialog"
        aria-label={zh ? "展开输入框" : "Expand message editor"} title={zh ? "展开输入框" : "Expand message editor"} onClick={expand}>
        <Maximize2 size={15} aria-hidden />
      </button>}
      {open && createPortal(<dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId}
        onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}
        onCancel={event => { event.preventDefault(); void returnToChat(); }}>
        <header><h2 id={titleId}>{zh ? "编辑消息" : "Edit message"}</h2>
          <button type="button" className={styles.done} onClick={() => void returnToChat()}><Minimize2 size={15} aria-hidden />{zh ? "回到对话" : "Back to chat"}</button>
        </header>
        <textarea ref={editor} className={styles.editor} aria-label={zh ? "消息草稿" : "Message draft"}
          value={value} onChange={event => onText(event.currentTarget.value)} onPaste={event => {
            if (event.clipboardData.files.length && inputProps.onPaste) {
              inputProps.onPaste(event);
              void returnToChat();
            }
          }} />
      </dialog>, document.body)}
    </div>
  </>;
}
