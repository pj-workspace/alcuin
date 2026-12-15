"use client";

import { ArrowUpRight, Check, ChevronDown, LoaderCircle, RotateCw } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { MarkdownContent } from "@/shared/components/markdown-content";
import { alcuinApi } from "@/shared/lib/api";
import { loadRunCitations } from "../citations/citation-access";
import { hasCitationReferences } from "../citations/citation-cache";
import { collectCitationSources } from "../citations/citation-model";
import { stepReportPreview } from "../citations/portable-citations";
import { matchesStepReply, type StepResult } from "./task-result-model";
import styles from "./task-report.module.css";

export type ReportEntry = StepResult & { runId: string };

function Preview({ threadId, step, zh }: { threadId: string; step: ReportEntry; zh: boolean }) {
  const [retry, setRetry] = useState(0);
  const [view, setView] = useState<ReturnType<typeof stepReportPreview> | "error" | null>(null);
  const { runId, completedReply, messageId, content } = step;
  useEffect(() => {
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
    async function load() {
      const reply = await alcuinApi.getThreadReply(threadId, runId, signal);
      if (request.signal.aborted) return;
      if (!matchesStepReply({ runId, completedReply, messageId, content }, threadId, reply)) throw new Error();
      const events = hasCitationReferences(reply.text) ? await loadRunCitations(runId) : [];
      if (!request.signal.aborted) setView(stepReportPreview(reply.text, collectCitationSources(events), zh));
    }
    void load().catch(() => { if (!request.signal.aborted) setView("error"); });
    return () => request.abort();
  }, [runId, completedReply, messageId, content, threadId, zh, retry]);

  if (view === "error") return <div className={styles.loading} role="alert">
    {zh ? "暂时无法核对这一步。" : "Couldn’t verify this step."}
    <button type="button" onClick={() => { setView(null); setRetry(value => value + 1); }}>
      <RotateCw size={15} aria-hidden />{zh ? "重试" : "Retry"}
    </button>
  </div>;
  if (!view) return <div className={styles.loading} role="status"><LoaderCircle size={15} aria-hidden className={styles.spin}/>
    {zh ? "正在读取完整回复…" : "Loading the full reply…"}
  </div>;
  return <div className={styles.previewText}>
    <MarkdownContent content={view.markdown} variant="transcript" />
    {view.cited.length > 0 && <div className={styles.sources}>
      <strong>{zh ? "本步引用" : "Sources for this step"}</strong>
      <ol>{view.cited.map(({ title, url, detail }, i) => <li key={i}>
        {url ? <a href={url} rel="noopener noreferrer" target="_blank">
          <span>{title}{detail && <small>{detail}</small>}</span><ArrowUpRight size={15} aria-hidden/>
        </a> : <span>{title}{detail && <small>{detail}</small>}</span>}
      </li>)}</ol>
    </div>}
  </div>;
}

export function ReportStep({ threadId, step, zh, checked, onSelect, expanded, onPreview }: {
  threadId: string; step: ReportEntry; zh: boolean; checked: boolean; onSelect: () => void; expanded: boolean; onPreview: () => void;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState(false);
  // A short loading row can grow into a long reply after the initial expand.
  useLayoutEffect(() => {
    const node = panel.current!;
    const content = node.firstElementChild!;
    if (!expanded || !window.ResizeObserver || !node.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let height = content.getBoundingClientRect().height;
    let animation: Animation | undefined;
    const observer = new ResizeObserver(() => {
      const next = content.getBoundingClientRect().height;
      if (next === height) return;
      const start = animation?.playState === "running" ? node.getBoundingClientRect().height : height;
      animation?.cancel();
      height = next;
      animation = node.animate([{ height: start + "px" }, { height: next + "px" }], { duration: 180, easing: "ease-out" });
    });
    observer.observe(content);
    return () => { observer.disconnect(); animation?.cancel(); };
  }, [expanded]);
  // Keep the outgoing text while it folds away, then release the full reply.
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setLeaving(false), 200);
    return () => window.clearTimeout(timer);
  }, [leaving]);
  const label = (zh ? "第 " + (step.ordinal + 1) + " 步" : "Step " + (step.ordinal + 1)) + " · " + step.title;
  const action = expanded ? (zh ? "收起" : "Hide") : (zh ? "预览" : "Preview");
  return <li className={styles.step} data-selected={checked}>
    <div className={styles.row}>
      <label>
        <span className={styles.box}>
          <input type="checkbox" aria-label={label} checked={checked} onChange={onSelect}/>
          <Check size={13} strokeWidth={2.6} aria-hidden/>
        </span>
        <span className={styles.ordinal}>{String(step.ordinal + 1).padStart(2, "0")}</span>
        <span>{step.title}</span>
      </label>
      <button type="button" aria-label={action + " " + label} aria-expanded={expanded} aria-controls={id} onClick={() => {
        setLeaving(expanded && !matchMedia("(prefers-reduced-motion: reduce)").matches);
        onPreview();
      }}>
        {action}<ChevronDown size={15} aria-hidden/>
      </button>
    </div>
    <div id={id} className={styles.preview} aria-hidden={!expanded} inert={!expanded}>
      <div><div ref={panel}><div>{(expanded || leaving) && <Preview threadId={threadId} step={step} zh={zh}/>}</div></div></div>
    </div>
  </li>;
}
