import { useEffectEvent, useLayoutEffect, type RefObject } from "react";

// React's onSelect can miss changes from native selection handles. Listen to
// the field itself, including changes that arrive without keyboard input.
export function useQuoteField(field: RefObject<HTMLTextAreaElement | null>, active: boolean, onChange: (start: number, end: number) => void) {
  const update = useEffectEvent(onChange);
  useLayoutEffect(() => {
    const input = field.current;
    if (!active || !input) return;
    const read = () => update(input.selectionStart, input.selectionEnd);
    input.addEventListener("select", read);
    input.addEventListener("selectionchange", read);
    return () => {
      input.removeEventListener("select", read);
      input.removeEventListener("selectionchange", read);
    };
  }, [active, field]);
}

// Native selection APIs do not consistently scroll readonly textareas on mobile.
// Measure the same wrapped text without touching scroll positions outside the field.
export function selectVisibleRange(input: HTMLTextAreaElement, start: number, end: number, focus = true) {
  if (focus) input.focus({ preventScroll: true });
  input.setSelectionRange(start, end);
  if (input.scrollHeight <= input.clientHeight) return;
  const computed = getComputedStyle(input);
  const mirror = document.createElement("div");
  mirror.setAttribute("aria-hidden", "true");
  for (const property of ["font", "font-variation-settings", "font-feature-settings", "line-height", "letter-spacing",
    "word-spacing", "direction", "text-align", "text-indent", "tab-size", "white-space", "overflow-wrap",
    "word-break", "line-break", "text-transform", "padding"]) {
    mirror.style.setProperty(property, computed.getPropertyValue(property));
  }
  Object.assign(mirror.style, { position: "fixed", top: "0", left: "0", visibility: "hidden",
    pointerEvents: "none", boxSizing: "border-box", width: input.clientWidth + "px", border: "0" });
  const text = document.createTextNode(input.value);
  mirror.append(text);
  input.after(mirror);
  try {
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, end);
    const bounds = range.getBoundingClientRect();
    const top = bounds.top - mirror.getBoundingClientRect().top;
    const margin = Math.max(8, (input.clientHeight - bounds.height) / 2);
    input.scrollTop = Math.max(0, top - margin);
  } finally {
    mirror.remove();
  }
}
