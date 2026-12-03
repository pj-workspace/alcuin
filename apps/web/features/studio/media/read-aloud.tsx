"use client";

import { Volume2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import styles from "./voice.module.css";

type SpeechSegment = { url: string; next: number | null };

export function ReadAloud({ runId, renderActions, onActivate }: { runId: string; renderActions(button: ReactNode): ReactNode; onActivate(): void }) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const status = useRef<HTMLSpanElement>(null);
  const request = useRef<AbortController | null>(null);
  const cache = useRef<SpeechSegment[]>([]);
  const player = useRef<HTMLAudioElement>(null);
  const [index, setIndex] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [segment, setSegment] = useState<SpeechSegment | null>(null);

  useEffect(() => {
    const audio = player.current;
    const urls = cache.current;
    return () => {
      request.current?.abort();
      audio?.pause();
      for (const item of urls) URL.revokeObjectURL(item.url);
    };
  }, []);

  function play(index: number) {
    const audio = player.current;
    const item = cache.current[index];
    if (!audio || !item) return;
    setIndex(index);
    setSegment(item);
    audio.src = item.url;
    void audio.play().catch(() => undefined);
  }

  async function next() {
    const nextIndex = index + 1;
    if (cache.current[nextIndex]) { play(nextIndex); return; }
    if (request.current || segment?.next === null) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    player.current?.pause();
    try {
      const result = await alcuinApi.readRunAloud(runId, controller.signal, segment?.next ?? 0);
      if (controller.signal.aborted) return;
      if (!result.audio.size) throw new Error(zh ? "未生成语音。" : "No audio was generated.");
      cache.current.push({ url: URL.createObjectURL(result.audio), next: result.next });
      play(nextIndex);
    } catch (e) {
      if (!controller.signal.aborted) setError(zh ? "语音生成失败，请重试。" : e instanceof Error ? e.message : "Could not generate speech.");
    } finally {
      if (!controller.signal.aborted) { request.current = null; setBusy(false); }
    }
  }
  const idleLabel = zh ? "朗读回复" : "Read aloud";
  const generating = zh ? "正在生成语音…" : "Generating speech…";
  function activate() {
    onActivate();
    if (busy) status.current?.focus({ preventScroll: true });
    else if (segment) player.current?.focus({ preventScroll: true });
    else void next();
  }
  return <>
    {renderActions(<button type="button" onClick={activate}>
      <Volume2 size={16} aria-hidden/>{segment || busy ? (zh ? "查看朗读" : "Show read-aloud controls") : idleLabel}
    </button>)}
    <div className={styles.speech} hidden={!segment && !busy && !error}>
      {busy && <span ref={status} role="status" tabIndex={-1}>{generating}</span>}
      {index > 0 && <button type="button" disabled={busy} onClick={() => play(index - 1)}>
        {zh ? "朗读上一段" : "Read previous segment"}
      </button>}
      {segment && segment.next !== null && <button type="button" disabled={busy} onClick={() => void next()}>
        <Volume2 size={16} aria-hidden/>{zh ? "朗读下一段" : "Read next segment"}
      </button>}
      {(busy || segment) && <span>{zh ? "OpenAI 合成语音" : "AI-generated voice by OpenAI"}</span>}
      {segment && (segment.next !== null || index > 0) && <span role="status">{zh ? `第 ${index + 1} 段` : `Segment ${index + 1}`}</span>}
      <audio ref={player} hidden={!segment} controls aria-label={zh ? "回复朗读" : "Spoken answer"}/>
      {error && <p role="alert">{error}</p>}
    </div>
  </>;
}
