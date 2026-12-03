"use client";

import { Download, FileText, FileCode2, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import type { Locale } from "@/shared/lib/i18n";
import styles from "./reply-more-actions.module.css";

type Format = "docx" | "md";
type State = "idle" | "busy" | "error" | "started";

export function ReplySaveAction({ threadId, runId, locale, incomplete }: {
  threadId: string; runId: string; locale: Locale; incomplete: boolean;
}) {
  const zh = locale === "zh";
  const label = zh ? "保存回复" : "Save reply";
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [state, setState] = useState<State>("idle");
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const lastFormat = useRef<Format>("docx");

  function abort() {
    request.current?.abort();
    request.current = null;
  }

  useLayoutEffect(() => {
    function leave() {
      abort();
      setExpanded(false);
      setState("idle");
    }
    window.addEventListener("pagehide", leave);
    window.addEventListener("popstate", leave);
    return () => {
      abort();
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("popstate", leave);
    };
  }, []);

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!expanded || !node) return;
    const timeline = node.closest(".conversation-scroll");
    const scrollTop = timeline?.scrollTop;
    node.showModal();
    node.querySelector<HTMLButtonElement>('[data-format="docx"]')?.focus({ preventScroll: true });
    if (timeline && scrollTop !== undefined) timeline.scrollTop = scrollTop;
    return () => { if (node.open) node.close(); };
  }, [expanded]);

  async function download(format: Format) {
    if (request.current) return;
    const controller = new AbortController();
    const href = window.location.href;
    request.current = controller;
    lastFormat.current = format;
    setState("busy");
    try {
      const { blob, filename } = await alcuinApi.downloadReply(threadId, runId, format, locale, controller.signal);
      if (controller.signal.aborted) return;
      if (window.location.href !== href) { setState("idle"); return; }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      try {
        anchor.click();
      } finally {
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      setState("started");
    } catch {
      if (!controller.signal.aborted) setState("error");
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  function dismiss() {
    abort();
    dialog.current?.close();
    setExpanded(false);
    setState("idle");
    trigger.current?.focus({ preventScroll: true });
  }

  return <>
    <button type="button" ref={trigger} aria-haspopup="dialog" aria-expanded={expanded} aria-controls={id}
      onClick={() => setExpanded(true)}>
      <Download size={16} aria-hidden />{label}
    </button>
    <dialog id={id} ref={dialog} className={styles.dialog} aria-labelledby={id + "-title"}
      onCancel={event => { event.preventDefault(); dismiss(); }}
      onKeyDown={event => {
        if (event.key === "Escape") event.stopPropagation();
        if (event.key !== "Tab") return;
        const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>("button");
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}
      onClick={event => {
        if (event.target !== dialog.current) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dismiss();
      }}>
      <header>
        <h2 id={id + "-title"}>{label}</h2>
        <button type="button" className={styles.close} aria-label={zh ? "关闭" : "Close"} onClick={dismiss}><X size={19} aria-hidden /></button>
      </header>
      {incomplete && <p className={styles.note}>{zh ? "文件将标记为「未完成」。" : "This file will be marked incomplete."}</p>}
      {(["docx", "md"] as const).map(format => {
        const word = format === "docx";
        const Icon = word ? FileText : FileCode2;
        const name = word ? "Word (.docx)" : "Markdown (.md)";
        return <button key={format} type="button" className={styles.format} data-format={format} aria-label={name}
          aria-describedby={id + "-" + format} aria-disabled={state === "busy"} onClick={() => void download(format)}>
          <span className={styles.icon}><Icon size={21} strokeWidth={1.7} aria-hidden /></span>
          <span><strong>{name}</strong><small id={id + "-" + format}>{word
            ? (zh ? "在 Word 中编辑或打印" : "Edit or print in Word")
            : (zh ? "在笔记或文本编辑器中使用" : "Use in notes or a text editor")}</small></span>
          <Download className={styles.arrow} size={16} aria-hidden />
        </button>;
      })}
      <p role="status" className={styles.notice}>{state === "busy" ? (zh ? "正在准备下载…" : "Preparing download…")
        : state === "started" ? (zh ? "已开始下载。" : "Download started.") : ""}</p>
      {state === "error" && <div className={styles.error}>
        <span role="alert">{zh ? "回复下载失败。" : "Couldn’t download this reply."}</span>
        <button type="button" onClick={() => {
          dialog.current?.querySelector<HTMLButtonElement>(`[data-format="${lastFormat.current}"]`)?.focus({ preventScroll: true });
          void download(lastFormat.current);
        }}>{zh ? "重试下载" : "Retry download"}</button>
      </div>}
    </dialog>
  </>;
}
