"use client";

import type { ExecutionEvent } from "@alcuin/contracts";
import { BookOpen, ChevronDown, Copy as CopyIcon, MessageSquare, ExternalLink, FileText, Globe2, Link2, X } from "lucide-react";
import { memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { defaultUrlTransform } from "react-markdown";

import Link from "next/link";
import { messageReferenceHref } from "../message-search-location";
import { PositionedMessageContext } from "../studio-location";
import { MarkdownContent } from "@/shared/components/markdown-content";
import { useI18n } from "@/shared/lib/i18n";
import { hasCitationReferences } from "./citation-cache";
import { loadRunCitations } from "./citation-access";
import { portableRunMarkdown } from "./portable-run-markdown";
import { CanvasCitationReturnContext, OriginalRetrieval } from "./citation-navigation";
import { AddCitationReference } from "./citation-followup";
import { CitationThreadContext, DocumentPassageButton } from "./citation-document";
import { citationCopy } from "./citation-copy";
import { isInternalCitationUrl, citationPageLabel, citationIdFromHref, createCitationSourceSelector, remarkCitationMarkers, resolveCitationSource, type CitationSource } from "./citation-model";
import "./citation-evidence.css";

type Copy = ReturnType<typeof citationCopy>;
type Preview = { source: CitationSource | null; href: string; anchor: HTMLElement; pinned: boolean };
type HistoryStatus = "idle" | "loading" | "ready" | "error";
const sheetQuery = "(max-width: 820px)";
const citationPlugins = [remarkCitationMarkers];
const noEvents: ExecutionEvent[] = [];
const citationUrlTransform = (url: string) => citationIdFromHref(url) || isInternalCitationUrl(url) ? url : defaultUrlTransform(url);

export const CitationResponse = memo(function CitationResponse({ content, afterContent, events, runId, running = false, preloadSources = false, variant = "answer", withSourcePositions = false, onCopy }: { content: string; afterContent?: ReactNode; events: ExecutionEvent[]; runId?: string | null; running?: boolean; preloadSources?: boolean; variant?: "answer" | "thinking" | "artifact"; withSourcePositions?: boolean; onCopy?: (content: string) => void | Promise<void> }) {
  const { locale, t } = useI18n();
  const copy = useMemo(() => citationCopy(locale), [locale]);
  const returning = useContext(CanvasCitationReturnContext);
  const [history, setHistory] = useState<{ runId?: string | null; status: HistoryStatus; events: ExecutionEvent[] }>({ status: "idle", events: [] });
  const historyStatus = history.runId === runId ? history.status : "idle";
  const historyPending = Boolean(runId && !running && historyStatus !== "ready");
  const positionedRun = useContext(PositionedMessageContext);
  const selectSources = useMemo(() => createCitationSourceSelector(), []);
  const sources = useMemo(() => selectSources(events, history.runId === runId ? history.events : noEvents), [events, history.events, history.runId, runId, selectSources]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [copying, setCopying] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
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
    if (!onCopy || copying) return;
    setCopying(true);
    setCopyFailed(false);
    try { await onCopy(await portableRunMarkdown(content, [...events, ...history.events], runId, locale)); }
    catch { setCopyFailed(true); }
    finally { setCopying(false); }
  };

  const showPreview = useCallback((source: CitationSource | null, href: string, anchor: HTMLElement, pinned: boolean) => {
    cancelClose();
    setPreview((current) => !pinned && current?.pinned ? current : { source, href, anchor, pinned });
    if (pinned && !source) loadHistory();
  }, [cancelClose, loadHistory]);

  const previewHref = preview?.href;
  const renderLink = useCallback(({ href = "", children }: { href?: string; children: ReactNode }) => {
    const source = resolveCitationSource(href, sources);
    const explicit = citationIdFromHref(href);
    if (!source && !explicit && !isInternalCitationUrl(href)) return undefined;
    return <button
      type="button"
      className={`citation-inline ${source || historyPending ? "" : "citation-unmatched"}`}
      data-citation-id={explicit ?? source?.ids[0]}
      data-citation-number={source?.number}
      data-citation-event={source?.eventId}
      aria-label={source ? `${copy.open} ${source.number}: ${source.title || copy.unknownTitle}` : historyPending ? copy.loadSources : copy.missing}
      aria-haspopup="dialog"
      aria-controls={previewHref === href ? previewId : undefined}
      data-preview-id={`${previewId}-${href}`}
      onPointerEnter={(event) => { if (event.pointerType !== "touch" && !window.matchMedia(sheetQuery).matches) showPreview(source, href, event.currentTarget, false); }}
      onPointerLeave={scheduleClose}
      onClick={(event) => showPreview(source, href, event.currentTarget, true)}
    >
      {!explicit && <span className="citation-link-label">{children}</span>}
      <span className="citation-reference-number">{source?.number ?? "?"}</span>
    </button>;
  }, [sources, historyPending, copy, previewHref, previewId, showPreview, scheduleClose]);

  return <div className="citation-response" data-history-status={historyStatus}>
    {content && <MarkdownContent
      content={content}
      variant={variant}
      withSourcePositions={withSourcePositions || Boolean(variant === "answer" && runId && runId === positionedRun)}
      remarkPlugins={citationPlugins}
      urlTransform={citationUrlTransform}
      renderLink={renderLink}
    />}
    {afterContent}
    {sources.length > 0 && <CitationSourceList sources={sources} copy={copy} locale={locale} defaultExpanded={!preloadSources && historyStatus === "ready"} />}
    {sources.length === 0 && runId && !running && (preloadSources || hasCitationReferences(content)) && <div className="citation-history">
      {historyStatus !== "ready" && <button className="citation-sources-toggle" disabled={historyStatus === "loading"} onClick={loadHistory}><BookOpen size={13} />{historyStatus === "loading" ? copy.loadingSources : historyStatus === "error" ? copy.retry : copy.loadSources}</button>}
      {historyStatus === "ready" && <p>{copy.noSources}</p>}
      {historyStatus === "error" && <p role="status">{copy.sourcesError}</p>}
    </div>}
    {onCopy && content && !running && <div className="assistant-actions"><button onClick={copyResponse} disabled={copying} aria-label={t("Copy response")}><CopyIcon size={13} />{copying ? copy.copying : t("Copy")}</button>{copyFailed && <span role="status">{copy.copyFailed}</span>}</div>}
    {preview && <CitationPreview
      id={previewId}
      preview={{ ...preview, source: resolveCitationSource(preview.href, sources) ?? preview.source }}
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

export const CitationSourceList = memo(function CitationSourceList({ sources, copy, locale, defaultExpanded = false }: { sources: CitationSource[]; copy: Copy; locale: "en" | "zh"; defaultExpanded?: boolean }) {
  const returning = useContext(CanvasCitationReturnContext);
  const restoreKey = returning?.entry === "list" ? sources.find(source => source.eventId === returning.eventId)?.key : undefined;
  const [expanded, setExpanded] = useState(defaultExpanded || Boolean(restoreKey));
  const [selected, setSelected] = useState<string | null>(restoreKey ?? null);
  useLayoutEffect(() => {
    if (restoreKey) { setExpanded(true); setSelected(restoreKey); }
  }, [restoreKey]);
  const listId = useId();
  return <section className="citation-sources" aria-label={copy.sources}>
    <button className="citation-sources-toggle" aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(!expanded)}>
      <span className="citation-source-icons" aria-hidden="true">
        {sources.slice(0, 3).map((source) => <span key={source.key}><SourceIcon kind={source.kind} /></span>)}
      </span>
      <span>{copy.sources}</span><span className="citation-count">{sources.length}</span>
      <ChevronDown size={13} className={expanded ? "expanded" : ""} />
    </button>
    <div className="citation-collapse" data-expanded={expanded} aria-hidden={!expanded} inert={!expanded} id={listId}>
      <div className="citation-collapse-inner">
        <div className="citation-source-body">
          {sources.every(source => source.kind !== "attachment" && !source.messageReference) && <p className="citation-source-note">{copy.note}</p>}
          <ol className="citation-source-list">
            {sources.map((source) => {
              const open = selected === source.key;
              const detailId = `${listId}-${source.number}`;
              return <li key={source.key} data-citation-event={source.eventId}>
                <button className="citation-source-row" aria-expanded={open} aria-controls={detailId} onClick={() => setSelected(open ? null : source.key)}>
                  <span className="citation-list-number">{source.number}</span>
                  <span className="citation-source-row-text"><strong>{source.title || copy.unknownTitle}</strong><small>{source.publisher || sourceKind(source, copy)}{source.kind === "attachment" && source.pageNumber !== null && ` · ${citationPageLabel(source, locale === "zh")}`}{source.kind === "knowledge" && source.chunkIndex !== null ? ` · ${copy.chunk} ${source.chunkIndex + 1}` : ""}</small></span>
                  <ChevronDown size={14} className={open ? "expanded" : ""} />
                </button>
                <div className="citation-collapse" data-expanded={open} aria-hidden={!open} inert={!open} id={detailId}>
                  <div className="citation-collapse-inner"><div className="citation-source-details"><SourceEvidence source={source} copy={copy} locale={locale} />
                    <SourceActions source={source} />
                  </div></div>
                </div>
              </li>;
            })}
          </ol>
        </div>
      </div>
    </div>
  </section>;
});

function SourceActions({ source, anchor, onLeave }: { source: CitationSource; anchor?: HTMLElement; onLeave?(): void }) {
  if (source.messageReference) return null;
  const canTrace = source.kind !== "other" && Boolean(source.snippet && source.runId && source.eventId);
  return <div className="citation-evidence-actions">
    {canTrace && <OriginalRetrieval pointer={{ run_id: source.runId, event_id: source.eventId }} attachment={source.kind === "attachment"} direct={!source.reused} anchor={anchor} onLeave={onLeave} />}
    <AddCitationReference source={source} onStaged={onLeave} />
  </div>;
}

function CitationPreview({ id, preview, copy, locale, onClose, onPointerEnter, onPointerLeave, historyStatus, historyPending, onRetry }: {
  id: string;
  preview: Preview;
  copy: Copy;
  locale: "en" | "zh";
  onClose: () => void;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  historyStatus: HistoryStatus;
  historyPending: boolean;
  onRetry: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [compact, setCompact] = useState(() => window.matchMedia(sheetQuery).matches);
  const sheet = compact && preview.pinned;
  const [closing, setClosing] = useState(false);
  const [position, setPosition] = useState({ left: 12, top: 12, width: 360 });
  const { anchor, pinned } = preview;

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
    if (pinned && anchor.isConnected) anchor.focus({ preventScroll: true });
  }, [anchor, pinned, onClose]);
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
    if (pinned) closeRef.current?.focus({ preventScroll: true });
    return () => element.close();
  }, [sheet, pinned, anchor]);

  useLayoutEffect(() => {
    if (sheet) return;
    if (compact) { onClose(); return; }
    const element = ref.current!;
    let frame = 0;
    const measure = () => {
      if (document.querySelector("dialog:modal")) return;
      if (!anchor.isConnected) { onClose(); return; }
      const bounds = anchor.getBoundingClientRect();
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
    visibility.observe(anchor);
    const resize = new ResizeObserver(schedule);
    resize.observe(anchor);
    resize.observe(element);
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
  }, [anchor, sheet, compact, onClose]);

  useEffect(() => {
    if (sheet) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog:modal")) {
        event.preventDefault();
        finish();
      }
    };
    const outside = (event: PointerEvent) => {
      if (document.querySelector("dialog:modal")) return;
      if (event.target instanceof Node && !ref.current?.contains(event.target) && !anchor.contains(event.target)) onClose();
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("pointerdown", outside); };
  }, [anchor, sheet, finish, onClose]);

  return createPortal(<dialog
    ref={ref}
    id={id}
    aria-modal={sheet}
    aria-label={preview.source ? `${copy.open} ${preview.source.number}` : historyPending ? copy.loadSources : copy.missing}
    className="citation-preview"
    data-sheet={sheet}
    data-closing={closing}
    style={sheet ? undefined : position}
    onCancel={event => { if (event.target === event.currentTarget) { event.preventDefault(); close(); } }}
    onClick={event => { if (sheet && event.target === event.currentTarget) close(); }}
    onPointerEnter={onPointerEnter}
    onPointerLeave={onPointerLeave}
  >
    <header className="citation-preview-header">
      <div><span className="citation-preview-kind"><SourceIcon kind={preview.source?.kind ?? "other"} />{preview.source ? `${sourceKind(preview.source, copy)} · ${preview.source.number}` : historyPending ? copy.loadSources : copy.missing}</span>
        {preview.source && <h3>{preview.source.title || copy.unknownTitle}</h3>}
      </div>
      <button ref={closeRef} onClick={close} aria-label={copy.close}><X size={15} /></button>
    </header>
    <div className="citation-preview-body">
      {preview.source ? <>
        <SourceEvidence source={preview.source} anchor={preview.anchor} copy={copy} locale={locale} onLeavePreview={() => flushSync(onClose)} />
        {preview.pinned && <SourceActions source={preview.source} anchor={preview.anchor} onLeave={() => flushSync(onClose)} />}
      </> : <div className="citation-missing-message" role="status"><p>{historyStatus === "loading" ? copy.loadingSources : historyStatus === "error" ? copy.sourcesError : historyPending ? copy.pendingSource : copy.missingDetail}</p>{historyStatus === "error" && <button className="citation-sources-toggle" onClick={onRetry}>{copy.retry}</button>}</div>}
    </div>
  </dialog>, document.body);
}

function SourceEvidence({ source, copy, locale, anchor, onLeavePreview }: { source: CitationSource; anchor?: HTMLElement; copy: Copy; locale: "en" | "zh"; onLeavePreview?: () => void }) {
  const threadId = useContext(CitationThreadContext);
  if (source.messageReference) {
    const pointer = source.messageReference;
    const id = anchor?.dataset.citationId ?? source.ids[0];
    const markers = id && anchor?.closest(".markdown-content")?.querySelectorAll(`[data-citation-id="${CSS.escape(id)}"]`);
    const occurrence = markers && anchor ? Math.max(0, Array.from(markers).indexOf(anchor)) : 0;
    const citation = id ? { id, occurrence } : undefined;
    const date = source.messageCreatedAt && new Date(source.messageCreatedAt);
    const zh = locale === "zh";
    return <>
      <div className="citation-excerpt-heading"><small className="citation-excerpt-label">{zh ? "引用的发言" : "Quoted message"}</small></div>
      <blockquote className="citation-excerpt">{source.snippet}</blockquote>
      <footer className="citation-evidence-footer"><span>{pointer.role === "user" ? (zh ? "用户" : "User") : (zh ? "助手" : "Assistant")}
        {date && Number.isFinite(date.valueOf()) && <> · <time dateTime={source.messageCreatedAt}>{date.toLocaleString(zh ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" })}</time></>}</span>
        <Link href={messageReferenceHref(pointer, threadId ? { threadId, runId: source.runId, speaker: "assistant", citation } : undefined)}
          scroll={false} onClick={onLeavePreview}><MessageSquare size={13} />{zh ? "查看原消息" : "Open original message"}</Link>
      </footer>
    </>;
  }
  const readable = threadId && (source.kind === "attachment" || (source.kind === "knowledge" && source.sourceId && source.documentId && source.chunkIndex !== null)) && source.snippet && source.runId && source.eventId;
  const retrieved = Number.isNaN(Date.parse(source.retrievedAt)) ? null : new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(source.retrievedAt));
  return <>
    <div className="citation-evidence-meta">
      {source.documentId && <span data-document-id={source.documentId}><FileText size={12} />{copy.document} · {source.title || copy.unknownTitle}</span>}
      {source.pageNumber !== null && <span>{citationPageLabel(source, locale === "zh")}</span>}
      {source.chunkIndex !== null && <span>{copy.chunk} {source.chunkIndex + 1}</span>}
    </div>
    <div className="citation-excerpt-heading"><small className="citation-excerpt-label">{source.kind === "attachment" ? copy.selectedExcerpt : copy.excerpt}</small>
      {readable && <DocumentPassageButton key={JSON.stringify([threadId, source.runId, source.eventId])} threadId={threadId} source={source} zh={locale === "zh"} onLeavePreview={onLeavePreview}/>}
    </div>
    {source.snippet ? <blockquote className="citation-excerpt">{source.snippet}</blockquote> : <p className="citation-no-excerpt">{copy.noExcerpt}</p>}
    {source.kind !== "attachment" && <p className="citation-excerpt-note">{copy.excerptNote}</p>}
    <footer className="citation-evidence-footer">
      {source.url ? <a href={source.url} target="_blank" rel="noreferrer noopener"><ExternalLink size={12} />{copy.original}</a> : !readable && <span><Link2 size={12} />{copy.unavailable}</span>}
      {retrieved && <time dateTime={source.retrievedAt} title={`${source.kind === "attachment" ? copy.firstCited : copy.retrievedAt}: ${retrieved}`}>{source.kind === "attachment" ? copy.firstCited + " " : source.reused && (locale === "zh" ? "沿用之前的来源 · 原检索时间 " : "From an earlier answer · Originally retrieved ")}{retrieved}</time>}
    </footer>
  </>;
}

function SourceIcon({ kind }: { kind: CitationSource["kind"] }) {
  return kind === "conversation_message" ? <MessageSquare size={13} /> : kind === "knowledge" ? <BookOpen size={13} /> : kind === "web" ? <Globe2 size={13} /> : <FileText size={13} />;
}

function sourceKind(source: CitationSource, copy: Copy) {
  return source.kind === "conversation_message" ? copy.conversation : source.kind === "attachment" ? copy.attachment : source.kind === "knowledge" ? copy.knowledge : source.kind === "web" ? copy.web : copy.other;
}
