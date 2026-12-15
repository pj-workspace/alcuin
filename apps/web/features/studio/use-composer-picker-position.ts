"use client";

import { useLayoutEffect, useRef } from "react";

// Keep the menu above its own trigger even when the writing area grows or
// the visual viewport shrinks around the on-screen keyboard.
export function useComposerPickerPosition(open: boolean, view?: string) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = panel.current;
    const anchor = trigger.current;
    const pane = anchor?.closest(".conversation-pane");
    if (!open || !menu || !pane || !anchor) return;
    const page = menu.querySelector<HTMLElement>('[data-active="true"]');
    const viewport = window.visualViewport;
    function place() {
      if (!menu || !pane || !anchor) return;
      if (page) menu.style.setProperty("--picker-height", Math.ceil(page.offsetHeight + 2) + "px");
      const bounds = pane.getBoundingClientRect();
      const target = anchor.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const viewportLeft = viewport?.offsetLeft ?? 0;
      const viewportRight = viewportLeft + (viewport?.width ?? window.innerWidth);
      menu.style.setProperty("--picker-room", target.top - Math.max(bounds.top, top) - 8 + "px");
      const right = Math.min(target.right, bounds.right - 8, viewportRight - 8);
      const left = Math.max(bounds.left + 8, viewportLeft + 8, right - menu.offsetWidth);
      menu.style.right = (target.right - left - menu.offsetWidth) + "px";
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(pane);
    observer.observe(anchor);
    const composer = anchor.closest(".studio-composer");
    if (composer) observer.observe(composer);
    if (page) observer.observe(page);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [open, view]);
  return { trigger, panel };
}
