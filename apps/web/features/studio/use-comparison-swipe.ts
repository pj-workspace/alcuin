"use client";

import { useEffect, type RefObject } from "react";

function ownsTouch(target: EventTarget | null, pair: HTMLElement) {
  if (!(target instanceof Element)) return true;
  if (target.closest('a, button, input, select, textarea, label, summary, audio, video, [contenteditable], [role="button"], [role="link"], [role="slider"]')) return true;
  // Leave wide code blocks and tables to their own scrollers, even at the edges.
  for (let node: Element | null = target; node && node !== pair; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth && /^(auto|scroll)$/.test(getComputedStyle(node).overflowX)) return true;
  }
  return false;
}

export function useComparisonSwipe(
  ref: RefObject<HTMLDivElement | null>,
  selected: number,
  select: (index: number) => void,
) {
  useEffect(() => {
    const pair = ref.current;
    if (!pair) return;
    const mobile = window.matchMedia("(max-width: 760px)");
    let start: Touch | null = null;
    let dragging = false;
    let direction = 1;

    const reset = () => {
      start = null;
      if (!dragging) return;
      dragging = false;
      pair.removeAttribute("data-dragging");
      pair.style.removeProperty("--swipe-offset");
    };

    const begin = (event: TouchEvent) => {
      reset();
      if (!mobile.matches || event.touches.length !== 1 || event.defaultPrevented ||
          window.getSelection()?.isCollapsed === false || ownsTouch(event.target, pair)) return;
      start = event.touches[0];
      direction = getComputedStyle(pair).direction === "rtl" ? -1 : 1;
    };

    const move = (event: TouchEvent) => {
      if (!start) return;
      const touch = event.touches[0];
      if (!event.cancelable || event.touches.length !== 1 || touch.identifier !== start.identifier ||
          window.getSelection()?.isCollapsed === false) return reset();
      const dx = touch.clientX - start.clientX;
      const dy = touch.clientY - start.clientY;
      if (!dragging) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
        if (Math.abs(dx) < Math.abs(dy) * 1.5) return reset();
        dragging = true;
        pair.setAttribute("data-dragging", "");
      }
      event.preventDefault();
      const towardOther = (selected === 1 ? 1 : -1) * direction;
      const distance = dx * towardOther > 0 ? Math.min(pair.clientWidth, Math.abs(dx)) : Math.abs(dx) * 0.12;
      pair.style.setProperty("--swipe-offset", (Math.sign(dx) * distance) + "px");
    };

    const end = (event: TouchEvent) => {
      if (!start || !dragging) return reset();
      if (event.cancelable) event.preventDefault();
      const touch = event.changedTouches[0];
      const dx = touch.clientX - start.clientX;
      const dy = touch.clientY - start.clientY;
      const threshold = Math.max(44, Math.min(88, pair.clientWidth * 0.18));
      reset();
      if (event.touches.length || window.getSelection()?.isCollapsed === false ||
          Math.abs(dx) < Math.max(threshold, Math.abs(dy) * 1.5)) return;
      const next = dx * direction > 0 ? 0 : 1;
      if (selected !== next) select(next);
    };

    pair.addEventListener("touchstart", begin, { passive: true });
    pair.addEventListener("touchmove", move, { passive: false });
    pair.addEventListener("touchend", end, { passive: false });
    pair.addEventListener("touchcancel", reset);
    mobile.addEventListener("change", reset);
    return () => {
      reset();
      pair.removeEventListener("touchstart", begin);
      pair.removeEventListener("touchmove", move);
      pair.removeEventListener("touchend", end);
      pair.removeEventListener("touchcancel", reset);
      mobile.removeEventListener("change", reset);
    };
  }, [ref, selected, select]);
}
