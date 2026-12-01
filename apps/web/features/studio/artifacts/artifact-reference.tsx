"use client";

import type { ArtifactReferenceMessagePart } from "@alcuin/contracts";
import { FileText, X, ArrowUpRight, ChevronRight } from "lucide-react";
import { useLayoutEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { gsap } from "gsap";
import { useGSAP } from "@gsap/react";
import { useI18n } from "@/shared/lib/i18n";
import { artifactReferenceCopy } from "./artifact-reference-copy";
import "./artifact-reference.css";

gsap.registerPlugin(useGSAP);

export function ComposerArtifactReference({ reference, onRemove, disabled }: { reference: ArtifactReferenceMessagePart; onRemove: () => void; disabled: boolean }) {
  const { locale } = useI18n();
  const copy = artifactReferenceCopy(locale);
  const selection = reference.selection;
  const [preview, setPreview] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useGSAP(() => {
    const mm = gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.fromTo(root.current, { autoAlpha: 0, y: 5 }, { autoAlpha: 1, y: 0, duration: .18, clearProps: "opacity,visibility,transform" });
    });
    return () => mm.revert();
  }, { scope: root, dependencies: [reference.artifact_id, reference.version], revertOnUpdate: true });
  return <div className="composer-artifact-reference" data-testid="composer-artifact-reference" ref={root}>
    <div className="artifact-reference-row"><button className="artifact-reference-open" type="button" onClick={() => setPreview(true)} aria-label={copy(selection ? "View selected passage" : "View referenced document")}><FileText size={17} /><span><strong>{reference.title}</strong><small>{copy(selection ? "Passage to rewrite" : "Saved content")}</small></span><ArrowUpRight size={14} /></button><button type="button" className="icon-button quiet" aria-label={copy("Remove document reference")} onClick={onRemove} disabled={disabled}><X size={15} /></button></div>
    {selection ? <blockquote className="composer-selected-passage">{reference.content.slice(selection.start, selection.end)}</blockquote> :
      <p>{copy("Saved content will be sent with your next message. The original stays unchanged.")}</p>}
    {preview && <ArtifactReferenceDialog reference={reference} passage={selection} sent={false} onClose={() => setPreview(false)} />}
  </div>;
}

export function MessageArtifactReferences({ references }: { references: readonly ArtifactReferenceMessagePart[] }) {
  const { locale } = useI18n();
  const copy = artifactReferenceCopy(locale);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const preview = references.find((reference) => reference.artifact_id === previewId);
  return <>{references.map((reference) => <button key={reference.artifact_id} type="button" className="message-artifact-reference artifact-reference-open" data-testid="message-artifact-reference" onClick={() => setPreviewId(reference.artifact_id)} aria-label={`${copy(reference.selection ? "View selected passage" : "View referenced document")}: ${reference.title}`}><FileText size={16} /><span><small>{copy(reference.selection ? "Passage to rewrite" : "Referenced document")}</small><strong>{reference.title}</strong></span><ArrowUpRight size={13} /></button>)}{preview && <ArtifactReferenceDialog reference={preview} passage={preview.selection} sent onClose={() => setPreviewId(null)} />}</>;
}

export function ArtifactReferenceDialog({ reference, sent, passage, review, onClose }: {
  reference: ArtifactReferenceMessagePart;
  sent: boolean;
  passage?: { start: number; end: number };
  review?: { originalVersion: number; onAccept: () => void };
  onClose: () => void;
}) {
  const { locale } = useI18n();
  const copy = artifactReferenceCopy(locale);
  const titleId = useId();
  const descriptionId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);
  const content = useRef<HTMLPreElement>(null);
  const highlight = useRef<HTMLElement>(null);
  const range = passage && Number.isInteger(passage.start) && Number.isInteger(passage.end)
    && passage.start >= 0 && passage.start < passage.end && passage.end <= reference.content.length ? passage : undefined;

  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const node = dialog.current;
    node?.showModal();
    return () => {
      if (node?.open) node.close();
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    const viewport = content.current;
    const firstLine = highlight.current?.getClientRects()[0];
    if (viewport && firstLine) {
      viewport.scrollTop += firstLine.top - viewport.getBoundingClientRect().top - viewport.clientHeight / 3;
      highlight.current?.focus({ preventScroll: true });
    }
  }, [range?.start, range?.end, reference.content]);

  useGSAP(() => {
    const node = dialog.current;
    if (!node) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (closing) gsap.to(node, { autoAlpha: 0, y: 6, duration: reduced ? 0 : .14, onComplete: () => { node.close(); onClose(); } });
    // The native modal must stay focusable while showModal() assigns initial
    // focus; autoAlpha's visibility:hidden would prevent that during entry.
    else if (!reduced) gsap.fromTo(node, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: .18, clearProps: "opacity,transform" });
  }, { scope: dialog, dependencies: [closing], revertOnUpdate: true });
  const partial = reference.source_run_status && reference.source_run_status !== "completed";
  return createPortal(<dialog className="artifact-reference-dialog" ref={dialog} aria-labelledby={titleId} aria-describedby={descriptionId} onKeyDown={(event) => {
    if (event.key !== "Tab") return;
    const close = event.currentTarget.querySelector<HTMLButtonElement>("button");
    const content = event.currentTarget.querySelector<HTMLPreElement>("pre");
    const details = event.currentTarget.querySelector<HTMLElement>("summary");
    const last = event.currentTarget.querySelector<HTMLButtonElement>(".artifact-review-accept") ?? details ?? content;
    const destination = event.shiftKey && document.activeElement === close ? last
      : !event.shiftKey && document.activeElement === last ? close
      : !event.shiftKey && document.activeElement === highlight.current ? details ?? close : null;
    if (destination) { event.preventDefault(); destination.focus({ preventScroll: true }); }
  }} onCancel={(event) => { event.preventDefault(); setClosing(true); }} onClick={(event) => { if (event.target === event.currentTarget) setClosing(true); }}>
    <div className="artifact-reference-dialog-body"><header><div><small>{copy("Referenced document")}</small><h2 id={titleId}>{reference.title}</h2></div><button autoFocus type="button" className="icon-button quiet" aria-label={copy("Close document reference")} onClick={() => setClosing(true)}><X size={18} /></button></header>
    <p className="artifact-reference-explanation" id={descriptionId}>{review ? (locale === "zh"
      ? `草稿引用了版本 ${review.originalVersion}。当前显示版本 ${reference.version}，确认后将用于下一条消息。`
      : `Your draft used version ${review.originalVersion}. Review version ${reference.version} below before adding it to your message.`) : copy(range && !sent ? "The highlight shows the passage you want to rewrite." : range ? "The highlighted passage is from the copy sent with this message. Scroll to read it in context." : sent ? "This is the snapshot sent with this message. Later edits do not change it." : "Preview of the saved content selected for your next message.")}</p>
    {partial && <p className="artifact-reference-warning" role="note">{copy("The source run did not complete. This document may be incomplete.")}</p>}
    <pre ref={content} tabIndex={0}>{range ? <>
      {reference.content.slice(0, range.start)}<mark ref={highlight} tabIndex={-1}>{reference.content.slice(range.start, range.end)}</mark>{reference.content.slice(range.end)}
    </> : reference.content}</pre>
    <footer>
      {reference.selection ? <details className="artifact-source-details">
        <summary><ChevronRight size={14} aria-hidden />{locale === "zh" ? "查看来源信息" : "Source details"}</summary>
        <SourceDetails reference={reference} />
      </details> : <><span>{copy("Source document")}</span><SourceDetails reference={reference} /></>}
      {review && <button type="button" className="artifact-review-accept" onClick={review.onAccept}>{locale === "zh" ? "使用此版本" : "Use this version"}</button>}
    </footer></div>
  </dialog>, document.body);
}

function SourceDetails({ reference }: { reference: ArtifactReferenceMessagePart }) {
  return <><code>{reference.artifact_id}</code>{reference.sha256 && <code title="SHA-256">SHA-256 · {reference.sha256}</code>}</>;
}
