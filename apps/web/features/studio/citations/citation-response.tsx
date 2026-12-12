"use client";

import type { ExecutionEvent } from "@alcuin/contracts";
import { BookOpen, Check, ChevronDown, ChevronLeft, ChevronRight, Copy as CopyIcon, MessageSquare, ExternalLink, FileText, Globe2, Link2, ListChecks, Quote, X } from "lucide-react";
import { createContext, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import { defaultUrlTransform } from "react-markdown";

import Link from "next/link";
import { AskAboutQuote } from "../ask-about-quote";
import { ReplyQuoteSources } from "../reply-quote-context";
import { useCitedReplies, type CitedReply, type CitedTaskStep } from "../tasks/task-quote-context";
import { replyExcerptPreview } from "./portable-citations";
import { messageReferenceHref } from "../message-search-location";
import { PositionedMessageContext } from "../studio-location";
import { MarkdownContent } from "@/shared/components/markdown-content";
import { useI18n } from "@/shared/lib/i18n";
import { hasCitationReferences } from "./citation-cache";
import { loadRunCitations } from "./citation-access";
import { portableRunMarkdown } from "./portable-run-markdown";
import { CanvasCitationReturnContext, OriginalRetrieval } from "./citation-navigation";
import { AnswerHistoryContext } from "../questions/answer-history-context";
import { answerTitle, type AnswerHistory } from "../questions/answer-history";
import { AddCitationReference } from "./citation-followup";
import { CitationThreadContext, DocumentPassageButton } from "./citation-document";
import { AnswerQuoteEvidence } from "./answer-quote-evidence";
import { citationCopy } from "./citation-copy";
import { citationMarkerExcerpt } from "./citation-marker-excerpt";
import { CitationMentions } from "./citation-mentions";
import { QuotedPassage } from "./quoted-passage";
import { isInternalCitationUrl, scopeAnswerEvidence, citationPageLabel, citationIdFromHref, createCitationSourceSelector, remarkCitationMarkers, resolveCitationSource, type CitationSource } from "./citation-model";
import "./citation-evidence.css";

// Provided by the owning conversation turn. A citation event alone cannot
// establish that the user actually sent this passage.
export const SentCitationContext = createContext<((source: CitationSource, leave?: () => void) => ReactNode) | null>(null);

type Copy = ReturnType<typeof citationCopy>;
type CitationVariant = "answer" | "thinking" | "artifact" | "step";
type Preview = { source: CitationSource | null; href: string; anchor: HTMLElement; openedAt: HTMLElement; pinned: boolean; returningToStep?: boolean };
type HistoryStatus = "idle" | "loading" | "ready" | "error";
const sheetQuery = "(max-width: 820px)";
const citationPlugins = [remarkCitationMarkers];
const noEvents: ExecutionEvent[] = [];
const citationUrlTransform = (url: string) => citationIdFromHref(url) || isInternalCitationUrl(url) ? url : defaultUrlTransform(url);

function renderedMarkers(response: HTMLElement | null, variant: CitationVariant) {
  const markdown = response?.querySelector(`:scope > .markdown-${variant === "step" ? "artifact" : variant}`);
  return Array.from(markdown?.querySelectorAll<HTMLButtonElement>("button.citation-inline") ?? []).filter(marker =>
    marker.closest(".markdown-content") === markdown && marker.closest(".citation-response") === response &&
    !marker.closest("code, pre, .citation-sources")
  );
}

export const CitationResponse = memo(function CitationResponse({ content, afterContent, events, runId, running = false, preloadSources = false, variant = "answer", allowReplySources = false, pairedRevision, withSourcePositions = false, onCopy, extraAction }: { content: string; afterContent?: ReactNode; events: ExecutionEvent[]; runId?: string | null; running?: boolean; preloadSources?: boolean; variant?: CitationVariant; allowReplySources?: boolean; pairedRevision?: string; withSourcePositions?: boolean; onCopy?: (content: string) => void | Promise<void>; extraAction?: ReactNode }) {
  const { locale, t } = useI18n();
  const copy = useMemo(() => citationCopy(locale), [locale]);
  const answers = useContext(AnswerHistoryContext);
  const returning = useContext(CanvasCitationReturnContext);
  const [history, setHistory] = useState<{ runId?: string | null; status: HistoryStatus; events: ExecutionEvent[] }>({ status: "idle", events: [] });
  const historyStatus = history.runId === runId ? history.status : "idle";
  const historyPending = Boolean(runId && !running && historyStatus !== "ready");
  const positionedRun = useContext(PositionedMessageContext);
  const selectSources = useMemo(() => createCitationSourceSelector(), []);
  const threadId = useContext(CitationThreadContext);
  const collected = useMemo(() => selectSources(events, history.runId === runId ? history.events : noEvents), [events, history.events, history.runId, runId, selectSources]);
  const sources = useMemo(() => collected.map(source => scopeAnswerEvidence(source, threadId)), [collected, threadId]);
  const replies = useCitedReplies(sources, allowReplySources && !running && variant === "answer" ? runId : null, locale === "zh", pairedRevision);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [copyState, setCopyState] = useState<"idle" | "copying" | "copied" | "failed">("idle");
  useEffect(() => {
    if (copyState !== "copied") return;
    const timer = setTimeout(() => setCopyState("idle"), 1800);
    return () => clearTimeout(timer);
  }, [copyState]);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const responseRef = useRef<HTMLDivElement>(null);
  // Read the markers already resolved by MarkdownContent. Streaming uses the
  // retrieved total until the reply settles, without a second Markdown parse.
  const [orderedEvents, setOrderedEvents] = useState<string[]>([]);
  const [citedEvents, setCitedEvents] = useState<Set<string> | null>(null);
  useLayoutEffect(() => {
    if (running || !sources.length || variant === "thinking") return;
    const ids = new Set<string>();
    let unresolved = false;
    for (const marker of renderedMarkers(responseRef.current, variant)) {
      if (marker.dataset.citationEvent) ids.add(marker.dataset.citationEvent);
      else unresolved = true;
    }
    setOrderedEvents([...ids]);
    setCitedEvents(unresolved ? null : ids);
  }, [running, sources, content, variant]);
  const previewId = useId();

  const cancelClose = useCallback(() => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  }, []);
  const dismiss = useCallback(() => {
    cancelClose();
    setPreview(null);
  }, [cancelClose]);
  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimer.current = setTimeout(() => setPreview((current) => current?.pinned || document.querySelector("dialog:modal") ? current : null), 180);
  }, [cancelClose]);
  useEffect(() => () => cancelClose(), [cancelClose]);

  const loadHistory = useCallback(() => {
    if (!runId || running || historyStatus === "loading") return;
    setHistory({ runId, status: "loading", events: [] });
    void loadRunCitations(runId).then(
      (loaded) => setHistory({ runId, status: "ready", events: loaded }),
      () => setHistory({ runId, status: "error", events: [] }),
    );
  }, [runId, running, historyStatus]);

  useEffect(() => {
    if (!preloadSources || !runId || running || historyStatus !== "idle") return;
    let active = true;
    queueMicrotask(() => { if (active) loadHistory(); });
    return () => { active = false; };
  }, [preloadSources, runId, running, historyStatus, loadHistory]);

  useLayoutEffect(() => {
    if (!returning) return;
    if (sources.some(source => source.eventId === returning.eventId) ||
        !runId || running || historyStatus === "ready" || historyStatus === "error") {
      returning.settled();
    } else if (historyStatus === "idle") {
      loadHistory();
    }
  }, [returning, sources, runId, running, historyStatus, loadHistory]);

  const copyResponse = async () => {
    if (!onCopy || copyState === "copying") return;
    setCopyState("copying");
    try {
      await onCopy(await portableRunMarkdown(content, [...events, ...history.events], runId, locale));
      setCopyState("copied");
    } catch { setCopyState("failed"); }
  };

  const showPreview = useCallback((source: CitationSource | null, href: string, anchor: HTMLElement, pinned: boolean) => {
    cancelClose();
    setPreview(current => !pinned && (current?.pinned || current?.anchor === anchor)
      ? current : { source, href, anchor, openedAt: anchor, pinned });
    if (pinned && !source) loadHistory();
  }, [cancelClose, loadHistory]);

  const renderLink = useCallback(({ href = "", children }: { href?: string; children: ReactNode }) => {
    const source = resolveCitationSource(href, sources);
    const reply = source && replies.get(source.eventId);
    const step = reply?.step;
    const explicit = citationIdFromHref(href);
    if (!source && !explicit && !isInternalCitationUrl(href)) return undefined;
    return <button
      type="button"
      className={`citation-inline ${source || historyPending ? "" : "citation-unmatched"}`}
      data-citation-href={href}
      data-citation-id={explicit ?? source?.ids[0]}
      data-citation-number={source?.number}
      data-citation-event={source?.eventId}
      aria-label={source ? `${copy.open} ${source.number}: ${source.kind === "human_answer" ? sourceKind(source, copy, answers, locale) + " · " : ""}${step ? step.label + " · " + step.title : reply?.pairLabel || sourceTitle(source, copy)}` : historyPending ? copy.loadSources : copy.missing}
      aria-haspopup="dialog"
      // Closing a keyboard preview can uncover a marker under a stationary
      // pointer. Wait for actual pointer motion before previewing it again.
      onPointerMove={(event) => {
        if (event.pointerType !== "touch" && !window.matchMedia(sheetQuery).matches && !event.currentTarget.closest("dialog")) {
          showPreview(source, href, event.currentTarget, false);
        }
      }}
      onPointerLeave={scheduleClose}
      onClick={(event) => showPreview(source, href, event.currentTarget, true)}
    >
      {!explicit && <span className="citation-link-label">{children}</span>}
      <span className="citation-reference-number">
        {source?.kind === "human_answer" && <MessageSquare size={11} aria-hidden />}
        {source?.kind === "answer_quote" && <Quote size={11} aria-hidden />}
        {source?.number ?? "?"}
      </span>
    </button>;
  }, [sources, replies, historyPending, copy, showPreview, scheduleClose, answers, locale]);

  const stepIndex = preview?.pinned && !running ? orderedEvents.indexOf(preview.anchor.dataset.citationEvent ?? "") : -1;
  function stepTo(index: number) {
    if (!preview || !responseRef.current) return;
    const source = sources.find(item => item.eventId === orderedEvents[index]);
    if (!source) return;
    const markers = renderedMarkers(responseRef.current, variant);
    const start = markers.findIndex(marker => marker === preview.anchor);
    let nearest = -1;
    for (const [i, marker] of markers.entries()) {
      if (marker.dataset.citationEvent === source.eventId && (nearest < 0 || Math.abs(i - start) < Math.abs(nearest - start))) nearest = i;
    }
    const anchor = markers[nearest];
    if (!anchor) return;
    setPreview({ ...preview, source, href: anchor.dataset.citationHref ?? "", anchor });
  }

  const previewSource = preview && (resolveCitationSource(preview.href, sources)
    ?? (preview.source && scopeAnswerEvidence(preview.source, threadId)));
  return <div ref={responseRef} className="citation-response" data-history-status={historyStatus}>
    {content && <MarkdownContent
      content={content}
      variant={variant === "step" ? "artifact" : variant}
      withSourcePositions={withSourcePositions || Boolean(variant === "answer" && runId && runId === positionedRun)}
      remarkPlugins={citationPlugins}
      urlTransform={citationUrlTransform}
      renderLink={renderLink}
    />}
    {afterContent}
    {sources.length > 0 && <CitationSourceList replies={replies} citedEvents={running || variant === "thinking" ? null : citedEvents} sources={sources} copy={copy} locale={locale} responseRef={responseRef} variant={variant} defaultExpanded={!preloadSources && historyStatus === "ready"} />}
    {sources.length === 0 && runId && !running && (preloadSources || hasCitationReferences(content)) && <div className="citation-history">
      {historyStatus !== "ready" && <button className="citation-sources-toggle" disabled={historyStatus === "loading"} onClick={loadHistory}><BookOpen size={13} />{historyStatus === "loading" ? copy.loadingSources : historyStatus === "error" ? copy.retry : copy.loadSources}</button>}
      {historyStatus === "ready" && <p>{copy.noSources}</p>}
      {historyStatus === "error" && <p role="status">{copy.sourcesError}</p>}
    </div>}
    {onCopy && content && !running && <div className="assistant-actions" role="group" aria-label={locale === "zh" ? "回复操作" : "Reply actions"}>
      <button type="button" className="reply-copy" onClick={copyResponse} disabled={copyState === "copying"}
        data-copied={copyState === "copied" || undefined} title={t("Copy response")} aria-label={t("Copy response")}>
        {copyState === "copied" ? <Check size={16} aria-hidden/> : <CopyIcon size={16} aria-hidden/>}
        <span>{copyState === "copying" ? copy.copying : t("Copy")}</span>
      </button>
      <ReplyQuoteSources.Provider value={sources}>{extraAction}</ReplyQuoteSources.Provider>
      <span role="status" className={copyState === "failed" ? "reply-action-error" : "visually-hidden"}>
        {copyState === "failed" ? copy.copyFailed : copyState === "copied" ? t("Response copied") : ""}
      </span>
    </div>}
    {preview && <CitationPreview
      id={previewId}
      stepIndex={stepIndex}
      stepCount={orderedEvents.length}
      variant={variant}
      onStep={stepTo}
      preview={{ ...preview, source: previewSource }}
      reply={previewSource ? replies.get(previewSource.eventId) : undefined}
      onReopen={() => {
        const anchor = preview.anchor;
        if (!previewSource || anchor.dataset.citationEvent !== previewSource.eventId || !responseRef.current?.contains(anchor)) return;
        cancelClose();
        setPreview({ ...preview, source: previewSource, openedAt: anchor, returningToStep: true });
      }}
      copy={copy}
      locale={locale}
      onClose={dismiss}
      onPointerEnter={cancelClose}
      onPointerLeave={scheduleClose}
      historyStatus={historyStatus}
      historyPending={historyPending}
      onRetry={loadHistory}
    />}
  </div>;
});

function StepHeading({ step }: { step: CitedTaskStep }) {
  return <><span className="citation-step-number">{step.label}</span>{step.title}</>;
}

const CitationSourceList = memo(function CitationSourceList({ replies, citedEvents, sources, copy, locale, responseRef, variant, defaultExpanded = false }: {
  replies: ReadonlyMap<string, CitedReply>; citedEvents: Set<string> | null; sources: CitationSource[]; copy: Copy; locale: "en" | "zh"; responseRef: RefObject<HTMLDivElement | null>;
  variant: CitationVariant; defaultExpanded?: boolean;
}) {
  const answers = useContext(AnswerHistoryContext);
  const returning = useContext(CanvasCitationReturnContext);
  const restoreKey = returning?.entry === "list" ? sources.find(source => source.eventId === returning.eventId)?.key : undefined;
  const [expanded, setExpanded] = useState(defaultExpanded || Boolean(restoreKey));
  const [selected, setSelected] = useState<string | null>(restoreKey ?? null);
  const opening = useRef<HTMLElement | null>(null);
  // Both the list and an expanded quote can grow above the composer. Reveal
  // the controls as they arrive, keeping the heading of a long list in view.
  useLayoutEffect(() => {
    const row = opening.current;
    opening.current = null;
    const timeline = row?.closest<HTMLElement>(".conversation-scroll");
    if (!row || !timeline || !expanded) return;
    const observer = new ResizeObserver(() => {
      const bounds = timeline.getBoundingClientRect();
      const { top, bottom } = row.getBoundingClientRect();
      const delta = Math.min(top - bounds.top - 8, bottom - bounds.bottom + 8);
      if (delta > 0) timeline.scrollTop += delta;
    });
    observer.observe(row);
    const controller = new AbortController();
    const stop = () => { observer.disconnect(); controller.abort(); };
    for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      window.addEventListener(event, stop, { capture: true, passive: true, signal: controller.signal });
    }
    return stop;
  }, [expanded, selected]);
  useLayoutEffect(() => {
    if (restoreKey) { setExpanded(true); setSelected(restoreKey); }
  }, [restoreKey]);
  const listId = useId();
  const cited = citedEvents && sources.filter(source => citedEvents.has(source.eventId));
  const other = citedEvents && sources.filter(source => !citedEvents.has(source.eventId));
  const groups = cited && other
    ? [{ label: copy.cited, rows: cited }, { label: copy.otherSources, rows: other }].filter(group => group.rows.length)
    : [{ label: "", rows: sources }];
  const count = cited?.length || sources.length;
  const sourceNoun = count === 1 ? "source" : "sources";
  const label = locale === "zh"
    ? (cited?.length ? `引用了 ${count} 个来源` : `查看 ${count} 个来源`)
    : (cited?.length ? `${count} ${sourceNoun} cited` : `View ${count} ${sourceNoun}`);
  return <section className="citation-sources" aria-label={copy.sources}>
    <button className="citation-sources-toggle" aria-expanded={expanded} aria-controls={listId} onClick={event => {
      opening.current = !expanded && variant === "answer" ? event.currentTarget.closest("section") : null;
      setExpanded(!expanded);
    }}>
      <BookOpen size={15} aria-hidden />
      <span>{label}</span>
      <ChevronDown size={13} className={expanded ? "expanded" : ""} />
    </button>
    <div className="citation-collapse" data-expanded={expanded} aria-hidden={!expanded} inert={!expanded} id={listId}>
      <div className="citation-collapse-inner">
        <div className="citation-source-body">
          {groups.map(group => <div key={group.label}>
            {group.label && <p className="citation-group-label">{group.label}</p>}
            <ol className="citation-source-list" aria-label={group.label || copy.sources}>
              {group.rows.map((source) => {
                const open = selected === source.key;
                const reply = replies.get(source.eventId);
                const detailId = `${listId}-${source.number}`;
                return <li key={source.key} value={source.number} data-citation-event={source.eventId}>
                  <button className="citation-source-row" aria-expanded={open} aria-controls={detailId} onClick={event => {
                    opening.current = !open && (reply || source.kind === "answer_quote" || source.messageReference?.role === "assistant")
                      ? event.currentTarget.closest("li") : null;
                    setSelected(open ? null : source.key);
                  }}>
                    <span className="citation-list-number">{source.number}</span>
                    {reply ? <span className="citation-source-row-text citation-step-row">
                      <strong>{reply.step ? <StepHeading step={reply.step} /> : reply.pairLabel || sourceTitle(source, copy)}</strong>
                      {expanded && !open && <small>{replyExcerptPreview(source.snippet ?? "")}</small>}
                    </span> : <span className="citation-source-row-text"><strong>{sourceTitle(source, copy)}</strong><small>{source.publisher || sourceKind(source, copy, answers, locale)}{source.kind === "attachment" && source.pageNumber !== null && ` · ${citationPageLabel(source, locale === "zh")}`}{source.kind === "knowledge" && source.chunkIndex !== null ? ` · ${copy.chunk} ${source.chunkIndex + 1}` : ""}</small></span>}
                    <ChevronDown size={14} className={open ? "expanded" : ""} />
                  </button>
                  <div className="citation-collapse" data-expanded={open} aria-hidden={!open} inert={!open} id={detailId}>
                    <div className="citation-collapse-inner"><div className="citation-source-details"><SourceEvidence source={source} reply={reply} copy={copy} locale={locale} active={expanded && open}
                      cited={citedEvents?.has(source.eventId)} />
                      {expanded && open && variant !== "thinking" && <CitationMentions source={source} responseRef={responseRef} variant={variant} locale={locale} />}
                      <SourceActions source={source} />
                    </div></div>
                  </div>
                </li>;
              })}
            </ol>
          </div>)}
        </div>
      </div>
    </div>
  </section>;
});

export function SourceActions({ source, anchor, onLeave }: { source: CitationSource; anchor?: HTMLElement; onLeave?(): void }) {
  if (source.messageReference || source.kind === "answer_quote") return null;
  if (source.kind === "human_answer") return <AddCitationReference source={source} onStaged={onLeave} />;
  const canTrace = source.kind !== "other" && Boolean(source.snippet && source.runId && source.eventId);
  return <div className="citation-evidence-actions">
    {canTrace && <OriginalRetrieval pointer={{ run_id: source.runId, event_id: source.eventId }} attachment={source.kind === "attachment"} direct={!source.reused} anchor={anchor} onLeave={onLeave} />}
    <AddCitationReference source={source} onStaged={onLeave} />
  </div>;
}

function CitationPreview({ id, reply, onReopen, stepIndex, stepCount, onStep, preview, variant, copy, locale, onClose, onPointerEnter, onPointerLeave, historyStatus, historyPending, onRetry }: {
  id: string;
  reply?: CitedReply;
  onReopen(): void;
  stepIndex: number;
  stepCount: number;
  onStep(index: number): void;
  preview: Preview;
  variant: CitationVariant;
  copy: Copy;
  locale: "en" | "zh";
  onClose: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  historyStatus: HistoryStatus;
  historyPending: boolean;
  onRetry: () => void;
}) {
  const answers = useContext(AnswerHistoryContext);
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [compact, setCompact] = useState(() => window.matchMedia(sheetQuery).matches);
  // A preview opened inside a modal must join the browser's top layer too.
  const nested = Boolean(preview.openedAt.closest("dialog"));
  const sheet = (compact || nested) && preview.pinned;
  const [closing, setClosing] = useState(false);
  const [position, setPosition] = useState({ left: 12, top: 12, width: 360 });
  const { anchor, openedAt, pinned } = preview;
  const passage = useMemo(() => pinned && variant !== "thinking" ? citationMarkerExcerpt(anchor) : "", [pinned, variant, anchor]);
  const quotedText = reply?.part.excerpt ?? (preview.source?.messageReference ? preview.source.snippet : null);
  const directQuote = useMemo(() => Boolean(quotedText && passage &&
    (passage === quotedText || passage === replyExcerptPreview(quotedText).replace(/\s+/gu, " "))),
  [quotedText, passage]);
  const repeatsAnswer = preview.source?.kind === "human_answer" &&
    passage === preview.source.snippet?.trim().replace(/\s+/gu, " ");
  const passageLabel = variant === "step" ? (locale === "zh" ? "这一步的引用位置" : "Cited in this step")
    : variant === "artifact"
    ? (locale === "zh" ? "文稿中的引用位置" : "Cited in this document")
    : (locale === "zh" ? "回复中的引用位置" : "Cited in this answer");

  // The same source may appear several times. Associate the dialog with the selected occurrence.
  useLayoutEffect(() => {
    anchor.setAttribute("aria-controls", id);
    return () => anchor.removeAttribute("aria-controls");
  }, [anchor, id]);

  useEffect(() => {
    const query = window.matchMedia(sheetQuery);
    const changed = () => setCompact(query.matches);
    changed();
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);

  const finish = useCallback(() => {
    ref.current?.close();
    onClose();
    if (pinned && anchor.isConnected) {
      if (anchor !== openedAt) anchor.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      anchor.focus({ preventScroll: true });
    }
  }, [anchor, openedAt, pinned, onClose]);
  function close() {
    if (sheet && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) setClosing(true);
    else finish();
  }
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(finish, 160);
    return () => window.clearTimeout(timer);
  }, [closing, finish]);

  useLayoutEffect(() => {
    const element = ref.current!;
    if (sheet) element.showModal();
    else element.setAttribute("open", ""); // Hover previews must leave keyboard focus in the document.
    if (pinned) {
      const resume = preview.returningToStep && element.querySelector<HTMLButtonElement>(".citation-step-launch");
      if (resume) resume.focus();
      else closeRef.current?.focus({ preventScroll: true });
    }
    return () => element.close();
  }, [sheet, pinned, preview.returningToStep]);

  useLayoutEffect(() => {
    if (sheet) return;
    if (compact) { onClose(); return; }
    const element = ref.current!;
    let frame = 0;
    const measure = () => {
      if (document.querySelector("dialog:modal")) return;
      if (!openedAt.isConnected) { onClose(); return; }
      const bounds = openedAt.getBoundingClientRect();
      const margin = 12;
      const width = Math.min(376, window.innerWidth - margin * 2);
      const height = element.offsetHeight;
      const lastTop = Math.max(margin, window.innerHeight - margin - height);
      const below = bounds.bottom + 8;
      const top = below <= lastTop ? below : bounds.top - height - 8;
      setPosition({ left: Math.max(margin, Math.min(bounds.left, window.innerWidth - width - margin)), top: Math.max(margin, Math.min(lastTop, top)), width });
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    // IntersectionObserver accounts for nested scrolling and overflow clipping.
    const visibility = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting && !document.querySelector("dialog:modal")) onClose();
    });
    visibility.observe(openedAt);
    const resize = new ResizeObserver(schedule);
    resize.observe(openedAt);
    resize.observe(element);
    // A returning marker can move horizontally while the task pane slides away
    // without changing its own width or height.
    const timeline = openedAt.closest(".conversation-scroll");
    if (timeline) resize.observe(timeline);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      visibility.disconnect();
      resize.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [openedAt, sheet, compact, onClose]);

  useEffect(() => {
    if (sheet) return;
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector("dialog:modal")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        finish();
      } else if (event.key === "Tab" && pinned && !event.altKey && !event.metaKey && !event.ctrlKey) {
        const dialog = ref.current;
        if (!dialog || !(event.target instanceof HTMLElement) || !dialog.contains(event.target)) return;
        const controls = Array.from(dialog.querySelectorAll<HTMLElement>("button:enabled, a[href], summary, [tabindex]"))
          .filter(control => control.tabIndex >= 0 && control.getClientRects().length > 0 && !control.closest("[inert]"));
        const boundary = event.shiftKey ? controls[0] : controls[controls.length - 1];
        // Resume the browser's default Tab action from the current inline marker.
        if (event.target === boundary) finish();
      }
    };
    const outside = (event: PointerEvent) => {
      if (document.querySelector("dialog:modal")) return;
      if (event.target instanceof Node && !ref.current?.contains(event.target) && !anchor.contains(event.target)) onClose();
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("pointerdown", outside); };
  }, [anchor, sheet, pinned, finish, onClose]);

  function stepFrom(button: HTMLButtonElement, index: number) {
    const hadFocus = document.activeElement === button;
    flushSync(() => onStep(index));
    if (hadFocus && button.disabled) {
      button.parentElement?.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    }
  }

  return createPortal(<dialog
    ref={ref}
    id={id}
    aria-modal={sheet}
    aria-label={preview.source ? `${copy.open} ${preview.source.number}` : historyPending ? copy.loadSources : copy.missing}
    className="citation-preview"
    data-sheet={sheet}
    data-nested={nested || undefined}
    data-closing={closing}
    style={sheet ? undefined : position}
    onCancel={event => { if (event.target === event.currentTarget) { event.preventDefault(); close(); } }}
    onClick={event => { if (sheet && event.target === event.currentTarget) close(); }}
    onPointerEnter={onPointerEnter}
    onPointerLeave={onPointerLeave}
  >
    <header className="citation-preview-header">
      <div className="citation-preview-heading"><span className="citation-preview-kind"><SourceIcon kind={preview.source?.kind ?? "other"} />
        <span>{preview.source ? `${sourceKind(preview.source, copy, answers, locale)} · ${preview.source.number}` : historyPending ? copy.loadSources : copy.missing}
          {preview.source?.kind === "web" && preview.source.url && <> · <bdi>{preview.source.publisher}</bdi></>}</span></span>
        {preview.source && <h3>{reply?.step ? <StepHeading step={reply.step} /> : reply?.pairLabel || sourceTitle(preview.source, copy)}</h3>}
      </div>
      <button ref={closeRef} onClick={close} aria-label={copy.close}><X size={15} /></button>
      {stepIndex >= 0 && stepCount > 1 && <div className="citation-preview-steps">
        <button type="button" aria-label={locale === "zh" ? "上一个来源" : "Previous source"} disabled={stepIndex === 0} onClick={event => stepFrom(event.currentTarget, stepIndex - 1)}><ChevronLeft size={16} aria-hidden /></button>
        <span role="status">{stepIndex + 1} / {stepCount}</span>
        <button type="button" aria-label={locale === "zh" ? "下一个来源" : "Next source"} disabled={stepIndex + 1 === stepCount} onClick={event => stepFrom(event.currentTarget, stepIndex + 1)}><ChevronRight size={16} aria-hidden /></button>
      </div>}
    </header>
    <div key={preview.source?.eventId} className="citation-preview-body">
      {passage && !directQuote && !repeatsAnswer && <div className="citation-preview-passage" role="group" aria-label={passageLabel}>
        <small>{passageLabel}</small>
        <p>{passage}</p>
      </div>}
      {preview.source ? <>
        <SourceEvidence source={preview.source} reply={reply} directQuote={directQuote} onReopen={onReopen} anchor={preview.anchor}
          copy={copy} locale={locale} active={pinned} closing={closing} onLeavePreview={() => flushSync(onClose)} />
        {preview.pinned && <SourceActions source={preview.source} anchor={preview.anchor} onLeave={() => flushSync(onClose)} />}
      </> : <div className="citation-missing-message" role="status"><p>{historyStatus === "loading" ? copy.loadingSources : historyStatus === "error" ? copy.sourcesError : historyPending ? copy.pendingSource : copy.missingDetail}</p>{historyStatus === "error" && <button className="citation-sources-toggle" onClick={onRetry}>{copy.retry}</button>}</div>}
    </div>
  </dialog>, document.body);
}

function SourceEvidence({ source, reply, cited, directQuote, onReopen, copy, locale, anchor, active, closing, onLeavePreview }: {
  source: CitationSource; reply?: CitedReply; cited?: boolean; directQuote?: boolean; closing?: boolean; onReopen?(): void;
  anchor?: HTMLElement; copy: Copy; locale: "en" | "zh"; active: boolean; onLeavePreview?: () => void;
}) {
  const threadId = useContext(CitationThreadContext);
  const renderCorrection = useContext(SentCitationContext);
  if (source.kind === "human_answer" || source.kind === "answer_quote" || source.messageReference) {
    const zh = locale === "zh";
    const id = anchor?.dataset.citationId ?? source.ids[0];
    const markers = id && anchor?.closest(".markdown-content")?.querySelectorAll(`[data-citation-id="${CSS.escape(id)}"]`);
    const occurrence = markers && anchor ? Math.max(0, Array.from(markers).indexOf(anchor)) : 0;
    const citation = id ? { id, occurrence } : undefined;
    if (source.kind === "answer_quote") {
      const pointer = source.quoteReference;
      if (!pointer || pointer.threadId !== threadId) return <p className="citation-no-excerpt">{copy.unavailable}</p>;
      if (!active) return <p className="citation-no-excerpt">{zh ? "点击查看你当时选中的原文。" : "Click to see the passage you selected."}</p>;
      // A source listed without an inline marker leads back to the question.
      return <AnswerQuoteEvidence key={source.eventId} pointer={pointer} citation={anchor || cited ? citation : undefined} zh={zh}
        closing={closing} onLeave={onLeavePreview} />;
    }
    if (source.kind === "human_answer") {
      const answer = source.answerReference;
      if (!answer || answer.threadId !== threadId) return <p className="citation-no-excerpt">{copy.unavailable}</p>;
      const params = new URLSearchParams({ thread: threadId, run: answer.runId,
        ...(answer.original ? { speaker: "user" } : { question: answer.inputId }),
        fromThread: threadId, fromRun: source.runId, fromSpeaker: "assistant" });
      if (citation) {
        params.set("fromCite", citation.id);
        params.set("fromOccurrence", String(citation.occurrence));
      }
      return <>
        <small className="citation-excerpt-label">{answer.truncated ? (zh ? "回答节选 · 前 1200 字" : "Answer excerpt · first 1,200 characters")
          : (zh ? "已保存的回答" : "Saved answer")}</small>
        <blockquote className="citation-excerpt">{source.snippet}</blockquote>
        <footer className="citation-evidence-footer"><time dateTime={answer.answeredAt}>{new Date(answer.answeredAt).toLocaleString(zh ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" })}</time>
          <Link href={`/studio?${params}`} scroll={false} onClick={onLeavePreview}><MessageSquare size={13} />{answer.original ? (zh ? "查看更正" : "View update") : (zh ? "查看原提问" : "View original question")}</Link>
        </footer>
      </>;
    }
    const pointer = source.messageReference!;
    const step = reply?.step;
    const date = source.messageCreatedAt && new Date(source.messageCreatedAt);
    return <>
      <div className="citation-excerpt-heading">
        <small className="citation-excerpt-label">{directQuote ? (zh ? "回复引用的原文" : "Quoted in this answer")
          : step ? (zh ? "步骤原文" : "Step excerpt") : (zh ? "引用的发言" : "Quoted message")}</small>
        {step && active && <button type="button" className="citation-step-launch" aria-controls="studio-canvas-panel"
          onClick={event => {
            const trigger = anchor ?? event.currentTarget;
            onLeavePreview?.();
            step.view(trigger, onReopen);
          }}>
          <ListChecks size={15} aria-hidden />{zh ? "查看这一步" : "View step"}
        </button>}
      </div>
      <QuotedPassage className="citation-excerpt" pointer={pointer} text={source.snippet ?? ""} active={active} onLeave={onLeavePreview}/>
      {active && !closing && !step && !reply?.pairLabel && renderCorrection?.(source, onLeavePreview)}
      <footer className="citation-evidence-footer"><span>{pointer.role === "user" ? (zh ? "用户" : "User") : (zh ? "助手" : "Assistant")}
        {date && Number.isFinite(date.valueOf()) && <> · <time dateTime={source.messageCreatedAt}>{date.toLocaleString(zh ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" })}</time></>}</span>
        {active && reply && <AskAboutQuote part={reply.part} closing={closing} onLeave={onLeavePreview} />}
        <Link href={messageReferenceHref(pointer, threadId ? { threadId, runId: source.runId, speaker: "assistant", citation } : undefined)}
          scroll={false} onClick={onLeavePreview} aria-label={zh ? "查看原消息" : "Open original message"}>
          <MessageSquare size={13} aria-hidden />{zh ? "查看原消息" : reply ? "Original message" : "Open original message"}
        </Link>
      </footer>
    </>;
  }
  const readable = threadId && (source.kind === "attachment" || (source.kind === "knowledge" && source.sourceId && source.documentId && source.chunkIndex !== null)) && source.snippet && source.runId && source.eventId;
  const retrieved = Number.isNaN(Date.parse(source.retrievedAt)) ? null : new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(source.retrievedAt));
  return <>
    <div className="citation-evidence-meta">
      {source.documentId && <span data-document-id={source.documentId}><FileText size={12} />{copy.document} · {sourceTitle(source, copy)}</span>}
      {source.pageNumber !== null && <span>{citationPageLabel(source, locale === "zh")}</span>}
      {source.chunkIndex !== null && <span>{copy.chunk} {source.chunkIndex + 1}</span>}
    </div>
    <div className="citation-excerpt-heading"><small className="citation-excerpt-label">{source.kind === "attachment" ? copy.selectedExcerpt : copy.excerpt}</small>
      {readable && <DocumentPassageButton key={JSON.stringify([threadId, source.runId, source.eventId])} threadId={threadId} source={source} zh={locale === "zh"} onLeavePreview={onLeavePreview}/>}
    </div>
    {source.snippet ? <blockquote className="citation-excerpt">{source.snippet}</blockquote> : <p className="citation-no-excerpt">{copy.noExcerpt}</p>}
    <footer className="citation-evidence-footer">
      {source.url ? <a href={source.url} target="_blank" rel="noreferrer noopener"><ExternalLink size={12} />{copy.original}</a> : !readable && <span><Link2 size={12} />{copy.unavailable}</span>}
      {retrieved && <time dateTime={source.retrievedAt} title={`${source.kind === "attachment" ? copy.firstCited : copy.retrievedAt}: ${retrieved}`}>{source.kind === "attachment" ? copy.firstCited + " " : source.reused && (locale === "zh" ? "沿用之前的来源 · 原检索时间 " : "From an earlier answer · Originally retrieved ")}{retrieved}</time>}
    </footer>
  </>;
}

function sourceTitle(source: CitationSource, copy: Copy) {
  return source.kind === "answer_quote" ? copy.quotedReply : source.title || copy.unknownTitle;
}

function SourceIcon({ kind }: { kind: CitationSource["kind"] }) {
  if (kind === "answer_quote") return <Quote size={13} aria-hidden />;
  return kind === "human_answer" || kind === "conversation_message" ? <MessageSquare size={13} /> : kind === "knowledge" ? <BookOpen size={13} /> : kind === "web" ? <Globe2 size={13} /> : <FileText size={13} />;
}

function sourceKind(source: CitationSource, copy: Copy, answers: AnswerHistory, locale: "zh" | "en") {
  if (source.kind === "answer_quote") return copy.earlierReply;
  if (source.answerReference) return answerTitle(source.answerReference, answers, locale === "zh", copy.confirmedAnswer);
  return source.kind === "human_answer" ? copy.confirmedAnswer : source.kind === "conversation_message" ? copy.conversation : source.kind === "attachment" ? copy.attachment : source.kind === "knowledge" ? copy.knowledge : source.kind === "web" ? copy.web : copy.other;
}
