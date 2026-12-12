"use client";

import { ArrowUpRight, CornerDownLeft } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

import { citationMarkerExcerpts } from "./citation-marker-excerpt";
import type { CitationSource } from "./citation-model";
import styles from "./citation-mentions.module.css";

type Mention = { marker: HTMLButtonElement; excerpt: string };
type Jump = { marker: HTMLButtonElement; trigger: HTMLButtonElement };
function collectMentions(markdown: HTMLElement, eventId: string): Mention[] {
  const markers = Array.from(markdown.querySelectorAll<HTMLButtonElement>(
    `button.citation-inline[data-citation-event="${CSS.escape(eventId)}"]`
  )).filter(marker => marker.closest(".markdown-content") === markdown &&
    !marker.closest("code, pre, .citation-sources") &&
    marker.closest(".citation-response") === markdown.parentElement);
  const excerpts = citationMarkerExcerpts(markers);
  return markers.map(marker => ({ marker, excerpt: excerpts.get(marker) ?? "" }));
}

function focusAtCenter(element: HTMLElement) {
  element.focus({ preventScroll: true });
  element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
}

export function CitationMentions({ source, responseRef, locale, variant = "answer" }: {
  source: CitationSource; responseRef: RefObject<HTMLDivElement | null>; locale: "en" | "zh"; variant?: "answer" | "artifact" | "step";
}) {
  const zh = locale === "zh";
  const documentView = variant === "artifact";
  const title = variant === "step" ? (zh ? "步骤引用位置" : "Mentions in this step")
    : documentView ? (zh ? "文稿引用位置" : "Mentions in this document") : zh ? "正文引用位置" : "Mentions in this answer";
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [jump, setJump] = useState<Jump | null>(null);
  const returnButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const response = responseRef.current;
    if (!response) return;
    let markdown: HTMLElement | null = null;
    let timer: number | undefined;
    function refresh() {
      timer = undefined;
      const next = markdown ? collectMentions(markdown, source.eventId) : [];
      setMentions(previous => previous.length === next.length && next.every((value, index) =>
        value.marker === previous[index].marker && value.excerpt === previous[index].excerpt) ? previous : next);
      setJump(current => current && !next.some(value => value.marker === current.marker) ? null : current);
    }
    const changes = new MutationObserver(() => { timer ??= window.setTimeout(refresh, 120); });
    function bind() {
      const current = response!.querySelector<HTMLElement>(`:scope > .markdown-${variant === "step" ? "artifact" : variant}`);
      if (current === markdown) return;
      changes.disconnect();
      markdown = current;
      if (markdown) changes.observe(markdown, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-citation-event"] });
      window.clearTimeout(timer);
      refresh();
    }
    bind();
    const replacement = new MutationObserver(bind);
    replacement.observe(response, { childList: true });
    return () => { changes.disconnect(); replacement.disconnect(); window.clearTimeout(timer); };
  }, [source.eventId, responseRef, variant]);

  useLayoutEffect(() => {
    if (!jump) return;
    const { marker, trigger } = jump;
    marker.classList.add(styles.target);
    function positionReturn() {
      const control = returnButton.current;
      if (!control) return;
      const rect = marker.getBoundingClientRect();
      const top = rect.top - control.offsetHeight - 8;
      control.style.top = Math.max(8, Math.min(window.innerHeight - control.offsetHeight - 8,
        top >= 8 ? top : rect.bottom + 8)) + "px";
      control.style.left = Math.max(8, Math.min(window.innerWidth - control.offsetWidth - 8, rect.left)) + "px";
    }
    positionReturn();
    window.addEventListener("scroll", positionReturn, true);
    window.addEventListener("resize", positionReturn);
    function keydown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        focusAtCenter(trigger);
        setJump(null);
      } else if (event.key === "Tab" && !event.shiftKey) {
        event.preventDefault();
        returnButton.current?.focus({ preventScroll: true });
      }
    }
    function outside(event: Event) {
      const target = event.target;
      if (!(target instanceof Element) || marker.contains(target) || returnButton.current?.contains(target)) return;
      const preview = target.closest("dialog.citation-preview");
      if (preview && marker.getAttribute("aria-controls") === preview.id) return;
      if (target.closest("dialog.citation-document-dialog, dialog.citation-review-dialog")) return;
      setJump(null);
    }
    const visibility = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting && !document.querySelector("dialog:modal")) setJump(null);
    });
    visibility.observe(marker);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    marker.addEventListener("keydown", keydown);
    return () => {
      visibility.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      marker.classList.remove(styles.target);
      marker.removeEventListener("keydown", keydown);
      window.removeEventListener("scroll", positionReturn, true);
      window.removeEventListener("resize", positionReturn);
    };
  }, [jump]);

  return <section className={styles.mentions} aria-label={title}>
    <div className={styles.heading}>{title}<span>{mentions.length}</span></div>
    {mentions.length === 0 ? <p>{variant === "step" ? (zh ? "这一步未引用此来源。" : "This step does not cite this source.")
      : documentView ? (zh ? "文稿中未引用此来源。" : "This source is not cited in the document.") : zh ? "正文中未引用此来源。" : "This source is not cited in the answer."}</p> :
      <ol>{mentions.map(({ marker, excerpt }, index) => <li key={index}>
        <button type="button" onClick={event => {
          if (!marker.isConnected || marker.dataset.citationEvent !== source.eventId) return;
          setJump({ marker, trigger: event.currentTarget });
          focusAtCenter(marker);
        }}>
          <span className={styles.ordinal}>{index + 1}</span>
          <span>{excerpt || (zh ? "查看引用位置" : "View citation location")}</span>
          <ArrowUpRight size={13} aria-hidden="true" />
        </button>
      </li>)}</ol>}
    {jump && createPortal(<button type="button" ref={returnButton} className={styles.back} onKeyDown={event => {
      if (event.key === "Tab" && event.shiftKey) {
        event.preventDefault();
        jump.marker.focus({ preventScroll: true });
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.currentTarget.click();
      }
    }} onClick={() => {
      focusAtCenter(jump.trigger);
      setJump(null);
    }}><CornerDownLeft size={15} aria-hidden="true" />{zh ? "返回来源" : "Back to source"}</button>, jump.marker.closest("dialog") ?? document.body)}
  </section>;
}
