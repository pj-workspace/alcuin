"use client";

import type { MessageReferencePointer } from "@alcuin/contracts";
import { BookmarkCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { matchesSavedPassage } from "./save-passage";
import styles from "./save-passage.module.css";

export async function savePassage(pointer: MessageReferencePointer, expected: string, signal: AbortSignal, zh: boolean) {
  const request = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  try {
    const saved = await alcuinApi.savePassage(pointer, request);
    request.throwIfAborted();
    if (matchesSavedPassage(pointer, expected, saved)) return;
  } catch {
    throw new Error(zh ? "收藏失败，请重试。" : "Couldn’t save the passage. Try again.");
  }
  throw new Error(zh ? "无法核对原文。" : "Couldn’t verify the original passage.");
}

export function SavedPassageNotice({ setSaved }: { setSaved(value: boolean): void }) {
  const zh = useI18n().locale === "zh";
  const notice = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    function outside(event: Event) {
      if (event.target instanceof Node && !notice.current?.contains(event.target)) setSaved(false);
    }
    const timer = paused ? undefined : window.setTimeout(() => setSaved(false), 6000);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [setSaved, paused]);

  return createPortal(<div className={styles.notice} ref={notice} role="status"
    onMouseEnter={() => setPaused(true)} onMouseLeave={e => setPaused(e.currentTarget.matches(":focus-within"))}
    onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
    <BookmarkCheck size={18} aria-hidden />
    {zh ? "片段已收藏" : "Passage saved"}
    <button type="button" onClick={() => {
      setSaved(false);
      window.dispatchEvent(new Event("alcuin:open-saved-passages"));
    }}>{zh ? "查看收藏" : "View saved passages"}</button>
  </div>, document.body);
}
