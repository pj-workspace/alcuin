"use client";

import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { finishRealtimeEvents, initialRealtimeEvents, interruptRealtimeEvents, receiveRealtimeEvent, visibleTranscript } from "./realtime-events";

type Status = "idle" | "connecting" | "reconnecting" | "connected" | "ended" | "error";
type VoiceError = "microphone_denied" | "unavailable" | "connection_failed" | "timeout" | "playback_failed" | "connection_lost";
type Call = {
  abort: AbortController;
  events: ReturnType<typeof initialRealtimeEvents>;
  cancelRequests: Set<string>;
  recovering?: boolean;
  mic?: MediaStream;
  remote?: MediaStream;
  audio?: HTMLAudioElement;
  peer?: RTCPeerConnection;
  channel?: RTCDataChannel;
  timer?: ReturnType<typeof setTimeout>;
};

function dispose(call: Call) {
  call.abort.abort();
  clearTimeout(call.timer);
  if (call.channel) {
    call.channel.onopen = call.channel.onclose = call.channel.onerror = call.channel.onmessage = null;
    call.channel.close();
  }
  if (call.peer) {
    call.peer.onconnectionstatechange = call.peer.ontrack = null;
    call.peer.close();
  }
  for (const stream of [call.mic, call.remote]) {
    stream?.getTracks().forEach((track) => { track.onended = null; track.stop(); });
  }
  if (call.audio) {
    call.audio.srcObject = null;
    call.audio.muted = false;
  }
}

export function useRealtimeVoice(audioRef: RefObject<HTMLAudioElement | null>) {
  const active = useRef<Call | null>(null);
  const getMicrophoneStream = useCallback(() => active.current?.mic, []);
  const [status, setStatus] = useState<Status>("idle");
  const [session, setSession] = useState<{ startedAt: string; model: string } | null>(null);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<VoiceError | null>(null);
  const [events, setEvents] = useState(initialRealtimeEvents);
  const transcript = useMemo(() => visibleTranscript(events), [events]);
  const finalEvents = useRef(events);
  const completedTranscript = useCallback(() => {
    const current = active.current?.events ?? finalEvents.current;
    return visibleTranscript(current).filter(turn => turn.status === "completed" && turn.text.trim());
  }, []);
  const finish = useCallback((call: Call, reason?: VoiceError) => {
    if (active.current !== call) return;
    active.current = null;
    dispose(call);
    finalEvents.current = finishRealtimeEvents(call.events);
    setEvents(finalEvents.current);
    setError(reason ?? null);
    setMuted(false);
    setStatus(reason ? "error" : "ended");
  }, []);
  const end = useCallback(() => { if (active.current) finish(active.current); }, [finish]);
  useEffect(() => {
    window.addEventListener("pagehide", end);
    return () => {
      window.removeEventListener("pagehide", end);
      const call = active.current;
      active.current = null;
      if (call) {
        finalEvents.current = finishRealtimeEvents(call.events);
        dispose(call);
      }
    };
  }, [end]);

  const start = useCallback(async (threadId: string) => {
    if (active.current) return;
    const call: Call = { abort: new AbortController(), events: initialRealtimeEvents(), cancelRequests: new Set() };
    const startedAt = new Date().toISOString();
    active.current = call;
    finalEvents.current = call.events;
    setSession(null);
    const alive = () => active.current === call;
    setEvents(call.events);
    setMuted(false);
    setError(null);
    setStatus("connecting");
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
      finish(call, "unavailable");
      return;
    }
    call.timer = setTimeout(() => finish(call, "timeout"), 30_000);
    try {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!alive()) { mic.getTracks().forEach((track) => track.stop()); return; }
      call.mic = mic;
      const peer = call.peer = new RTCPeerConnection();
      const tracks = mic.getAudioTracks();
      if (!tracks.length) { finish(call, "unavailable"); return; }
      for (const track of tracks) {
        track.onended = () => finish(call, "connection_failed");
        peer.addTrack(track, mic);
      }
      peer.ontrack = ({ streams, track }) => {
        if (!alive()) { track.stop(); return; }
        const stream = streams[0] ?? new MediaStream([track]);
        call.remote = stream;
        const audio = audioRef.current;
        if (!audio) { finish(call, "playback_failed"); return; }
        call.audio = audio;
        audio.muted = call.events.playbackMuted;
        audio.srcObject = stream;
        void audio.play().catch(() => finish(call, "playback_failed"));
      };
      peer.onconnectionstatechange = () => {
        if (!alive()) return;
        if (peer.connectionState === "failed" || peer.connectionState === "closed") finish(call, "connection_failed");
        if (peer.connectionState === "disconnected" && call.channel?.readyState === "open" && !call.recovering) {
          call.recovering = true;
          setStatus("reconnecting");
          clearTimeout(call.timer);
          call.timer = setTimeout(() => finish(call, "connection_lost"), 10_000);
        }
        if (peer.connectionState === "connected" && call.channel?.readyState === "open") {
          call.recovering = false;
          clearTimeout(call.timer);
          setStatus("connected");
        }
      };
      const channel = call.channel = peer.createDataChannel("oai-events");
      channel.onopen = () => {
        if (!alive() || peer.connectionState === "disconnected") return;
        clearTimeout(call.timer);
        setStatus("connected");
      };
      channel.onerror = channel.onclose = () => finish(call, "connection_failed");
      channel.onmessage = ({ data }) => {
        if (!alive() || typeof data !== "string") return;
        let event;
        try { event = JSON.parse(data); } catch { return; }
        // Generation may finish on the server before our targeted cancel arrives.
        if (event?.type === "error" && event.error?.code === "response_cancel_not_active" &&
            call.cancelRequests.delete(event.error.event_id)) return;
        if (event?.type === "error") { finish(call, "connection_failed"); return; }
        const micEnabled = tracks.some((track) => track.enabled && track.readyState !== "ended");
        call.events = receiveRealtimeEvent(call.events, event, micEnabled && !call.recovering);
        if (call.audio && call.audio.muted !== call.events.playbackMuted) call.audio.muted = call.events.playbackMuted;
        setEvents(call.events);
      };
      const offer = await peer.createOffer();
      if (!alive()) return;
      await peer.setLocalDescription(offer);
      if (!alive()) return;
      if (!offer.sdp) { finish(call, "connection_failed"); return; }
      const answer = await alcuinApi.startRealtimeVoice(threadId, offer.sdp, call.abort.signal);
      if (!alive()) return;
      await peer.setRemoteDescription({ type: "answer", sdp: answer.sdp });
      if (alive()) setSession({ startedAt, model: answer.model });
    } catch (cause) {
      const denied = cause instanceof Error && (cause.name === "NotAllowedError" || cause.name === "SecurityError");
      finish(call, denied ? "microphone_denied" : "connection_failed");
    }
  }, [audioRef, finish]);

  const interrupt = useCallback((): boolean => {
    const call = active.current;
    if (!call || call.channel?.readyState !== "open") return false;
    const result = interruptRealtimeEvents(call.events);
    if (!result.commands.length) return false;
    if (call.audio) call.audio.muted = true;
    call.events = result.state;
    setEvents(call.events);
    try {
      for (const command of result.commands) {
        const event_id = crypto.randomUUID();
        if (command.type === "response.cancel") call.cancelRequests.add(event_id);
        call.channel.send(JSON.stringify({ ...command, event_id }));
      }
      return true;
    } catch {
      finish(call, "connection_failed");
      return false;
    }
  }, [finish]);

  const toggleMute = useCallback(() => {
    const tracks = active.current?.mic?.getAudioTracks();
    if (!tracks?.length) return;
    const nextMuted = tracks.some((track) => track.enabled);
    tracks.forEach((track) => { track.enabled = !nextMuted; });
    setMuted(nextMuted);
  }, []);
  const canInterrupt = status === "connected" && Boolean(events.generating || events.playing);
  const userSpeaking = status === "connected" && !muted && events.speakingItem !== null;
  return { status, session, getMicrophoneStream, speechInterruptedReply: events.speechInterruptedReply, userSpeaking, canInterrupt, interrupt, activity: events.activity, transcript, completedTranscript, muted, error, start, end, toggleMute };
}
