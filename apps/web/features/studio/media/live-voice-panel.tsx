"use client";

import type { Thread } from "@alcuin/contracts";
import { Bookmark, CircleStop, Mic, MicOff, Phone, PhoneOff, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { AgentPresenceOrb } from "../agent-presence-orb";
import { observeMicrophoneLevel } from "./microphone-level";
import { useRealtimeVoice } from "./realtime-voice";
import { VoiceTurnEditor } from "./voice-turn-editor";
import { effectiveVoiceText, voiceDraftText, interruptedReplyNote, takeoverLabel, type VoiceCallReview, type VoiceExcerpt } from "./voice-excerpt";
import styles from "./live-voice-panel.module.css";

const copy = {
  en: {
    title: "Live voice call", close: "Close voice call", idle: "Ready to talk", connecting: "Connecting…", reconnecting: "Reconnecting…", connection_lost: "The connection was lost. You can review completed turns or reconnect.", connected: "Connected", listening: "Listening", speaking: "Assistant speaking", muted: "Microphone muted", ended: "Call ended", error: "Call interrupted",
    consent: "Starting shares your microphone audio, the agent’s instructions and applicable rules, your preferences and recent chat text with OpenAI. Speak over a reply or tap Interrupt reply to take a turn.",
    interrupt: "Interrupt reply", muteShort: "Mute", unmuteShort: "Unmute", preparingReply: "Assistant preparing a reply", userSpeaking: "You’re speaking",
    closeHint: "Closing stops the microphone immediately. You can review completed speech in the message composer.",
    transcript: "Live transcript", user: "You", assistant: "Assistant", interrupted: "Interrupted", partial: "In progress", start: "Start call", retry: "Reconnect", mute: "Mute microphone", unmute: "Unmute microphone", end: "End call", add: "Add transcript to draft",
    highlight: "Highlight turn", highlighted: "Highlighted", selectHighlights: "Select highlights", attach: "Attach as a source", selectAll: "Select all", clear: "Clear selection", selected: "selected", awaiting: "Your conversation will appear here as you speak.", empty: "There is no transcript for this call.",
    microphone_denied: "Allow microphone access in your browser, then try again.", unavailable: "Live voice is unavailable. Check the microphone, browser and voice provider settings.", connection_failed: "The connection failed. Check your connection and try again.", timeout: "The connection timed out. Try reconnecting.", playback_failed: "Audio playback was blocked. Check your browser’s audio settings and reconnect.",
  },
  zh: {
    title: "实时语音通话", close: "关闭语音通话", idle: "准备通话", connecting: "正在连接…", reconnecting: "正在恢复连接…", connection_lost: "连接已中断。你可以审阅已完成的发言，或重新连接。", connected: "已连接", listening: "正在聆听", speaking: "助手正在说话", muted: "麦克风已静音", ended: "通话已结束", error: "通话中断",
    consent: "开始通话后，OpenAI 会接收你的语音、助手指令和适用规则、你的偏好，以及最近的聊天文字。想接话时，直接开口或点「打断回复」即可。",
    interrupt: "打断回复", muteShort: "静音", unmuteShort: "取消静音", preparingReply: "助手正在准备回复", userSpeaking: "你正在说话",
    closeHint: "关闭后会立即停用麦克风。你可以回到消息输入框审阅已完成的发言。",
    transcript: "实时转写", user: "你", assistant: "助手", interrupted: "已中断", partial: "转写中", start: "开始通话", retry: "重新连接", mute: "麦克风静音", unmute: "取消麦克风静音", end: "结束通话", add: "将转写加入草稿",
    highlight: "标记重点", highlighted: "已标重点", selectHighlights: "仅选重点", attach: "作为来源附件", selectAll: "全选", clear: "清空选择", selected: "已选", awaiting: "说话后，双方的对话将显示在这里。", empty: "本次通话没有转写内容。",
    microphone_denied: "请在浏览器中允许使用麦克风，然后重试。", unavailable: "实时语音暂不可用，请检查麦克风、浏览器及语音服务配置。", connection_failed: "连接失败，请检查网络后重新连接。", timeout: "连接超时，请重新连接。", playback_failed: "浏览器阻止了音频播放，请检查声音设置后重新连接。",
  },
};

export function LiveVoicePanel({ ensureThread, onClose, onAddTranscript, onAttachSource, onPark }: {
  ensureThread: () => Promise<Thread>;
  onClose: (parkedOnClose?: boolean) => void;
  onPark: (excerpt: VoiceCallReview, excludedPositions: number[]) => void;
  onAddTranscript: (text: string) => void;
  onAttachSource: (excerpt: VoiceExcerpt) => string | null;
}) {
  const { locale } = useI18n();
  const words = copy[locale];
  const audioRef = useRef<HTMLAudioElement>(null);
  const {
    status: callStatus, session, activity, transcript: turns, completedTranscript, muted, error,
    userSpeaking, canInterrupt, getMicrophoneStream, speechInterruptedReply, interrupt,
    start: connect, end: disconnect, toggleMute,
  } = useRealtimeVoice(audioRef);
  const [preparing, setPreparing] = useState(false);
  const [prepareFailed, setPrepareFailed] = useState(false);
  const [highlights, setHighlights] = useState<Set<string>>(() => new Set());
  const [manualExclusions, setExcluded] = useState<Set<string> | null>(null);
  const [corrections, setCorrections] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [editing, setEditing] = useState<string | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [manualInterruption, setInterruptedReply] = useState(false);
  const interruptedReply = manualInterruption || speechInterruptedReply;
  const microphoneRing = useRef<HTMLSpanElement>(null);
  const pendingStart = useRef<AbortController | null>(null);
  const parked = useRef<typeof session>(null);
  const closing = useRef(false);
  const parkOnUnmount = useRef<() => boolean>(() => false);
  const exitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const log = useRef<HTMLOListElement>(null);
  const follow = useRef(true);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const recovering = callStatus === "reconnecting";
  const active = callStatus === "connected" || recovering;
  const connecting = preparing || callStatus === "connecting";
  const finished = !connecting && (callStatus === "ended" || callStatus === "error");
  const transcript = turns.filter((turn) => turn.text.trim() && (!finished || turn.status === "completed"));
  const reviewing = finished && transcript.length > 0;
  const reviewTurn = (turn: (typeof turns)[number], index: number) => ({
    ...(turn.tookOverReply ? { tookOverReply: turn.tookOverReply } : {}),
    position: index + 1, role: turn.role, text: turn.text, correction: corrections.get(turn.id),
  });
  const isExcluded = (id: string) => manualExclusions?.has(id) ?? (highlights.size > 0 && !highlights.has(id));
  const selected = transcript.flatMap((turn, index) => isExcluded(turn.id) ? [] : [reviewTurn(turn, index)]);
  const visibleHighlights = transcript.filter(turn => highlights.has(turn.id)).length;
  const replying = callStatus === "connected" && !userSpeaking && (activity === "speaking" || canInterrupt);
  const monitorInput = callStatus === "connected" && !muted && !replying;
  useEffect(() => {
    if (!monitorInput || !microphoneRing.current) return;
    const stream = getMicrophoneStream();
    if (stream) return observeMicrophoneLevel(stream, microphoneRing.current);
  }, [monitorInput, getMicrophoneStream]);
  const activityLabel = userSpeaking ? words.userSpeaking : activity === "speaking" ? words.speaking :
    canInterrupt ? words.preparingReply : muted ? words.muted : words.listening;
  const orbState = connecting || recovering ? "connecting" : userSpeaking ? "listening" : active && activity === "speaking" ? "composing" : canInterrupt ? "solving" : "breathing";
  const status = connecting ? words.connecting : prepareFailed ? words.error : recovering ? words.reconnecting : active ? activityLabel : words[callStatus];

  useLayoutEffect(() => {
    parkOnUnmount.current = park;
  });

  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current;
    element?.showModal();
    const invalidateStart = () => {
      pendingStart.current?.abort();
      pendingStart.current = null;
      setPreparing(false);
    };
    window.addEventListener("pagehide", invalidateStart);
    return () => {
      window.removeEventListener("pagehide", invalidateStart);
      pendingStart.current?.abort();
      clearTimeout(exitTimer.current);
      if (!closing.current) parkOnUnmount.current();
      element?.close();
      if (!closing.current && previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (!finished && follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns, finished]);

  useLayoutEffect(() => {
    if (!reviewing || closing.current || !log.current) return;
    reviewHeading.current?.focus({ preventScroll: true });
    const list = log.current;
    const firstHighlight = list.querySelector<HTMLElement>("[data-highlighted]");
    list.scrollTop = firstHighlight
      ? list.scrollTop + firstHighlight.getBoundingClientRect().top - list.getBoundingClientRect().top
      : 0;
  }, [reviewing]);

  async function start() {
    if (pendingStart.current || closing.current) return;
    const attempt = new AbortController();
    pendingStart.current = attempt;
    setPreparing(true);
    setPrepareFailed(false);
    try {
      const thread = await ensureThread();
      if (attempt.signal.aborted) return;
      if (callStatus === "error") park();
      setPreparing(false);
      setExcluded(null);
      setHighlights(new Set());
      setCorrections(new Map());
      setEditing(null);
      setAttachError(null);
      setInterruptedReply(false);
      follow.current = true;
      await connect(thread.id);
    } catch {
      if (!attempt.signal.aborted) setPrepareFailed(true);
    } finally {
      if (!attempt.signal.aborted) {
        pendingStart.current = null;
        setPreparing(false);
      }
    }
  }

  function end() {
    pendingStart.current?.abort();
    pendingStart.current = null;
    setPreparing(false);
    disconnect();
  }

  function park() {
    if (!session || parked.current === session) return false;
    const completed = completedTranscript();
    if (!completed.length) return false;
    parked.current = session;
    onPark({
      ...session,
      interruptedReply,
      ...(highlights.size ? { highlightedPositions: completed.flatMap((turn, index) => highlights.has(turn.id) ? [index + 1] : []) } : {}),
      turns: completed.map(reviewTurn),
    }, completed.flatMap((turn, index) => isExcluded(turn.id) ? [index + 1] : []));
    return true;
  }

  function close(consumed = false) {
    if (closing.current || editing !== null) return;
    closing.current = true;
    end();
    const parkedOnClose = !consumed && park();
    const element = dialog.current;
    // Release native modal focus before the composer or parked review takes it.
    const finishClose = () => {
      element?.close();
      onClose(parkedOnClose);
    };
    if (consumed || !element || !window.matchMedia("(prefers-reduced-motion: no-preference)").matches) {
      finishClose();
      return;
    }
    element.dataset.closing = "true";
    exitTimer.current = setTimeout(finishClose, 160);
  }

  return createPortal(<dialog ref={dialog} className={styles.dialog} aria-labelledby={id}
    onClickCapture={(event) => {
      if (closing.current) {
        event.preventDefault();
        event.stopPropagation();
      }
    }}
    onCancel={(event) => { event.preventDefault(); close(); }}
    onClick={(event) => { if (event.target === dialog.current) close(); }}>
    <div className={styles.panel}>
      <header><h2 id={id}>{words.title}</h2><button className={styles.close} type="button" disabled={editing !== null} aria-label={words.close}
        title={active || connecting ? words.closeHint : undefined} aria-describedby={active || connecting ? id + "-close-hint" : undefined} onClick={() => close()}><X size={18} /></button></header>
      <span hidden id={id + "-close-hint"}>{words.closeHint}</span>
      <div className={styles.body}>
        <div className={styles.stage} data-review={finished && transcript.length > 0}>
          <div className={styles.orbFrame}>
            <span ref={microphoneRing} data-microphone-level="" className={styles.microphoneRing} aria-hidden="true" />
            <AgentPresenceOrb state={orbState}
              active={connecting || recovering || (active && (!muted || replying))} size={finished && transcript.length > 0 ? 30 : 72} />
          </div>
          <div role="status" aria-atomic="true" className={styles.status}>
            <strong key={status}>{status}</strong>
            {(replying || recovering) && muted && <span className={styles.muted}><MicOff size={12} aria-hidden/>{words.muted}</span>}
          </div>
        </div>
        {(callStatus === "idle" || callStatus === "error") && <p className={styles.note}>{words.consent}</p>}
        {prepareFailed && <p role="alert" className={styles.note}>{words.connection_failed}</p>}
        {error && <p role="alert" className={styles.note}>{words[error]}</p>}
        {(active || finished) && <section className={styles.transcript}>
          <div className={styles.transcriptHeading}>
            <h3 ref={reviewHeading} tabIndex={reviewing ? -1 : undefined}>{reviewing ? (locale === "zh" ? "选择要保留的发言" : "Choose what to keep") : words.transcript}</h3>
            {active && transcript.length > 0 && <span className={styles.markHint} data-marked={visibleHighlights > 0} aria-live="polite" aria-atomic="true">
              {visibleHighlights
                ? (locale === "zh" ? `已标 ${visibleHighlights} 条重点` : `${visibleHighlights} highlighted`)
                : (locale === "zh" ? "点书签标重点" : "Tap a bookmark to highlight")}
            </span>}
          </div>
          {finished && transcript.length > 0 && <div className={styles.selection}>
            <span aria-live="polite">{locale === "zh" ? `${words.selected} ${selected.length}/${transcript.length} 条` : `${selected.length} of ${transcript.length} ${words.selected}`}</span>
            <button type="button" disabled={editing !== null || selected.length === transcript.length} onClick={() => {
              setAttachError(null);
              setExcluded(new Set());
            }}>{words.selectAll}</button>
            {highlights.size > 0 && <button type="button" disabled={editing !== null || transcript.every(turn => !isExcluded(turn.id) === highlights.has(turn.id))} onClick={() => {
              setAttachError(null);
              setExcluded(null);
            }}>{words.selectHighlights}</button>}
            <button type="button" disabled={editing !== null || !selected.length} onClick={() => {
              setAttachError(null);
              setExcluded(new Set(transcript.map((turn) => turn.id)));
            }}>{words.clear}</button>
          </div>}
          {transcript.length ? <ol ref={log} data-review={finished} onScroll={() => { const el = log.current; if (el) follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
            {transcript.map((turn, index) => <li key={turn.id} data-speaker={turn.role} data-highlighted={highlights.has(turn.id) || undefined}>{finished && <input
              id={id + "-check-" + index} type="checkbox" disabled={editing !== null} checked={!isExcluded(turn.id)} aria-label={words[turn.role] + (locale === "zh" ? "：" : ": ") + effectiveVoiceText(reviewTurn(turn, index))}
              onChange={() => {
                setAttachError(null);
                setExcluded((previous) => {
                  const next = new Set(previous ?? transcript.filter(item => isExcluded(item.id)).map(item => item.id));
                  if (!next.delete(turn.id)) next.add(turn.id);
                  return next;
                });
              }} />}<div id={id + "-turn-" + index}><strong>{words[turn.role]}</strong>
              {turn.role === "user" && turn.tookOverReply && <small data-took-over-reply="">{takeoverLabel(locale)}</small>}
              {finished && highlights.has(turn.id) && <span className={styles.marked} role="img" aria-label={words.highlighted}><Bookmark size={13} fill="currentColor" aria-hidden /></span>}
              {turn.status !== "completed" && <small>{turn.status === "interrupted" ? words.interrupted : finished ? words.interrupted : words.partial}</small>}{finished ? <VoiceTurnEditor
                turn={reviewTurn(turn, index)} locale={locale} selectionInputId={id + "-check-" + index}
                editing={editing === turn.id} disabled={editing !== null && editing !== turn.id}
                onEditingChange={open => setEditing(open ? turn.id : null)}
                onCorrection={correction => {
                  setAttachError(null);
                  setCorrections(previous => {
                    const next = new Map(previous);
                    if (correction === undefined) next.delete(turn.id);
                    else next.set(turn.id, correction);
                    return next;
                  });
                }} /> : <p>{turn.text}</p>}</div>
              {!finished && turn.status !== "interrupted" && <button type="button" className={styles.bookmark}
                aria-label={words.highlight} aria-describedby={id + "-turn-" + index} aria-pressed={highlights.has(turn.id)}
                title={highlights.has(turn.id) ? (locale === "zh" ? "取消重点" : "Remove highlight") : words.highlight}
                onClick={() => setHighlights(previous => {
                  const next = new Set(previous);
                  if (!next.delete(turn.id)) next.add(turn.id);
                  return next;
                })}><Bookmark size={16} aria-hidden /></button>}
            </li>)}
          </ol> : <p>{finished ? words.empty : words.awaiting}</p>}
        </section>}
        {finished && (interruptedReply || transcript.length > 0) && <p className={styles.note}>
          {interruptedReply && <span>{interruptedReplyNote(locale)} </span>}
          {transcript.length > 0 && (locale === "zh" ? "作为来源附件时，仅将勾选的发言上传到工作区。" :
            "Attaching a source uploads only the selected words to this workspace.")}
        </p>}
        {finished && attachError && <p className={styles.note} role="alert">{attachError}</p>}
      </div>
      <footer data-live={active || undefined}>
        {!connecting && (callStatus === "idle" || callStatus === "error") && <button className={styles.primary} type="button" disabled={editing !== null} onClick={() => void start()}><Phone size={16} />{callStatus === "error" || prepareFailed ? words.retry : words.start}</button>}
        {active && <>
          <button type="button" aria-pressed={muted} aria-label={muted ? words.unmute : words.mute} onClick={toggleMute}>{muted ? <MicOff size={18} /> : <Mic size={18} />}{muted ? words.unmuteShort : words.muteShort}</button>
          <button className={styles.interrupt} type="button" aria-disabled={!canInterrupt} tabIndex={canInterrupt ? 0 : -1} onClick={() => { if (canInterrupt && interrupt()) setInterruptedReply(true); }}><CircleStop size={18} />{words.interrupt}</button>
        </>}
        {(connecting || active) && <button className={styles.end} type="button" onClick={end}><PhoneOff size={18} />{words.end}</button>}
        {finished && transcript.length > 0 && <><button className={styles.primary} type="button" disabled={editing !== null || !selected.length} onClick={() => {
          if (closing.current) return;
          onAddTranscript(voiceDraftText(selected, locale));
          close(true);
        }}>{words.add}</button>
          <button type="button" disabled={editing !== null || !selected.length || !session} onClick={() => {
            if (!session || closing.current) return;
            const message = onAttachSource({ ...session, turns: selected });
            if (message) setAttachError(message);
            else close(true);
          }}>{words.attach}</button></>}
      </footer>
      <audio ref={audioRef} autoPlay />
    </div>
  </dialog>, document.body);
}
