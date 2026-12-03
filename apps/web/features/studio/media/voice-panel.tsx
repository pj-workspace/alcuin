"use client";

import { AlcuinApiError } from "@alcuin/sdk";
import { Download, Mic, Square, Upload, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import styles from "./voice.module.css";

const maxAudioBytes = 10 * 1024 * 1024;

type VoicePanelProps = {
  file: File | null;
  onFileChange: (file: File | null) => void;
  onRecordingComplete: (file: File, previous: File | null) => void;
  onClose: () => void;
  onTranscript: (text: string) => void;
};

export function VoicePanel({ file, onFileChange, onRecordingComplete, onClose, onTranscript }: VoicePanelProps) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const [seconds, setSeconds] = useState(0);
  const [url, setUrl] = useState("");
  const [phase, setPhase] = useState<"idle" | "permission" | "recording" | "stopping" | "transcribing">("idle");
  const [error, setError] = useState("");
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    close.current?.focus();
    lifetime.current = new AbortController();
    return () => {
      lifetime.current?.abort();
      if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
      stream.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);
  useEffect(() => {
    if (!file) { setUrl(""); return; }
    const preview = URL.createObjectURL(file);
    setUrl(preview);
    return () => URL.revokeObjectURL(preview);
  }, [file]);
  useEffect(() => {
    if (phase !== "recording") return;
    const started = performance.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((performance.now() - started) / 1000)), 250);
    return () => window.clearInterval(timer);
  }, [phase]);
  async function start() {
    const signal = lifetime.current?.signal;
    setPhase("permission"); setError("");
    try {
      const microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (signal?.aborted) { microphone.getTracks().forEach((track) => track.stop()); return; }
      stream.current = microphone;
      const mimeType = ["audio/webm", "audio/mp4", "audio/ogg"].find((type) => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error("unsupported");
      const rec = new MediaRecorder(microphone, { mimeType });
      recorder.current = rec;
      const chunks: Blob[] = [];
      let bytes = 0;
      let failed = false;
      rec.onerror = () => {
        failed = true;
        microphone.getTracks().forEach((track) => track.stop());
        if (signal?.aborted) return;
        setError(zh ? "录音中断，请重新录音或选择音频文件。" : "Recording was interrupted. Try again or choose an audio file.");
        if (rec.state === "recording") rec.stop();
      };
      rec.ondataavailable = (e) => {
        bytes += e.data.size;
        if (bytes > maxAudioBytes) {
          if (rec.state === "recording") rec.stop();
        } else if (e.data.size) chunks.push(e.data);
      };
      rec.onstop = () => {
        microphone.getTracks().forEach((track) => track.stop());
        // stop() delivers its last dataavailable event asynchronously, including after unmount.
        if (!failed && bytes <= maxAudioBytes && chunks.length) {
          const extension = mimeType === "audio/mp4" ? "m4a" : mimeType === "audio/ogg" ? "ogg" : "webm";
          onRecordingComplete(new File(chunks, `recording.${extension}`, { type: mimeType }), file);
        }
        if (signal?.aborted) return;
        if (bytes > maxAudioBytes) {
          setError(zh ? "录音超过 10 MiB，请缩短录音。" : "Recording exceeds 10 MiB. Record a shorter clip.");
        } else if (!failed && !chunks.length) {
          setError(zh ? "录音为空，请重试。" : "The recording was empty. Try again.");
        }
        setPhase("idle");
      };
      rec.start(1000);
      if (upload.current) upload.current.value = "";
      setSeconds(0); setPhase("recording");
    } catch {
      stream.current?.getTracks().forEach((track) => track.stop());
      if (!signal?.aborted) { setError(zh ? "无法录音，请检查麦克风权限或选择音频文件。" : "Recording unavailable. Check microphone access or choose an audio file."); setPhase("idle"); }
    }
  }
  async function transcribe() {
    if (!file || phase !== "idle") return;
    const signal = lifetime.current?.signal;
    setError(""); setPhase("transcribing");
    try {
      const result = await alcuinApi.transcribeAudio(file, signal);
      if (signal?.aborted) return;
      if (!result.text.trim()) {
        setError(zh ? "未识别到语音，请试听后重新录音或选择其他文件。" : "No speech was detected. Listen to the clip, then record again or choose another file.");
        setPhase("idle");
        return;
      }
      onTranscript(result.text.trim());
    } catch (e) {
      if (signal?.aborted) return;
      const status = e instanceof AlcuinApiError ? e.status : undefined;
      const message = status === 415
        ? (zh ? "请选择 WAV、MP3、M4A、WebM 或 Ogg 音频。" : "Choose a WAV, MP3, M4A, WebM or Ogg audio file.")
        : status === 422
          ? (zh ? "未识别到语音，请检查音频后重试。" : "No speech was detected. Check the audio and try again.")
          : status === 413
            ? (zh ? "音频超过 10 MiB，请选择较小的文件。" : "Audio exceeds 10 MiB. Choose a smaller file.")
            : (zh ? "转写失败，音频已保留，可以重试。" : "Transcription failed. Your audio is ready to retry.");
      setError(message);
      setPhase("idle");
    }
  }
  const title = zh ? "录音或转写音频" : "Record or transcribe audio";
  const savingOnClose = phase === "recording" || phase === "stopping";
  const closeLabel = savingOnClose ? (zh ? "保存录音并收起" : "Save recording and close") : (zh ? "关闭语音面板" : "Close voice panel");
  return <section className={styles.panel} aria-label={title}>
    <header><strong>{title}</strong><button ref={close} type="button" onClick={onClose} aria-label={closeLabel}><X size={14}/>{savingOnClose && closeLabel}</button></header>
    <div className={styles.voiceBody}>
    <div className={styles.actions}>
      <button type="button" disabled={phase !== "idle"} onClick={() => upload.current?.click()}><Upload size={15}/>{zh ? "选择音频文件" : "Choose audio file"}</button>
      <input hidden ref={upload} type="file" aria-label={zh ? "选择音频文件" : "Choose audio file"} accept=".mp3,.mp4,.m4a,.wav,.webm,.ogg" disabled={phase !== "idle"} onChange={(e) => { const next = e.target.files?.[0];
        e.target.value = "";
        if (!next) return;
        if (!next.size || next.size > maxAudioBytes) {
          setError(!next.size ? (zh ? "音频为空，请重新选择。" : "The audio file is empty. Choose another file.") :
            (zh ? "音频超过 10 MiB，请选择较小的文件。" : "Audio exceeds 10 MiB. Choose a smaller file."));
          return;
        }
        setError("");
        onFileChange(next);
      }} />
      {phase === "recording" ? <button className={styles.recording} type="button" onClick={() => {if (recorder.current?.state === "recording") { setPhase("stopping"); recorder.current.stop(); }}}><Square size={13} fill="currentColor"/>{zh ? "停止录音" : "Stop recording"}</button> :
        <button type="button" disabled={phase !== "idle"} onClick={() => void start()}><Mic size={13}/>{zh ? "开始录音" : "Start recording"}</button>}
    </div>
    {file && <div className={styles.clip}>
      <p className={styles.filename}>{file.name}</p>
      {url && <>
        <audio controls src={url} aria-label={zh ? "音频预览" : "Audio preview"}/>
        <div className={styles.clipActions}>
          <a className={styles.download} href={url} download={file.name}><Download size={14}/>{zh ? "下载音频" : "Download audio"}</a>
          <button type="button" disabled={phase !== "idle"} onClick={() => { onFileChange(null); setError(""); }}>{zh ? "移除音频" : "Remove audio"}</button>
        </div>
        <p className={styles.clipHint}>{zh ? "刷新前可下载保存这段音频。" : "Download a copy to keep this audio after refreshing."}</p>
      </>}
    </div>}
    <span role="status" className={styles.status}>
      {phase === "permission" && (zh ? "等待麦克风权限…" : "Waiting for microphone access…")}
      {phase === "recording" && (zh ? "正在录音" : "Recording")}
      {phase === "stopping" && (zh ? "正在保存录音…" : "Saving recording…")}
      {phase === "transcribing" && (zh ? "正在转写…" : "Transcribing…")}
    </span>
    {phase === "recording" && <span role="timer" aria-label={zh ? "录音时长" : "Recording duration"}>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>}
    {error && <p role="alert">{error}</p>}
    </div>
    <footer className={styles.transcription}>
      <small>{zh ? "点击转写会把音频发送给 OpenAI，文字可在发送前修改。" : "Transcribing sends audio to OpenAI. You can edit the text before sending."}</small>
      <button type="button" disabled={!file?.size || file.size > maxAudioBytes || phase !== "idle"} onClick={() => void transcribe()}>{phase === "transcribing" ? (zh ? "正在转写…" : "Transcribing…") : (zh ? "转写到草稿" : "Transcribe to draft")}</button>
    </footer>
  </section>;
}
