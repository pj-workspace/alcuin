"use client";

import type { ArtifactResource, ExecutionEvent } from "@alcuin/contracts";
import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Code2,
  Download,
  Edit3,
  FileText,
  LoaderCircle,
  RefreshCw,
  Save,
  Sparkles,
  MessageSquarePlus,
  MoreHorizontal,
  X,
} from "lucide-react";
import { clsx } from "clsx";
import { preinit } from "react-dom";

import { AlcuinMark } from "@/shared/components/alcuin-mark";
import { CitationResponse, portableRunMarkdown } from "@/features/studio/citations";
import { useI18n } from "@/shared/lib/i18n";
import { alcuinApi } from "@/shared/lib/api";
import { canvasPositionInMotion, restoreCanvasPosition, type CanvasCitationHandle, type CanvasCitationPosition, type CanvasRewriteTarget } from "../citations/canvas-citation-position";
import { CanvasCitationReturnContext } from "../citations/citation-navigation";
import { artifactDownloadName } from "./artifact-html";
import { ArtifactHtmlPreview } from "./artifact-html-preview";
import { useArtifactWorkspace } from "./use-artifact-workspace";
import { citationsForArtifact } from "./artifact-citation-model";
import { artifactDocumentBody } from "./artifact-document-model";
import { artifactReferenceCopy, documentActions } from "./artifact-reference-copy";
import { RewritePassagePicker } from "./rewrite-passage-picker";
import type { PassageRange } from "./rewrite-passage-model";
import { useRewriteLanding } from "./use-rewrite-landing";
import "./rewrite-landing.css";
import "./artifact-drafts.css";

export function ArtifactCanvas({
  enabled,
  citationReturnRef,
  readingTaskDocument = false,
  workspaceId,
  threadId,
  eventArtifacts,
  citationEvents,
  activeRunId,
  running,
  refreshKey,
  onNotify,
  onResourcesChange,
  onRewriteLookup,
  onUseInConversation,
  canUseInConversation = false,
}: {
  readingTaskDocument?: boolean;
  citationReturnRef?: Ref<CanvasCitationHandle>;
  enabled: boolean;
  workspaceId: string | null;
  threadId: string | null;
  eventArtifacts: readonly unknown[];
  citationEvents: readonly ExecutionEvent[];
  activeRunId: string | null;
  running: boolean;
  refreshKey?: string | null;
  onNotify: (message: string) => void;
  onResourcesChange: (resources: ArtifactResource[]) => void;
  onRewriteLookup: (pending: boolean) => void;
  onUseInConversation?: (artifact: ArtifactResource, instruction?: string, selection?: PassageRange) => void;
  canUseInConversation?: boolean;
}) {
  const { t, locale } = useI18n();
  const referenceCopy = artifactReferenceCopy(locale);
  const zh = locale === "zh";
  const workspace = useArtifactWorkspace({ threadId, eventArtifacts, running, refreshKey, keepSelection: readingTaskDocument });
  const { state, displayedArtifact } = workspace;
  useEffect(() => onResourcesChange(state.resources), [onResourcesChange, state.resources]);
  const status = artifactStatus(state.phase, running, t);
  const [downloading, setDownloading] = useState(false);
  const [copying, setCopying] = useState(false);
  const unsavedDescription = useId();

  const surfaceRef = useRef<HTMLDivElement>(null);
  const switcherRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const switcher = switcherRef.current;
    const tab = switcher?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!switcher || !tab) return;
    const reveal = () => {
      const bounds = switcher.getBoundingClientRect();
      if (!bounds.width) return;
      const item = tab.getBoundingClientRect();
      const left = item.left - bounds.left;
      const right = item.right - bounds.right;
      if (left < 0 || right > 0) switcher.scrollLeft += item.width >= bounds.width || left < 0 ? left : right;
    };
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(switcher);
    return () => resize.disconnect();
  }, [enabled, displayedArtifact?.id]);

  const [departure, setDeparture] = useState<{ position: CanvasCitationPosition; anchor: HTMLElement } | null>(null);
  const frame = useRef(0);
  const requestLanding = useRewriteLanding({
    displayedArtifact, editorOpen: workspace.editorOpen, receiveVerifiedArtifact: workspace.receiveVerifiedArtifact,
    workspaceId, threadId, surfaceRef, onNotify, onLookupChange: onRewriteLookup, zh,
  });
  function selectDocument(artifactId: string, target?: CanvasRewriteTarget): "ready" | "editing" | "missing" {
    requestLanding(null);
    const resource = state.resources.find(item => item.id === artifactId && item.thread_id === threadId);
    if (!enabled || !threadId || !workspaceId || (!resource && !target) || (resource && resource.workspace_id !== workspaceId)) return "missing";
    if (workspace.editorOpen) return !target && displayedArtifact?.id === artifactId ? "ready" : "editing";
    setDeparture(null);
    if (resource) workspace.select(artifactId);
    if (target) requestLanding({ id: artifactId, thread: threadId, workspace: workspaceId, previous: resource ? undefined : displayedArtifact?.id, target });
    return "ready";
  }
  useImperativeHandle(citationReturnRef, () => ({
    selectDocument,
    openTaskDocument(resource) {
      if (resource.thread_id !== threadId || resource.workspace_id !== workspaceId) return "missing";
      requestLanding(null);
      setDeparture(null);
      if (workspace.editorOpen) {
        if (displayedArtifact?.id !== resource.id) return "editing";
        workspace.refreshDocument(resource);
      } else {
        workspace.receiveVerifiedArtifact(resource);
      }
      return "ready";
    },
    selectForReturn(position, anchor) {
      if (workspace.editorOpen) return "editing";
      if (selectDocument(position.artifactId) !== "ready") return "missing";
      setDeparture({ position, anchor });
      return "ready";
    },
  }));
  const settled = useCallback(() => {
    if (!departure) return;
    cancelAnimationFrame(frame.current);
    const restoreWhenStill = () => {
      const panel = surfaceRef.current?.closest<HTMLElement>("#canvas-panel-artifact");
      if (panel && document.activeElement === panel) {
        if (canvasPositionInMotion(panel)) {
          frame.current = requestAnimationFrame(restoreWhenStill);
          return;
        }
        if (!restoreCanvasPosition(panel, departure.position, departure.anchor)) {
          onNotify(zh ? "已返回文档，原引用位置暂时无法定位。" : "Returned to the document. The original citation could not be located.");
        }
      }
      setDeparture(null);
    };
    frame.current = requestAnimationFrame(restoreWhenStill);
  }, [departure, onNotify, zh]);
  useLayoutEffect(() => {
    if (!departure) return;
    if (workspace.editorOpen || displayedArtifact?.id !== departure.position.artifactId) {
      setDeparture(null);
    } else if (displayedArtifact.content_type !== "text/markdown") {
      settled();
    }
    const stopReturn = () => { cancelAnimationFrame(frame.current); setDeparture(null); };
    document.addEventListener("wheel", stopReturn, { passive: true });
    document.addEventListener("touchmove", stopReturn, { passive: true });
    document.addEventListener("pointerdown", stopReturn);
    document.addEventListener("keydown", stopReturn);
    return () => {
      cancelAnimationFrame(frame.current);
      document.removeEventListener("wheel", stopReturn);
      document.removeEventListener("touchmove", stopReturn);
      document.removeEventListener("pointerdown", stopReturn);
      document.removeEventListener("keydown", stopReturn);
    };
  }, [departure, displayedArtifact?.id, displayedArtifact?.content_type, workspace.editorOpen, settled]);
  const returnContext = useMemo(() => departure && displayedArtifact?.id === departure.position.artifactId && !workspace.editorOpen
    ? { eventId: departure.position.eventId, entry: departure.position.entry, settled } : null,
  [departure, displayedArtifact?.id, workspace.editorOpen, settled]);

  if (!enabled) return <ArtifactEmpty title={t("Artifact canvas")} message={t("This assistant replies in the conversation.")} />;
  if (!displayedArtifact && state.phase === "loading" && !workspace.refreshError) {
    return <div className="artifact-loading" role="status"><span className="micro-loader" />{t("Loading artifact…")}</div>;
  }
  if (!displayedArtifact && (state.phase === "error" || workspace.refreshError)) {
    return <ArtifactEmpty title={t("Artifact unavailable")} message={workspace.refreshError ?? state.message ?? t("Unable to load artifact")} action={<button className="button secondary" onClick={workspace.reload}><RefreshCw size={13} />{t("Try again")}</button>} />;
  }
  if (!displayedArtifact) {
    return <ArtifactEmpty title={t("Artifact canvas")} message={t("Ask for a document or a web page in the conversation. You can edit it here.")} />;
  }

  const copy = async () => {
    if (copying) return;
    setCopying(true);
    try {
      const content = displayedArtifact.content_type === "text/markdown"
        ? await portableRunMarkdown(displayedArtifact.content, citationsForArtifact(displayedArtifact, citationEvents), displayedArtifact.source_run_id, locale, { resolveHistory: displayedArtifact.source_run_id !== activeRunId })
        : displayedArtifact.content;
      await navigator.clipboard.writeText(content);
      onNotify(t("Artifact copied"));
    } catch { onNotify(t("Unable to copy artifact")); }
    finally { setCopying(false); }
  };
  const referenceDisabled = !canUseInConversation || running || state.phase === "loading";
  const html = displayedArtifact.content_type === "text/html";
  const download = async (format: "docx" | "html" | "md") => {
    if (downloading || running || workspace.editorOpen) return;
    setDownloading(true);
    try {
      const file = await alcuinApi.downloadArtifact(displayedArtifact.id, format);
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = artifactDownloadName(displayedArtifact.title, format);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      onNotify(t("Artifact downloaded"));
    } catch (error) { onNotify(error instanceof Error ? error.message : t("Unable to download artifact")); }
    finally { setDownloading(false); }
  };

  return (
    <section className="artifact-workspace" data-phase={state.phase}>
      {workspace.storageWarning && <div className="artifact-editor-notice error" role="alert">{zh ? "草稿仅保留在当前页面，刷新或关闭前请保存或复制。" : "Draft storage is unavailable. Save or copy your work before refreshing or closing."}</div>}
      {!workspace.editorOpen && workspace.recovery && <div className="artifact-draft-banner" role="status"><div><strong>{zh ? "有未保存的草稿" : "Unsaved draft"}</strong><small>{zh ? "仅保留在此标签页；关闭前请保存。" : "Kept in this tab only. Save before closing."}</small></div><button className="button secondary" disabled={running} onClick={workspace.beginEdit}>{zh ? "继续编辑" : "Resume editing"}</button><button className="button secondary" onClick={() => { if (window.confirm(zh ? "放弃草稿？未保存的修改将被删除。" : "Discard this draft? Unsaved changes will be deleted.")) workspace.discard(); }}>{zh ? "放弃草稿" : "Discard draft"}</button></div>}
      {workspace.refreshError && <div className="artifact-editor-notice error" role="alert"><AlertTriangle size={15} /><p>{workspace.refreshError}</p><button className="button secondary" onClick={workspace.reload}><RefreshCw size={13} />{t("Try again")}</button></div>}
      <div className="artifact-workspace-toolbar">
        <span id={unsavedDescription} hidden>{zh ? "有未保存的草稿" : "Unsaved draft"}</span>
        <div ref={switcherRef} className="artifact-resource-switcher" role="tablist" aria-label={t("Artifacts in this thread")} onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || workspace.editorOpen) return;
          const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button[role='tab']")];
          const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
          if (!buttons.length || current < 0) return;
          event.preventDefault();
          const index = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (current + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
          buttons[index]?.focus(); buttons[index]?.click();
        }}>
          {state.resources.map((resource) => (
            <button
              type="button"
              role="tab"
              aria-controls="artifact-resource-surface"
              aria-selected={resource.id === displayedArtifact.id}
              aria-describedby={workspace.hasDraft(resource) ? unsavedDescription : undefined}
              tabIndex={resource.id === displayedArtifact.id ? 0 : -1}
              className={clsx(resource.id === displayedArtifact.id && "active")}
              disabled={workspace.editorOpen}
              onClick={() => workspace.select(resource.id)}
              key={resource.id}
              title={resource.title}
            >{resource.content_type === "text/html" ? <Code2 size={12} /> : <FileText size={12} />}<span>{resource.title}</span></button>
          ))}
          {state.resources.length === 0 && running && <span className="artifact-live-label"><span />{t("Live draft")}</span>}
        </div>
        <div className="artifact-workspace-actions">
          <span className="artifact-state-chip" data-state={status.state} aria-live="polite" key={`${status.state}:${status.label}`}>
            {status.state === "busy" ? <LoaderCircle size={11} /> : status.state === "success" ? <Check size={11} /> : status.state === "warning" ? <AlertTriangle size={11} /> : null}
            {status.label}
          </span>
          {!workspace.editorOpen && <button type="button" className="icon-button quiet" aria-label={t("Copy artifact")} title={t("Copy artifact")} disabled={copying} aria-busy={copying} onClick={() => void copy()}>{copying ? <LoaderCircle className="attachment-loader" size={14} /> : <Copy size={14} />}</button>}
          {workspace.canEdit && !workspace.editorOpen && <button type="button" className="button secondary artifact-edit-button" onClick={workspace.beginEdit}><Edit3 size={13} />{t("Edit")}</button>}
          {!workspace.editorOpen && <button type="button" className="button secondary artifact-download-button" disabled={downloading || running} onClick={() => void download(html ? "html" : "docx")} aria-label={t(html ? "Download HTML" : "Download Word")} title={t(html ? "Download HTML" : "Download Word")}>
            {downloading ? <LoaderCircle size={13} className="attachment-loader" /> : <Download size={13} />}<span>{html ? "HTML" : "Word"}</span>
          </button>}
          {!workspace.editorOpen && !html && displayedArtifact.content_type !== "application/json" && <button type="button" className="icon-button quiet artifact-markdown-download" aria-label={t("Download Markdown")} title={t("Download Markdown")} disabled={downloading || running} onClick={() => void download("md")}><Code2 size={14} /></button>}
        </div>
      </div>

      {!workspace.editorOpen && onUseInConversation && (
        <div className="artifact-reference-actions" role="group" aria-label={referenceCopy("Document actions")}>
          <button type="button" className="button secondary artifact-use-button" disabled={referenceDisabled} onClick={() => onUseInConversation(displayedArtifact)}>
            <MessageSquarePlus size={14} />{referenceCopy("Use in conversation")}
          </button>
          {workspace.canEdit && !referenceDisabled && displayedArtifact.content_type === "text/markdown" && (
            <RewritePassagePicker key={`${displayedArtifact.id}:${displayedArtifact.version}`} documentTitle={displayedArtifact.title} content={displayedArtifact.content} zh={zh}
              onContinue={range => onUseInConversation(displayedArtifact, zh ? "请改写所选段落。" : "Rewrite the selected passage.", range)} />
          )}
          <MoreDocumentActions key={`${displayedArtifact.id}:${referenceDisabled}`} disabled={referenceDisabled} copy={referenceCopy}
            onSelect={prompt => onUseInConversation(displayedArtifact, referenceCopy(prompt))} />
        </div>
      )}
      <CanvasCitationReturnContext.Provider value={returnContext}>
        <div ref={surfaceRef} data-artifact-id={displayedArtifact.id} id="artifact-resource-surface" className="artifact-workspace-surface" key={`${displayedArtifact.id}:${workspace.editorOpen ? "edit" : "preview"}`}>
          {workspace.editorOpen ? (
            <ArtifactEditor workspace={workspace} />
          ) : (
            html ? <ArtifactHtmlPreview key={displayedArtifact.id} title={displayedArtifact.title} content={displayedArtifact.content} running={running} /> : <ArtifactDocument artifact={displayedArtifact} updating={running} sourceRunRunning={displayedArtifact.source_run_id === activeRunId} citationEvents={citationEvents} />
          )}
        </div>
      </CanvasCitationReturnContext.Provider>
    </section>
  );
}

function MoreDocumentActions({ disabled, copy, onSelect }: {
  disabled: boolean; copy: (text: string) => string; onSelect: (prompt: string) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const expanded = open && !disabled;
  useLayoutEffect(() => {
    if (!expanded) return;
    // Enter also triggers the browser's native click. Move focus once that click has settled.
    const frame = requestAnimationFrame(() => list.current?.querySelector("button")?.focus({ preventScroll: true }));
    const dismiss = (event: Event) => {
      if (event.target instanceof Node && !list.current?.contains(event.target) && !trigger.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [expanded]);
  return <>
    <div id={id} ref={list} className="artifact-more-options" role="group" data-open={expanded} inert={!expanded} aria-hidden={!expanded} aria-label={copy("More document actions")}
      onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); setOpen(false); trigger.current?.focus(); }
      }}>
      {documentActions.map(action => <button type="button" key={action.label} onClick={() => {
        setOpen(false);
        onSelect(action.prompt);
      }}>{copy(action.label)}</button>)}
    </div>
    <button type="button" ref={trigger} className="button secondary artifact-more-trigger" disabled={disabled}
      aria-label={copy("More document actions")} title={copy("More document actions")} aria-expanded={expanded}
      aria-controls={id} onClick={() => setOpen(value => !value)}><MoreHorizontal size={17} aria-hidden /></button>
  </>;
}

function ArtifactEditor({ workspace }: { workspace: ReturnType<typeof useArtifactWorkspace> }) {
  const { t, locale } = useI18n();
  const zh = locale === "zh";
  const { state } = workspace;
  const saving = state.phase === "saving";
  return (
    <form className="artifact-editor" onSubmit={(event) => { event.preventDefault(); void workspace.save(); }} onKeyDown={(event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); if (workspace.canSave) void workspace.save(); }
    }}>
      <div className="artifact-editor-heading">
        <div><span>{t("Editing artifact")}</span><small>{zh ? "退出编辑会保留此标签页的草稿；点击保存才会更新文档。" : "Closing keeps a draft in this tab. Only Save updates the document."}</small></div>
        <button type="button" className="icon-button quiet" aria-label={t("Cancel editing")} onClick={workspace.cancel} disabled={saving}><X size={14} /></button>
      </div>
      <label className="artifact-title-field"><span>{t("Title")}</span><input autoFocus value={state.draftTitle} maxLength={200} disabled={saving} onChange={(event) => workspace.changeTitle(event.target.value)} /></label>
      <label className="artifact-content-field"><span>{t(workspace.selected?.content_type === "text/html" ? "HTML source" : "Content")}</span><textarea spellCheck={workspace.selected?.content_type !== "text/html"} value={state.draftContent} maxLength={500_000} disabled={saving} onChange={(event) => workspace.changeContent(event.target.value)} /></label>
      {state.phase === "conflict" && <div className="artifact-conflict-review" role="alert"><strong>{t("This artifact changed while you were editing")}</strong><p>{zh ? "你的草稿已保留。请对照下方已保存内容，再决定如何继续。" : "Your draft is safe. Review the saved content below before continuing."}</p><details key={state.conflictLatest?.version}><summary>{zh ? "查看已保存内容" : "Review saved content"}</summary><div className="artifact-conflict-content"><strong>{state.conflictLatest?.title}</strong><pre>{state.conflictLatest?.content}</pre><div className="artifact-draft-buttons"><button type="button" className="button secondary" disabled={!state.conflictLatest || state.refreshingConflict} onClick={workspace.keepMine}>{zh ? "保留草稿，继续编辑" : "Keep draft and continue"}</button><button type="button" className="button secondary" onClick={() => { if (window.confirm(zh ? "放弃你的修改并采用已保存内容？" : "Discard your changes and use saved content?")) workspace.discard(); }}>{zh ? "采用已保存内容" : "Use saved content"}</button></div><small>{zh ? "保留草稿不会立即覆盖文档，仍需点击保存。" : "Keeping the draft does not overwrite the document until you save."}</small></div></details><button type="button" className="button secondary" disabled={state.refreshingConflict} onClick={() => void workspace.refreshConflict()}>{t("Refresh latest")}</button></div>}
      {state.phase === "error" && state.message && <div className="artifact-editor-notice error" role="alert"><AlertTriangle size={15} /><div><strong>{t("Save failed")}</strong><p>{state.message}</p></div></div>}
      <div className="artifact-editor-actions">
        <button type="button" className="button secondary" onClick={workspace.cancel} disabled={saving}>{zh ? "保留草稿并退出" : "Keep draft and close"}</button>
        <button type="submit" className="button dark" disabled={!workspace.canSave}>{saving ? <LoaderCircle className="attachment-loader" size={13} /> : <Save size={13} />}{t(saving ? "Saving…" : state.phase === "error" ? "Try save again" : "Save")}</button>
      </div>
    </form>
  );
}

function ArtifactDocument({ artifact, updating, sourceRunRunning, citationEvents }: { artifact: ArtifactResource; updating: boolean; sourceRunRunning: boolean; citationEvents: readonly ExecutionEvent[] }) {
  const { t } = useI18n();
  // Load the native Highlight pseudo-element without transforming its selector.
  preinit("/artifact-rewrite-highlight.css", { as: "style", precedence: "artifact" });
  const sources = useMemo(() => citationsForArtifact(artifact, citationEvents), [artifact, citationEvents]);
  const markdownBody = useMemo(() => artifactDocumentBody(artifact.content, artifact.title), [artifact.content, artifact.title]);
  return (
    <article className={clsx("artifact-document", updating && "updating")}>
      <div className="document-kicker">{t(updating ? "Working document" : "Artifact")}{updating && <span className="artifact-live-dot" />}</div>
      <h2 tabIndex={-1} data-document-heading="" data-source-start={markdownBody.length < artifact.content.length ? 0 : undefined} data-source-end={markdownBody.length < artifact.content.length ? artifact.content.length - markdownBody.length : undefined}>{artifact.title}</h2><div className="document-rule" />
      {artifact.content_type === "application/json" ? <pre className="artifact-plain-content">{artifact.content}</pre>
        : artifact.content_type === "text/plain" ? <div className="artifact-plain-content">{artifact.content}</div>
          : <CitationResponse content={markdownBody} withSourcePositions={!(updating && sourceRunRunning)} variant="artifact" events={sources} runId={artifact.source_run_id} running={sourceRunRunning} />}
      <div className="artifact-signoff"><AlcuinMark size={30} /><span>{t("Prepared by Alcuin")}</span></div>
    </article>
  );
}

function ArtifactEmpty({ title, message, action }: { title: string; message: string; action?: React.ReactNode }) {
  return <div className="artifact-empty"><Sparkles size={22} /><h3>{title}</h3><p>{message}</p>{action}</div>;
}

function artifactStatus(
  phase: ReturnType<typeof useArtifactWorkspace>["state"]["phase"],
  running: boolean,
  t: ReturnType<typeof useI18n>["t"],
): { state: "neutral" | "busy" | "success" | "warning"; label: string } {
  if (phase === "saving" || phase === "loading") return { state: "busy", label: t(phase === "saving" ? "Saving…" : "Loading…") };
  if (phase === "saved") return { state: "success", label: t("Saved") };
  if (phase === "conflict" || phase === "error") return { state: "warning", label: t(phase === "conflict" ? "Refresh required" : "Action needed") };
  if (phase === "editing") return { state: "neutral", label: t("Editing") };
  if (running) return { state: "busy", label: t("Generating…") };
  return { state: "neutral", label: t("Ready") };
}
