"use client";

import { CitationThreadContext } from "@/features/studio/citations/citation-document";
import type { ExecutionEvent, Run } from "@alcuin/contracts";
import { ArrowDownToLine, ArrowLeft, ArrowUpRight, Check, Clock3, FileText, MessageCircle, RefreshCw, Search, ShieldCheck, Wrench } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { gsap } from "gsap";
import { useGSAP } from "@gsap/react";
import { alcuinApi } from "@/shared/lib/api";
import { StatusPill } from "@/shared/components/ui";
import { useI18n } from "@/shared/lib/i18n";
import { CitationResponse, collectCitationSources } from "@/features/studio/citations";
import { buildRunReceipt, collectReceiptArtifacts, exportRunReceiptMarkdown, filterRuns, mergeRecordSnapshot, pendingRequests, shouldPollRecord, type RecordSnapshot, RUN_FILTERS, runDurationMs, syncRecordStatus, type RunFilter } from "./run-receipt-model";
import { receiptCopy } from "./run-receipt-copy";
import "./run-receipts.css";

gsap.registerPlugin(useGSAP);
const EMPTY_EVENTS: ExecutionEvent[] = [];
type Detail = { id: string | null; status: "loading" | "ready" | "error"; snapshot?: RecordSnapshot };

export function RunsView({ runs }: { runs: Run[] }) {
  const { locale, t } = useI18n();
  const copy = receiptCopy(locale);
  const [records, setRecords] = useState(runs);
  const [attentionRows, setAttentionRows] = useState<Run[]>([]);
  const [nextCursor, setNextCursor] = useState<string>();
  const [failedPage, setFailedPage] = useState<{ before?: string }>();
  const queryRef = useRef("");
  const [query, setQuery] = useState("");
  const params = useSearchParams();
  const filter = RUN_FILTERS.find(value => value === params.get("filter")) ?? "all";
  const [selected, setSelected] = useState<string | null>(filter === "needs_attention" ? null : runs[0]?.id ?? null);
  const [detail, setDetail] = useState<Detail>({ id: null, status: "loading" });
  const [revision, setRevision] = useState(0);
  const [mobileDetail, setMobileDetail] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [listError, setListError] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  const refreshRef = useRef<AbortController | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const returnToRecord = useRef<string | null>(null);
  const needsAttention = filter === "needs_attention";
  const listRows = needsAttention ? attentionRows : records;
  const visible = useMemo(() => filterRuns(listRows, query, filter), [listRows, query, filter]);
  const activeRecord = listRows.find((run) => run.id === selected)
    ?? (detail.id === selected && (!needsAttention || attentionRows.length > 0) ? detail.snapshot : undefined);
  const runId = activeRecord?.id;
  const workspaceId = activeRecord?.workspace_id;
  const threadId = activeRecord?.thread_id;
  const ready = detail.id === runId && detail.status === "ready";
  const snapshot = ready ? detail.snapshot : undefined;
  const active = useMemo(() => snapshot && activeRecord ? { ...activeRecord, ...snapshot } : activeRecord, [activeRecord, snapshot]);
  const events = snapshot?.events ?? EMPTY_EVENTS;
  const receipt = useMemo(() => active && ready ? buildRunReceipt(active, events) : null, [active, events, ready]);
  const requests = useMemo(() => active && ready ? pendingRequests(active, events, locale) : [], [active, events, ready, locale]);
  const artifacts = useMemo(() => active && ready ? collectReceiptArtifacts(active, events) : [], [active, events, ready]);
  const sourceCount = useMemo(() => collectCitationSources(events).length, [events]);
  const answer = events.filter((event) => event.type === "message.delta" && typeof event.payload.delta === "string").map((event) => event.payload.delta as string).join("");
  const isTerminal = active && ["completed", "failed", "cancelled"].includes(active.status);
  const duration = active ? runDurationMs(active) : null;

  useEffect(() => {
    if (!runId || !workspaceId || !threadId) return;
    let accumulated: RecordSnapshot | undefined;
    let following = false;
    let nextPoll: ReturnType<typeof setTimeout>;
    let controller: AbortController;
    let timeout: ReturnType<typeof setTimeout>;
    const load = () => {
      controller = new AbortController();
      timeout = setTimeout(() => {
        controller.abort();
        setDetail({ id: runId, status: "error" });
      }, 10_000);
      const after = accumulated ? accumulated.events.at(-1)?.sequence ?? 0 : undefined;
      void alcuinApi.getRun(runId, controller.signal, after).then((result) => {
        if (controller.signal.aborted) return;
        const snapshot = mergeRecordSnapshot({ id: runId, workspace_id: workspaceId, thread_id: threadId }, accumulated, result);
        if (snapshot !== accumulated) {
          setDetail({ id: runId, status: "ready", snapshot });
          if (snapshot.status !== accumulated?.status || snapshot.completed_at !== accumulated?.completed_at) {
            setRecords((current) => syncRecordStatus(current, snapshot));
            setAttentionRows((current) => syncRecordStatus(current, snapshot));
          }
          following = shouldPollRecord(snapshot, following);
          accumulated = snapshot;
        }
        if (following) nextPoll = setTimeout(load, 5000);
      }).catch(() => {
        if (!controller.signal.aborted) setDetail({ id: runId, status: "error" });
      }).finally(() => clearTimeout(timeout));
    };
    load();
    return () => { clearTimeout(nextPoll); clearTimeout(timeout); controller.abort(); };
  }, [runId, workspaceId, threadId, revision]);

  useGSAP(() => {
    if (!ready) return;
    const mm = gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.fromTo(".activity-detail-content", { opacity: .65, y: 4 }, { opacity: 1, y: 0, duration: .18, ease: "power2.out", clearProps: "opacity,transform" });
    }, rootRef);
    return () => mm.revert();
  }, { scope: rootRef, dependencies: [runId, ready, mobileDetail], revertOnUpdate: true });
  useLayoutEffect(() => {
    if (mobileDetail && window.matchMedia("(max-width: 900px)").matches) {
      headingRef.current?.focus({ preventScroll: true });
    } else if (returnToRecord.current) {
      const selector = `.activity-record[data-run-id="${CSS.escape(returnToRecord.current)}"]`;
      rootRef.current?.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
      returnToRecord.current = null;
    }
  }, [mobileDetail, runId]);

  const loadList = useCallback(async (attention: boolean, before?: string, preserveDetail = false) => {
    if (refreshRef.current) return;
    const controller = new AbortController();
    refreshRef.current = controller;
    setRefreshing(true);
    setListError(false);
    setFailedPage(undefined);
    const markError = () => {
      if (attention) setFailedPage({ before });
      else setListError(true);
    };
    const timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      controller.abort();
      markError();
      setRefreshing(false);
      refreshRef.current = null;
    }, 10_000);
    try {
      const result = await alcuinApi.listRuns(controller.signal, attention ? { needsAttention: true, before } : undefined);
      if (controller.signal.aborted) return;
      if (attention) {
        setAttentionRows((current) => {
          const seen = new Map((before ? current : []).map((row) => [row.id, row]));
          for (const row of result) if (!seen.has(row.id)) seen.set(row.id, row);
          return [...seen.values()];
        });
        const last = result.at(-1)?.id;
        setNextCursor(result.length === 30 && last !== before ? last : undefined);
        const matches = filterRuns(result, queryRef.current, "needs_attention");
        setSelected((current) => {
          if (current && (before || preserveDetail)) return current;
          return matches.find((row) => row.id === current)?.id ?? matches[0]?.id ?? null;
        });
      } else {
        setRecords(result);
        setSelected((current) => result.some((run) => run.id === current) ? current : result[0]?.id ?? null);
      }
      if (!before) setRevision((value) => value + 1);
    } catch { if (!controller.signal.aborted) markError(); }
    finally {
      clearTimeout(timer);
      if (refreshRef.current === controller) {
        setRefreshing(false);
        refreshRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    if (filter === "needs_attention") {
      setNextCursor(undefined);
      setAttentionRows([]);
      void loadList(true);
    }
    return () => {
      refreshRef.current?.abort();
      refreshRef.current = null;
    };
  }, [filter, loadList]);

  const changeFilters = (nextQuery: string, nextFilter: RunFilter) => {
    queryRef.current = nextQuery;
    setQuery(nextQuery);
    if (nextFilter !== filter) {
      const url = new URL(window.location.href);
      if (nextFilter === "all") url.searchParams.delete("filter");
      else url.searchParams.set("filter", nextFilter);
      window.history.replaceState(null, "", url);
      setRefreshing(false);
      setFailedPage(undefined);
      setListError(false);
      if (nextFilter === "needs_attention") return;
    }
    const matches = filterRuns(nextFilter === "needs_attention" ? attentionRows : records, nextQuery, nextFilter);
    setSelected((current) => matches.some((run) => run.id === current) ? current : matches[0]?.id ?? null);
  };
  const select = (id: string) => {
    setSelected(id);
    setMobileDetail(window.matchMedia("(max-width: 900px)").matches);
    setDownloadError(false);
  };
  const back = () => {
    returnToRecord.current = selected;
    setMobileDetail(false);
  };
  const download = () => {
    if (!active || !ready) return;
    setDownloadError(false);
    try {
      const url = URL.createObjectURL(new Blob([exportRunReceiptMarkdown(active, events, copy)], { type: "text/markdown;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `alcuin-receipt-${active.id.replace(/[^a-z0-9_-]/gi, "")}.md`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch { setDownloadError(true); }
  };

  return <div className="activity-surface" ref={rootRef} data-detail-open={mobileDetail}>
    <header className="activity-header"><div><p className="eyebrow">{copy("Your work, with a record")}</p><h1>{t("Runs")}</h1><p>{copy("See what happened, check the evidence, and pick up the conversation.")}</p></div><button className="button secondary" onClick={() => void loadList(needsAttention, undefined, Boolean(activeRecord))} disabled={refreshing} aria-label={copy("Refresh records")}><RefreshCw size={15} className={refreshing ? "spin" : undefined} />{copy(refreshing ? "Refreshing…" : "Refresh records")}</button></header>
    {listError && <p className="activity-error" role="alert">{copy("Could not refresh records. Your previous list is still here.")}</p>}
    <div className="activity-body">
      <section className="activity-list" aria-label={copy("Recent records")}>
        <div className="activity-controls">
          <label className="activity-search"><Search size={16} /><input type="search" aria-label={copy("Search recent work")} placeholder={copy("Search recent work")} value={query} onChange={(event) => changeFilters(event.target.value, filter)} /></label>
          <div className="activity-filter"><select aria-label={copy("Filter records")} value={filter} onChange={(event) => changeFilters(query, event.target.value as RunFilter)}>{RUN_FILTERS.map((value) => <option value={value} key={value}>{copy(value)}</option>)}</select><span>{needsAttention ? visible.length : `${visible.length} / ${records.length}`}</span></div>
          <p>{copy(needsAttention ? "Search applies to loaded requests." : "Latest 30 runs · search and filters apply to this list only.")}</p>
        </div>
        <div className="activity-records">
          {visible.map((run) => <button className="activity-record" key={run.id} data-run-id={run.id} aria-pressed={selected === run.id} onClick={() => select(run.id)}>
            <span className="activity-record-top"><StatusPill status={run.status} /><time dateTime={run.created_at}>{dateText(run.created_at, locale, true)}</time></span>
            <strong>{run.task_step_title || run.input || run.title || copy("Untitled work")}</strong><span className="activity-record-meta">{run.agent_name || copy("Agent")}{run.title && <> · {run.title}</>}</span>
          </button>)}
          {needsAttention && <div className="activity-page-controls">
            {refreshing && <p role="status">{copy("Loading requests…")}</p>}
            {failedPage && <><p role="alert">{copy("Could not load requests.")}</p><button className="button secondary" onClick={() => void loadList(true, failedPage.before, Boolean(activeRecord))}>{copy("Try again")}</button></>}
            {!failedPage && nextCursor && <button className="button secondary" disabled={refreshing} onClick={() => void loadList(true, nextCursor)}>{copy("Load more requests")}</button>}
            {!refreshing && !failedPage && visible.length === 0 && <p>{copy(query ? "No matching records" : "No requests need your attention.")}</p>}
          </div>}
          {!needsAttention && visible.length === 0 && <div className="activity-empty"><FileText size={24} /><h2>{copy(records.length ? "No matching records" : "Your work will appear here")}</h2><p>{copy(records.length ? "Try another search or clear the filters." : "Start a conversation. Its results and evidence will stay together here.")}</p>{records.length ? <button className="button secondary" onClick={() => changeFilters("", "all")}>{copy("Clear filters")}</button> : <Link className="button secondary" href="/studio?thread=new">{copy("Start a conversation")}</Link>}</div>}
        </div>
      </section>
      <section className="activity-detail" aria-label={copy("Work details")}>
        <button className="activity-back" onClick={back}><ArrowLeft size={16} />{copy("Back to records")}</button>
        {!active ? <div className="activity-empty"><Clock3 size={24} /><h2>{copy("Choose a record")}</h2><p>{copy("Results, decisions and sources will appear here.")}</p></div> : <>
          <header className="activity-detail-header"><StatusPill status={active.status} /><h2 tabIndex={-1} ref={headingRef}>{active.task_step_title || active.input || active.title || copy("Untitled work")}</h2><p>{active.agent_name || copy("Agent")} · {dateText(active.created_at, locale)}</p><div className="activity-actions">{requests.length === 0 && <Link className="button secondary" href={`/studio?thread=${encodeURIComponent(active.thread_id)}`}><MessageCircle size={14} />{copy("Open conversation")}<ArrowUpRight size={13} /></Link>}<button className="button secondary" onClick={download} disabled={!ready}><ArrowDownToLine size={14} />{copy("Download receipt")}</button></div>{downloadError && <p className="activity-error" role="alert">{copy("Could not download the receipt. Try again.")}</p>}</header>
          {!ready ? detail.id === runId && detail.status === "error" ? <div className="activity-empty" role="alert"><p>{copy("Could not load this record.")}</p><button className="button secondary" onClick={() => { setDetail({ id: null, status: "loading" }); setRevision((value) => value + 1); }}>{copy("Try again")}</button></div> : <div className="activity-loading" role="status">{copy("Loading this record…")}</div> : <div className="activity-detail-content">
            {requests.length > 0 && <section className="activity-requests" aria-label={copy("Needs attention")}>
              <h3>{copy("Needs attention")}</h3>
              {requests.map((request) => <div className="activity-request" key={request.id}>
                {request.title && <p>{request.title}</p>}
                <Link className="button dark" href={{ pathname: "/studio", query: { thread: active.thread_id, run: active.id, [request.kind]: request.id, ...(request.taskId ? { task: request.taskId } : {}) } }}>
                  {copy(request.kind === "question" ? "Answer question" : "Review approval")}<ArrowUpRight size={14} aria-hidden />
                </Link>
              </div>)}
            </section>}
            <dl className="activity-facts"><div><dt>{copy("Total duration")}</dt><dd>{duration === null ? "—" : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(duration / 1000)} ${copy("s")}`}</dd></div><div><dt>{copy("Tool calls")}</dt><dd>{receipt?.tools.length ?? 0}</dd></div><div><dt>{copy("Sources")}</dt><dd>{sourceCount}</dd></div></dl>
            {!isTerminal && requests.length === 0 && <p className="activity-notice">{copy("This work is still open. Refresh for the latest status, or continue in its conversation.")}</p>}
            {active.status === "cancelled" && <p className="activity-notice">{copy("Stopped output is incomplete. Check any actions already started before retrying.")}</p>}
            {active.status === "failed" && <p className="activity-notice">{copy("This work did not finish. Any output below is partial; check action results before trying again.")}</p>}
            <section className="activity-section"><h3>{copy(active.status === "completed" ? "Result" : "Output so far")}</h3><CitationThreadContext.Provider value={active.thread_id}>{answer ? <CitationResponse key={active.id} content={answer} events={events} runId={active.id} /> : <><p className="activity-muted">{copy("No answer text was saved for this run.")}</p><CitationResponse key={active.id} content="" events={events} runId={active.id} /></>}</CitationThreadContext.Provider></section>
            {artifacts.length > 0 && <section className="activity-section"><h3>{copy("Deliverables")}</h3>{artifacts.map((artifact) => <div className="activity-deliverable" key={artifact.id}><FileText size={17} /><span>{artifact.title}</span></div>)}<Link className="activity-text-link" href={`/studio?thread=${encodeURIComponent(active.thread_id)}`}>{copy("Open the conversation to view or edit deliverables")}<ArrowUpRight size={14} /></Link></section>}
            {Boolean(receipt?.tools.length) && <section className="activity-section"><h3>{copy("Action outcomes")}</h3><p className="activity-muted">{copy("Permission to act and the result of an action are different records.")}</p><ul className="activity-outcomes">{receipt?.tools.map((tool) => <li key={tool.callId}><Wrench size={15} /><span><strong>{tool.name}</strong><small>{copy(tool.status)}{tool.permission && <> · {copy("permission")}: {copy(tool.permission)}</>}</small></span></li>)}</ul></section>}
            <section className="activity-section"><h3>{copy("What happened")}</h3><ol className="activity-timeline">{receipt?.items.map((item) => <li key={item.id} data-kind={item.kind}><span className="activity-step-icon">{item.kind === "approval" ? <ShieldCheck size={14} /> : item.kind === "tool" ? <Wrench size={14} /> : item.kind === "input" ? <MessageCircle size={14} /> : item.status === "succeeded" ? <Check size={14} /> : <Clock3 size={14} />}</span><div><strong>{copy(item.label)}</strong>{item.name && <p>{item.name}</p>}<small>{copy(item.status)} · {dateText(item.timestamp, locale, true)}</small>
              {item.approvalId && <Link className="activity-text-link activity-question-link"
                href={{ pathname: "/studio", query: { thread: active.thread_id, run: active.id, approval: item.approvalId, ...(item.approvalTaskId ? { task: item.approvalTaskId } : {}) } }}>
                {copy("View approval decision")}<ArrowUpRight size={14} aria-hidden />
              </Link>}
              {item.question && <Link className="activity-text-link activity-question-link"
                href={{ pathname: "/studio", query: { thread: active.thread_id, run: active.id, question: item.question.inputId, ...(item.question.taskId ? { task: item.question.taskId } : {}) } }}>
                {copy(item.question.skipped ? "View skipped question" : "View my answer")}<ArrowUpRight size={14} aria-hidden />
              </Link>}
            </div></li>)}</ol>{receipt?.items.length === 0 && <p className="activity-muted">{copy("No activity details were saved.")}</p>}</section>
            <footer className="activity-receipt-note"><p>{copy("The download includes status, action outcomes and source references, not private reasoning or raw tool inputs.")}</p><code>{active.id}</code></footer>
          </div>}
        </>}
      </section>
    </div>
  </div>;
}

function dateText(value: string, locale: string, compact = false) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", ...(compact ? {} : { year: "numeric" }) }).format(date);
}
