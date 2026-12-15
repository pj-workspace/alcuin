"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";

export type ResponseField = "answer" | "reason" | "correction";
type Visit = { key: string; href: string; field: ResponseField; cancel: AbortController };
type Editor = { key: string; resume: (visit: Visit) => void };

const editors = new WeakMap<HTMLElement, Editor>();
let visit: Visit | undefined;

// A click can span a Next route change. The URL stays a plain request link:
// copying it, reloading or walking back in history never requests editor focus.
export function prepareResponseFocus(href: string, key: string | null, field?: ResponseField) {
  visit?.cancel.abort();
  if (!key || !field) return;
  const cancel = new AbortController();
  visit = { key, href, field, cancel };
  const stop = () => cancel.abort();
  const timer = window.setTimeout(stop, 15_000);
  for (const event of ["pointerdown", "keydown", "wheel", "touchmove", "popstate", "pagehide"]) {
    window.addEventListener(event, stop, { signal: cancel.signal, passive: true });
  }
  cancel.signal.addEventListener("abort", () => {
    window.clearTimeout(timer);
    if (visit?.cancel === cancel) visit = undefined;
  }, { once: true });
}

// Called only after the chat or task landing has resolved the exact card.
export function resumeResponseFocus(card: HTMLElement) {
  if (!visit || visit.href !== window.location.pathname + window.location.search) return;
  const editor = editors.get(card);
  if (!editor || editor.key !== visit.key || card.dataset.state !== "pending") return;
  editor.resume(visit);
}

export function useResponseEditor(card: RefObject<HTMLElement | null>, key: string | null,
  reveal: (field: ResponseField) => "wait" | "open" | "skip") {
  const requested = useRef<Visit | null>(null);
  useLayoutEffect(() => {
    const root = card.current;
    if (!root || !key) return;
    function resume(intent: Visit) {
      requested.current = null;
      if (intent !== visit || intent.key !== key || !root?.contains(document.activeElement)
        || intent.href !== window.location.pathname + window.location.search) return;
      const state = reveal(intent.field);
      if (state === "skip") { intent.cancel.abort(); return; }
      const editor = root.querySelector<HTMLTextAreaElement>(`textarea[data-response-field="${intent.field}"]`);
      if (state === "wait" || !editor || editor.disabled || !editor.getClientRects().length) {
        // An encrypted answer or a collapsed editor may need another render.
        requested.current = intent;
        return;
      }
      intent.cancel.abort();
      editor.focus({ preventScroll: true });
      editor.setSelectionRange(editor.value.length, editor.value.length);
      editor.scrollTop = editor.scrollHeight;
      editor.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
    editors.set(root, { key, resume });
    if (requested.current) resume(requested.current);
    return () => { editors.delete(root); };
  });
}
