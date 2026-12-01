import { useLayoutEffect, useRef, useState } from "react";

export function useAttachmentDialog(trigger: HTMLButtonElement, onClose: () => void) {
  const dialog = useRef<HTMLDialogElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [closing, setClosing] = useState(false);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => {
      window.clearTimeout(timer.current);
      element.close();
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [trigger]);

  function closeThen(afterExit: () => void) {
    if (timer.current !== undefined) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      afterExit();
      return;
    }
    setClosing(true);
    timer.current = window.setTimeout(afterExit, 160);
  }
  return { dialog, closing, close: () => closeThen(onClose), closeThen };
}
