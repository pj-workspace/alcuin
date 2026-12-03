"use client";

import type { Thread, ThreadBranchMessage } from "@alcuin/contracts";
import { ArrowUpRight, ChevronDown, GitBranch } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { MarkdownContent } from "@/shared/components/markdown-content";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { branchReadingPlace, clearBranchReadingPlace, leaveBranch } from "./branch-navigation";
import { messageReturnHref, type MessageReturnLocation } from "./message-search-location";
import styles from "./branch-history.module.css";

const pageSize = 20;

export function BranchHistory({ workspaceId, threadId, origin, holdPosition }: { holdPosition: () => void; workspaceId: string; threadId: string; origin: NonNullable<Thread["branch_origin"]> }) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const [restored] = useState(() => branchReadingPlace(workspaceId, threadId));
  const [open, setOpen] = useState(restored?.sequence !== undefined);
  const [messages, setMessages] = useState<ThreadBranchMessage[]>(restored?.messages ?? []);
  const [phase, setPhase] = useState<"idle" | "loading" | "ready" | "error">(restored?.messages.length ? "ready" : "idle");
  const [more, setMore] = useState(restored?.more ?? true);
  const request = useRef<AbortController | null>(null);
  const region = useId();
  const originLink = useRef<HTMLAnchorElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const nextMessage = useRef<number | null>(null);
  useEffect(() => () => { request.current?.abort(); }, []);
  useLayoutEffect(() => {
    if (nextMessage.current === null) return;
    const target = body.current?.querySelector<HTMLElement>(`[data-sequence="${nextMessage.current}"]`);
    if (open && target) target.focus({ preventScroll: true });
    nextMessage.current = null;
  }, [messages, open]);

  useLayoutEffect(() => {
    if (!restored) return;
    clearBranchReadingPlace(restored);
    const target = restored.sequence === undefined ? originLink.current :
      body.current?.querySelector<HTMLElement>(`[data-sequence="${restored.sequence}"] a`);
    const frame = requestAnimationFrame(() => {
      holdPosition();
      target?.scrollIntoView({ block: "nearest", behavior: "instant" });
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [restored, holdPosition]);

  function remember(source: MessageReturnLocation, sequence?: number) {
    leaveBranch({ workspaceId, branchId: threadId, source, sequence, messages, more });
  }

  async function load(trigger?: HTMLButtonElement) {
    if (request.current || !more) return;
    const controller = new AbortController();
    request.current = controller;
    setPhase("loading");
    try {
      const after = messages.at(-1)?.sequence;
      const page = await alcuinApi.getBranchHistory(threadId, { after, limit: pageSize + 1 }, controller.signal);
      if (controller.signal.aborted) return;
      if (trigger && document.activeElement === trigger) nextMessage.current = page[0]?.sequence ?? null;
      setMessages(current => [...current, ...page.slice(0, pageSize)]);
      setMore(page.length > pageSize);
      setPhase("ready");
    } catch {
      if (!controller.signal.aborted) setPhase("error");
    } finally {
      if (request.current === controller) request.current = null;
    }
  }
  const source = { threadId: origin.thread_id, runId: origin.run_id, speaker: "assistant" as const };
  const originalLabel = origin.thread_title || (zh ? "原对话的这条回复" : "this reply");
  return <section className={styles.history} aria-label={zh ? "对话来源" : "Conversation origin"}>
    <div className={styles.line}>
      <GitBranch size={16} aria-hidden />
      <span>{zh ? "源自" : "Branched from"} <Link className={styles.origin} href={messageReturnHref(source)} ref={originLink} scroll={false} onNavigate={() => remember(source)}>{originalLabel}</Link></span>
      <button type="button" className={styles.toggle} aria-controls={region} aria-expanded={open} ref={opener}
        onClick={() => { setOpen(!open); if (!open && phase === "idle") void load(); }}>
        {zh ? "此前消息" : "Earlier messages"} <ChevronDown size={14} aria-hidden />
      </button>
    </div>
    <div id={region} ref={body} data-open={open} inert={!open} aria-hidden={!open} className={styles.body} onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false); opener.current?.focus(); }
    }}>
      <p>{zh ? "已带入截至这条回复的对话文字。附件、引用和任务可在原对话查看。" :
        "Messages through this reply are included. Open the original for attachments, sources, and tasks."}</p>
      {messages.map(message => {
        const original = { threadId: message.source_thread_id, runId: message.source_run_id, speaker: message.role };
        return <article key={message.sequence} data-sequence={message.sequence} data-speaker={message.role} tabIndex={-1} className={styles.message}>
          <header><strong>{message.role === "user" ? (zh ? "你" : "You") : (zh ? "助手" : "Assistant")}</strong>
            <Link scroll={false} aria-label={zh ? "查看这条消息的原文" : "Open this original message"} href={messageReturnHref(original)} onNavigate={() => remember(original, message.sequence)}>{zh ? "查看原文" : "View original"} <ArrowUpRight size={13} aria-hidden /></Link>
          </header>
          {message.role === "assistant"
            ? <div className={styles.reply} dir="auto"><MarkdownContent variant="transcript" content={message.text} /></div>
            : <p dir="auto">{message.text}</p>}
        </article>;
      })}
      {phase === "loading" && <p role="status">{zh ? "正在读取此前消息…" : "Loading earlier messages…"}</p>}
      {phase === "ready" && !messages.length && <p>{zh ? "没有此前消息。" : "No earlier messages."}</p>}
      {phase === "error" && <p role="alert">{zh ? "暂时无法读取此前消息。" : "Couldn’t load earlier messages."}</p>}
      {more && phase !== "idle" && <button type="button" aria-disabled={phase === "loading"}
        onClick={event => void load(event.currentTarget)}>
        {phase === "error" ? (zh ? "重试" : "Retry") : (zh ? "显示更多消息" : "Show more messages")}
      </button>}
    </div>
  </section>;
}
