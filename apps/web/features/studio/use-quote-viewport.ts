import { useLayoutEffect, type RefObject } from "react";

// A bottom sheet can otherwise sit behind the soft keyboard while the
// viewport pans. Keep the search field and results in the visible band.
export function useQuoteViewport(dialog: RefObject<HTMLDialogElement | null>) {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const node = dialog.current;
    if (!viewport || !node) return;
    const fit = () => {
      node.style.setProperty("--visible-height", viewport.height + "px");
      node.style.setProperty("--visible-bottom", Math.max(0, innerHeight - viewport.offsetTop - viewport.height) + "px");
      node.toggleAttribute("data-short", viewport.height < 390);
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
    };
  }, [dialog]);
}
