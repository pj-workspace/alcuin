"use client";

import type { CitationPassage, CitationReferencePointer } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";
import { BookOpen, ChevronDown } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { alcuinApi } from "@/shared/lib/api";

type PassageState = { status: "closed" | "loading" | "failed" | "unavailable" } | { status: "ready"; passage: CitationPassage };

export function CitationPassageExcerpt({ threadId, pointer, snippet, title, zh, documentBack }: {
  threadId: string; pointer: CitationReferencePointer; snippet: string; title?: string; zh: boolean;
  documentBack?: RefObject<HTMLButtonElement | null>;
}) {
  const [state, setState] = useState<PassageState>({ status: "closed" });
  const controller = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const highlight = useRef<HTMLElement>(null);
  const followExcerpt = useRef(false);
  const focusTarget = documentBack ?? trigger;
  const { run_id, event_id } = pointer;
  const id = useId();
  const open = state.status !== "closed";
  useEffect(() => () => controller.current?.abort(), []);
  useLayoutEffect(() => {
    if (state.status !== "ready" || !followExcerpt.current || document.activeElement !== focusTarget.current) return;
    const reader = highlight.current?.closest<HTMLElement>(".citation-origin-content, .citation-document-body");
    const firstLine = highlight.current?.getClientRects()[0];
    if (!reader || !firstLine) return;
    const frame = reader.getBoundingClientRect();
    const header = trigger.current?.closest("dt")?.getBoundingClientRect().height ?? 0;
    const readingTop = frame.top + header;
    const readingHeight = Math.max(0, frame.bottom - readingTop);
    if (firstLine.top >= readingTop && firstLine.bottom <= readingTop + readingHeight / 2) return;
    reader.scrollTo({
      top: reader.scrollTop + firstLine.top - readingTop - Math.min(64, readingHeight / 5),
      behavior: "instant",
    });
  }, [state.status, focusTarget]);

  const read = useCallback(async (button: HTMLButtonElement | null) => {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    button?.focus({ preventScroll: true });
    // Native scroll anchoring can move the reader when the retry row disappears.
    // Yield only to an actual reading gesture or a change of focus during the request.
    followExcerpt.current = true;
    const reader = button?.closest(".citation-origin-content, .citation-document-dialog");
    const release = () => { followExcerpt.current = false; };
    const gestures = ["wheel", "pointerdown", "touchmove", "keydown", "focusout"] as const;
    for (const event of gestures) reader?.addEventListener(event, release, { passive: true });

    setState({ status: "loading" });
    try {
      const passage = await alcuinApi.citationPassage(threadId, { run_id, event_id }, request.signal);
      if (!request.signal.aborted) setState({ status: "ready", passage });
    } catch (error) {
      if (request.signal.aborted) return;
      const unavailable = error instanceof AlcuinApiError && [403, 404, 422].includes(error.status);
      setState({ status: unavailable ? "unavailable" : "failed" });
    } finally {
      for (const event of gestures) reader?.removeEventListener(event, release);
    }
  }, [threadId, run_id, event_id]);

  useEffect(() => {
    if (!documentBack) return;
    let active = true;
    queueMicrotask(() => { if (active) void read(documentBack.current); });
    return () => { active = false; };
  }, [documentBack, read]);

  return <div className="citation-passage" data-open={open}>
    {documentBack ? <dt className={state.status === "ready" ? "citation-highlight-key" : "visually-hidden"}>
      {state.status === "ready" ? (zh ? "高亮为引用摘录" : "Cited excerpt highlighted") : (zh ? "摘录" : "Excerpt")}
    </dt> : <dt>
      {state.status === "ready" ? <span className="citation-passage-title">
        {title && <strong title={title}>{title}</strong>}
        <span>{zh ? "高亮为引用摘录" : "Cited excerpt highlighted"}</span>
      </span> : <span>{zh ? "摘录" : "Excerpt"}</span>}
      <button type="button" ref={trigger} aria-expanded={open} aria-controls={id} onClick={() => {
        if (open) {
          controller.current?.abort();
          setState({ status: "closed" });
        } else void read(trigger.current);
      }}>
        <BookOpen size={14} aria-hidden/>
        {open ? (zh ? "收起上下文" : "Hide context") : (zh ? "阅读上下文" : "Read in context")}
        <ChevronDown size={13} aria-hidden/>
      </button>
    </dt>}
    <dd id={id}>
      {state.status === "ready"
        ? <blockquote className="citation-passage-text">{state.passage.before}<mark ref={highlight}>{state.passage.excerpt}</mark>{state.passage.after}</blockquote>
        : <blockquote>{snippet}</blockquote>}
      {state.status === "loading" && <p role="status">{zh ? "正在核对知识库原文…" : "Checking the knowledge document…"}</p>}
      {state.status === "ready" && <span role="status" className="visually-hidden">{zh ? "已显示原文上下文。" : "Source context loaded."}</span>}
      {state.status === "unavailable" && <p role="status">{zh ? "无法在原文中定位这段内容，上方保留了检索时的摘录。" : "This passage could not be located in the document. The saved excerpt is shown above."}</p>}
      {state.status === "failed" && <div className="citation-passage-error">
        <p role="alert">{zh ? "上下文加载失败。" : "Could not load the passage."}</p>
        <button type="button" onClick={() => void read(focusTarget.current)}>{zh ? "重试" : "Retry"}</button>
      </div>}
    </dd>
  </div>;
}
