export type TranscriptLine = {
  id: string;
  role: "user" | "assistant";
  text: string;
  tookOverReply?: true;
  status: "partial" | "completed" | "interrupted";
};

type Item = TranscriptLine & { response?: string };
export type RealtimeEvents = {
  items: Map<string, Item>;
  order: string[];
  seen: Set<string>;
  canceled: Set<string>;
  played: Set<string>;
  speakingItem: string | null;
  endedSpeech: Set<string>;
  generating: string | null;
  playing: string | null;
  playbackMuted: boolean;
  speechInterruptedReply: boolean;
  activity: "listening" | "speaking";
};
export function initialRealtimeEvents(): RealtimeEvents {
  return { items: new Map(), order: [], seen: new Set(), canceled: new Set(), played: new Set(), speakingItem: null, endedSpeech: new Set(), generating: null, playing: null, playbackMuted: false, speechInterruptedReply: false, activity: "listening" };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

export function visibleTranscript(state: RealtimeEvents): TranscriptLine[] {
  return state.order.flatMap((id) => {
    const item = state.items.get(id);
    if (!item?.text || item.status === "interrupted") return [];
    const buffered = item.role === "assistant" && (!item.response || !state.played.has(item.response));
    const line: TranscriptLine = { id, role: item.role, text: item.text, status: buffered ? "partial" : item.status };
    if (item.tookOverReply) line.tookOverReply = true;
    return [line];
  });
}

// Provider transcripts have no word-to-audio alignment. On hangup only keep replies
// whose output buffer drained; the live text may lead what was actually played.
export function finishRealtimeEvents(state: RealtimeEvents): RealtimeEvents {
  const items = new Map(state.items);
  for (const [id, item] of items) {
    if (item.status !== "completed" || (item.role === "assistant" && (!item.response || !state.played.has(item.response)))) {
      items.set(id, { ...item, text: "", status: "interrupted" });
    }
  }
  return { ...state, items, speakingItem: null, generating: null, playing: null, playbackMuted: false, activity: "listening" };
}

export function receiveRealtimeEvent(state: RealtimeEvents, payload: unknown, micEnabled = true): RealtimeEvents {
  const event = record(payload);
  if (typeof event.type !== "string") return state;
  const item = record(event.item);
  const response = record(event.response);
  const type = event.type;
  const assistant = type === "response.output_audio_transcript.delta" || type === "response.output_audio_transcript.done";
  const user = type === "conversation.item.input_audio_transcription.completed" || type === "conversation.item.input_audio_transcription.delta";
  const announced = type === "conversation.item.added" || type === "conversation.item.created" || type === "response.output_item.added";
  const responseEvent = type === "response.created" || type === "response.done";
  const bufferEvent = ["output_audio_buffer.started", "output_audio_buffer.stopped", "output_audio_buffer.cleared"].includes(type);
  const truncated = type === "conversation.item.truncated";
  const speechEvent = type === "input_audio_buffer.speech_started" || type === "input_audio_buffer.speech_stopped";
  if (!responseEvent && !bufferEvent && !truncated && !assistant && !user && !announced && !speechEvent) return state;
  if (typeof event.event_id === "string" && state.seen.has(event.event_id)) return state;
  const next = { ...state, seen: new Set(state.seen) };
  if (typeof event.event_id === "string") next.seen.add(event.event_id);
  if (truncated && typeof event.item_id === "string") {
    const id = event.item_id;
    const previous = next.items.get(id);
    next.items = new Map(next.items).set(id, { ...previous, id, role: "assistant", status: "interrupted", text: "" });
    return previous?.response ? cancelResponse(next, previous.response) : next;
  }
  const speechId = event.item_id;
  if (typeof speechId === "string" && (type === "input_audio_buffer.speech_stopped" || type === "conversation.item.input_audio_transcription.completed")) {
    next.endedSpeech = new Set(next.endedSpeech).add(speechId);
    if (next.speakingItem === speechId) next.speakingItem = null;
  }
  if (type === "input_audio_buffer.speech_stopped") return next;
  if (type === "input_audio_buffer.speech_started") {
    if (typeof speechId !== "string") {
      if (micEnabled && !next.generating && !next.playing) next.activity = "listening";
      return next;
    }
    if (next.endedSpeech.has(speechId) || next.speakingItem === speechId) return next;
    if (!micEnabled) {
      next.endedSpeech = new Set(next.endedSpeech).add(speechId);
      return next;
    }
    if (next.speakingItem) next.endedSpeech = new Set(next.endedSpeech).add(next.speakingItem);
    next.speakingItem = speechId;
    next.activity = "listening";
    // Server VAD handles cancellation and clearing. Silence local output now.
    if (next.generating || next.playing) {
      const utterance: Item = next.items.get(speechId) ?? { id: speechId, role: "user", status: "partial", text: "" };
      next.items = new Map(next.items).set(speechId, { ...utterance, tookOverReply: true });
      return { ...silenceActiveReply(next), speechInterruptedReply: true };
    }
    return next;
  }
  if (responseEvent || bufferEvent) {
    const id = responseEvent ? response.id : event.response_id;
    if (typeof id !== "string") {
      if (type === "output_audio_buffer.started" && !next.playing) next.activity = "speaking";
      return next;
    }
    if (next.canceled.has(id)) return next;
    // A clear or unsuccessful generation invalidates a conflicting drain event.
    if (type === "output_audio_buffer.cleared" || (type === "response.done" && response.status !== "completed")) {
      return cancelResponse(next, id);
    }
    if (next.played.has(id)) return next;
    if (type === "response.created") next.generating = id;
    if (type === "output_audio_buffer.started") {
      next.playing = id;
      next.playbackMuted = false;
      next.activity = "speaking";
    }
    if (type === "response.done") {
      if (next.generating === id) next.generating = null;
    }
    if (type === "output_audio_buffer.stopped") {
      // A drain cannot confirm audible playback while our local output is still muted.
      if (next.playbackMuted) return cancelResponse(next, id);
      next.played = new Set(next.played).add(id);
      if (next.generating === id) next.generating = null;
      if (next.playing === id || !next.playing) {
        next.playing = null;
        next.activity = "listening";
      }
    }
    return next;
  }
  const id = announced ? item.id : event.item_id;
  if (typeof id !== "string") return state;
  const role = announced ? item.role : assistant ? "assistant" : "user";
  if ((role !== "assistant" && role !== "user") || (announced && item.type !== "message")) return state;
  const current = state.items.get(id);
  const responseId = typeof event.response_id === "string" ? event.response_id : current?.response;
  let line: Item = { id, role, text: "", status: "partial", ...current, response: responseId };
  if (line.status === "interrupted" || (responseId && next.canceled.has(responseId))) return next;
  if (!announced) {
    if (type.endsWith(".delta")) {
      if (line.status !== "partial" || typeof event.delta !== "string") return state;
      line = { ...line, text: line.text + event.delta };
    } else {
      if (typeof event.transcript !== "string") return state;
      line = { ...line, text: event.transcript, status: "completed" };
    }
  }
  next.items = new Map(next.items).set(id, line);
  next.order = [...next.order];
  // A previous item may be announced before its transcription or message arrives.
  if (announced && (typeof event.previous_item_id === "string" || event.previous_item_id === null)) {
    next.order = next.order.filter((key) => key !== id);
    const previous = event.previous_item_id;
    if (typeof previous === "string" && !next.order.includes(previous)) next.order.push(previous);
    next.order.splice(previous === null ? 0 : next.order.indexOf(previous) + 1, 0, id);
  } else if (!next.order.includes(id)) {
    next.order.push(id);
  }
  return next;
}

function cancelResponse(state: RealtimeEvents, id: string): RealtimeEvents {
  const playing = state.playing === id ? null : state.playing;
  const items = new Map(state.items);
  for (const [key, line] of items) {
    if (line.response === id) items.set(key, { ...line, text: "", status: "interrupted" });
  }
  return {
    ...state, items, canceled: new Set(state.canceled).add(id),
    generating: state.generating === id ? null : state.generating,
    playing, activity: playing ? state.activity : "listening",
  };
}

function silenceActiveReply(state: RealtimeEvents): RealtimeEvents {
  let next = state;
  if (state.generating) next = cancelResponse(next, state.generating);
  if (state.playing && state.playing !== state.generating) next = cancelResponse(next, state.playing);
  return { ...next, playbackMuted: true };
}

export function interruptRealtimeEvents(state: RealtimeEvents) {
  const commands: { type: "response.cancel" | "output_audio_buffer.clear"; response_id?: string }[] = [];
  if (!state.playing && !state.generating) return { state, commands };
  if (state.generating) commands.push({ type: "response.cancel", response_id: state.generating });
  commands.push({ type: "output_audio_buffer.clear" });
  return { state: silenceActiveReply(state), commands };
}
