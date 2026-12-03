import assert from "node:assert/strict";
import test from "node:test";
import { finishRealtimeEvents, initialRealtimeEvents, interruptRealtimeEvents, receiveRealtimeEvent, visibleTranscript } from "./realtime-events.ts";

test("late user transcription appears before its assistant turn and retransmitted deltas are idempotent", () => {
  const delta = { type: "response.output_audio_transcript.delta", event_id: "d1", response_id: "r1", item_id: "a1", delta: "he" };
  const events = [
    { type: "conversation.item.added", previous_item_id: "u1", item: { id: "a1", type: "message", role: "assistant" } },
    delta, delta,
    { ...delta, event_id: "d2", delta: "llo" },
    { type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: "Hi" },
    { type: "response.output_audio_transcript.done", response_id: "r1", item_id: "a1", transcript: "Hello!" },
    { ...delta, event_id: "late", delta: " ignored" },
    { type: "conversation.item.input_audio_transcription.completed", item_id: "u2", transcript: "Again" },
    { type: "response.output_audio_transcript.done", response_id: "r2", item_id: "a2", transcript: "Okay" },
  ];
  const partial = events.slice(0, 4).reduce((state, event) => receiveRealtimeEvent(state, event), initialRealtimeEvents());
  assert.deepEqual(visibleTranscript(partial), [{ id: "a1", role: "assistant", status: "partial", text: "hello" }]);
  assert.deepEqual(visibleTranscript(events.reduce((state, event) => receiveRealtimeEvent(state, event), initialRealtimeEvents())).map((line) => line.text),
    ["Hi", "Hello!", "Again", "Okay"]);
});

test("server barge-in and cancellation target the affected response without rendering internal events", () => {
  let state = initialRealtimeEvents();
  const send = (event: unknown) => { state = receiveRealtimeEvent(state, event); };
  send({ type: "output_audio_buffer.started" });
  assert.equal(state.activity, "speaking");
  send({ type: "response.reasoning_text.delta", item_id: "secret", delta: "private" });
  send({ type: "conversation.item.added", item: { id: "secret", type: "reasoning", role: "assistant", text: "private" } });
  send({ type: "response.output_audio_transcript.delta", response_id: "r1", item_id: "a1", delta: "first" });
  send({ type: "input_audio_buffer.speech_started" });
  assert.equal(state.activity, "listening");
  send({ type: "response.done", response: { id: "r1", status: "cancelled" } });
  send({ type: "response.output_audio_transcript.delta", response_id: "r1", item_id: "a1", delta: "late" });
  send({ type: "response.output_audio_transcript.done", response_id: "r2", item_id: "a2", transcript: "second" });
  assert.deepEqual(visibleTranscript(state), [
    { id: "a2", role: "assistant", text: "second", status: "partial" },
  ]);
});

test("barge-in during buffered playback marks an already generated turn as interrupted", () => {
  const events = [
    { type: "response.output_audio_transcript.done", response_id: "r", item_id: "a", transcript: "Generated reply" },
    { type: "output_audio_buffer.started", response_id: "r" },
    { type: "output_audio_buffer.cleared", response_id: "r" },
  ];
  const state = events.reduce((state, event) => receiveRealtimeEvent(state, event), initialRealtimeEvents());
  assert.equal(state.activity, "listening");
  assert.deepEqual(visibleTranscript(state), []);
});

test("hangup retains user speech and drained audio only, including when playback finished before transcription", () => {
  const done = (response_id: string) => ({ type: "response.output_audio_transcript.done", response_id, item_id: response_id, transcript: response_id });
  const state = [
    { type: "conversation.item.input_audio_transcription.completed", item_id: "u", transcript: "Question" },
    { type: "output_audio_buffer.stopped", response_id: "heard" },
    done("heard"), done("buffered"),
    { type: "conversation.item.truncated", item_id: "cut", audio_end_ms: 750 },
    done("cut"),
  ].reduce((state, event) => receiveRealtimeEvent(state, event), initialRealtimeEvents());
  assert.deepEqual(visibleTranscript(finishRealtimeEvents(state)).map((line) => [line.text, line.status]), [
    ["Question", "completed"], ["heard", "completed"],
  ]);
});

test("partial user captions settle on the provider correction and never enter a draft unfinished", () => {
  const part = { type: "conversation.item.input_audio_transcription.delta", item_id: "u", event_id: "e1", delta: "下周六" };
  let state = receiveRealtimeEvent(initialRealtimeEvents(), part);
  state = receiveRealtimeEvent(state, part);
  assert.deepEqual(visibleTranscript(state), [{ id: "u", role: "user", text: "下周六", status: "partial" }]);
  assert.deepEqual(visibleTranscript(finishRealtimeEvents(state)), []);
  state = receiveRealtimeEvent(state, { type: "conversation.item.input_audio_transcription.completed", item_id: "u", transcript: "下周日" });
  assert.equal(visibleTranscript(finishRealtimeEvents(state))[0].text, "下周日");
});

test("manual interrupt cancels generation once, rejects late playback and leaves the next turn active", () => {
  let state = initialRealtimeEvents();
  const send = (event: unknown) => { state = receiveRealtimeEvent(state, event); };
  send({ type: "response.created", response: { id: "a" } });
  const interrupted = interruptRealtimeEvents(state);
  assert.deepEqual(interrupted.commands, [
    { type: "response.cancel", response_id: "a" }, { type: "output_audio_buffer.clear" },
  ]);
  state = interrupted.state;
  assert.deepEqual(interruptRealtimeEvents(state).commands, []);
  send({ type: "response.created", response: { id: "b" } });
  send({ type: "output_audio_buffer.started", response_id: "b" });
  for (const type of ["started", "cleared", "stopped"]) send({ type: "output_audio_buffer." + type, response_id: "a" });
  send({ type: "response.done", response: { id: "a", status: "cancelled" } });
  send({ type: "response.output_audio_transcript.done", response_id: "a", item_id: "old", transcript: "Late" });
  assert.deepEqual([state.activity, state.generating, state.playing], ["speaking", "b", "b"]);
  assert.equal(state.played.has("a"), false);
  assert.deepEqual(visibleTranscript(state), []);
});

test("interrupt after generation clears only playback and retains previously drained turns", () => {
  const events = [
    { type: "response.output_audio_transcript.done", response_id: "first", item_id: "one", transcript: "Heard" },
    { type: "output_audio_buffer.stopped", response_id: "first" },
    { type: "response.created", response: { id: "second" } },
    { type: "output_audio_buffer.started", response_id: "second" },
    { type: "response.output_audio_transcript.done", response_id: "second", item_id: "two", transcript: "Buffered" },
    { type: "response.done", response: { id: "second", status: "completed" } },
  ];
  const state = events.reduce((state, event) => receiveRealtimeEvent(state, event), initialRealtimeEvents());
  const interrupted = interruptRealtimeEvents(state);
  assert.deepEqual(interrupted.commands, [{ type: "output_audio_buffer.clear" }]);
  const stopped = receiveRealtimeEvent(interrupted.state, { type: "output_audio_buffer.stopped", response_id: "second" });
  assert.deepEqual(visibleTranscript(finishRealtimeEvents(stopped)), [
    { id: "one", role: "assistant", text: "Heard", status: "completed" },
  ]);
});

test("a conflicting late clear excludes the affected reply even after a drain event", () => {
  const state = [
    { type: "response.output_audio_transcript.done", response_id: "cut", item_id: "one", transcript: "Partial audio" },
    { type: "output_audio_buffer.stopped", response_id: "cut" },
    { type: "response.created", response: { id: "current" } },
    { type: "output_audio_buffer.started", response_id: "current" },
    { type: "output_audio_buffer.cleared", response_id: "cut" },
  ].reduce((state, event) => receiveRealtimeEvent(state, event), initialRealtimeEvents());
  assert.equal(state.playing, "current");
  assert.deepEqual(visibleTranscript(finishRealtimeEvents(state)), []);
});

test("remote playback stays muted until an accepted next response begins streaming", () => {
  const started = { type: "output_audio_buffer.started", response_id: "old" };
  let state = receiveRealtimeEvent(initialRealtimeEvents(), started);
  state = interruptRealtimeEvents(state).state;
  assert.equal(state.playbackMuted, true);
  for (const event of [
    started,
    { type: "response.done", response: { id: "old", status: "completed" } },
    { type: "response.created", response: { id: "new" } },
  ]) {
    state = receiveRealtimeEvent(state, event);
    assert.equal(state.playbackMuted, true);
  }
  state = receiveRealtimeEvent(state, { ...started, response_id: "new" });
  assert.equal(state.playbackMuted, false);
});

test("a drain without a new playback start keeps locally silenced text out of the source", () => {
  const playing = receiveRealtimeEvent(initialRealtimeEvents(), { type: "output_audio_buffer.started", response_id: "first" });
  const silenced = interruptRealtimeEvents(playing).state;
  const state = [
    { type: "response.output_audio_transcript.done", response_id: "second", item_id: "item2", transcript: "Unheard reply" },
    { type: "output_audio_buffer.stopped", response_id: "second" },
    { type: "output_audio_buffer.started", response_id: "second" },
  ].reduce((state, event) => receiveRealtimeEvent(state, event), silenced);
  assert.equal(state.playbackMuted, true);
  assert.deepEqual(visibleTranscript(finishRealtimeEvents(state)), []);
});

test("user speech tracks the current utterance across late stop, completion and repeated start events", () => {
  let state = initialRealtimeEvents();
  const speech = (phase: string, item_id: string) => {
    state = receiveRealtimeEvent(state, { type: "input_audio_buffer.speech_" + phase, item_id });
  };
  const complete = (item_id: string) => {
    state = receiveRealtimeEvent(state, { type: "conversation.item.input_audio_transcription.completed", item_id, transcript: "Hello" });
  };
  speech("started", "first");
  speech("started", "second");
  speech("started", "first");
  speech("stopped", "first");
  complete("first");
  assert.equal(state.speakingItem, "second");
  assert.equal(finishRealtimeEvents(state).speakingItem, null);
  complete("second");
  speech("started", "second");
  assert.equal(state.speakingItem, null);
  speech("started", "third");
  assert.equal(state.speakingItem, "third");
  speech("stopped", "third");
  assert.equal(state.speakingItem, null);
});

test("new speech silences generation and playback immediately, including consecutive interruptions", () => {
  let state = initialRealtimeEvents();
  const send = (event: unknown) => { state = receiveRealtimeEvent(state, event); };
  for (const turn of ["one", "two"]) {
    const response = { id: turn };
    send({ type: "response.created", response });
    assert.equal(state.playbackMuted, turn === "two");
    send({ type: "output_audio_buffer.started", response_id: turn });
    assert.equal(state.playbackMuted, false);
    send({ type: "response.output_audio_transcript.done", response_id: turn, item_id: turn, transcript: "Buffered" });
    send({ type: "input_audio_buffer.speech_started", item_id: "speech-" + turn });
    assert.deepEqual([state.speechInterruptedReply, state.playbackMuted, state.playing, state.generating], [true, true, null, null]);
    assert.deepEqual(interruptRealtimeEvents(state).commands, []);
    for (const suffix of ["started", "stopped", "cleared"]) send({ type: "output_audio_buffer." + suffix, response_id: turn });
    send({ type: "response.done", response: { ...response, status: "completed" } });
    send({ type: "response.output_audio_transcript.done", response_id: turn, item_id: turn, transcript: "Late" });
    assert.deepEqual(visibleTranscript(state), []);
    assert.equal(state.playbackMuted, true);
  }
  assert.equal(finishRealtimeEvents(state).speechInterruptedReply, true);
  assert.equal(initialRealtimeEvents().speechInterruptedReply, false);
});

test("muted, duplicate, stale and anonymous starts cannot interrupt a later reply", () => {
  let state = initialRealtimeEvents();
  const speak = (item_id?: string, enabled = true) => {
    state = receiveRealtimeEvent(state, { type: "input_audio_buffer.speech_started", item_id }, enabled);
  };
  speak("stale");
  speak("current");
  state = receiveRealtimeEvent(state, { type: "response.created", response: { id: "reply" } });
  speak("muted", false);
  speak("muted");
  speak("current");
  speak("stale");
  speak();
  assert.equal(state.generating, "reply");
  assert.equal(state.speechInterruptedReply, false);
  speak("fresh");
  assert.equal(state.playbackMuted, true);
  assert.equal(state.speechInterruptedReply, true);
});

test("provider termination, manual interruption and hangup do not imply natural interruption", () => {
  const state = [
    { type: "response.created", response: { id: "r" } },
    { type: "response.output_audio_transcript.delta", response_id: "r", item_id: "a", delta: "Partial" },
  ].reduce((state, event) => receiveRealtimeEvent(state, event), initialRealtimeEvents());
  const speech = { type: "input_audio_buffer.speech_started", item_id: "u" };
  for (const terminal of [
    { type: "conversation.item.truncated", item_id: "a" },
    { type: "response.done", response: { id: "r", status: "cancelled" } },
    { type: "response.done", response: { id: "r", status: "failed" } },
    { type: "output_audio_buffer.stopped", response_id: "r" },
  ]) {
    const ended = receiveRealtimeEvent(state, terminal);
    assert.equal(receiveRealtimeEvent(ended, speech).speechInterruptedReply, false);
  }
  assert.equal(interruptRealtimeEvents(state).state.speechInterruptedReply, false);
  assert.equal(finishRealtimeEvents(state).speechInterruptedReply, false);
});

test("late speech transcripts carry the takeover marker on their own item through review", () => {
  let state = initialRealtimeEvents();
  const send = (event: unknown) => { state = receiveRealtimeEvent(state, event); };
  const speak = (item_id: string) => send({ type: "input_audio_buffer.speech_started", item_id });
  const create = (id: string) => send({ type: "response.created", response: { id } });
  const complete = (item_id: string) => send({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript: item_id });

  create("first-reply");
  speak("takeover");
  create("second-reply");
  state = interruptRealtimeEvents(state).state;
  speak("ordinary");
  complete("ordinary");
  send({ type: "conversation.item.added", previous_item_id: null,
    item: { id: "takeover", role: "user", type: "message" } });
  send({ type: "conversation.item.input_audio_transcription.delta", item_id: "takeover", delta: "partial" });
  assert.equal(visibleTranscript(state)[0].tookOverReply, true);
  complete("takeover");
  create("third-reply");
  speak("unfinished");
  send({ type: "conversation.item.input_audio_transcription.delta", item_id: "unfinished", delta: "partial" });
  const finished = finishRealtimeEvents(state);
  assert.equal(finished.speechInterruptedReply, true);
  assert.deepEqual(visibleTranscript(finished), [
    { id: "takeover", role: "user", text: "takeover", status: "completed", tookOverReply: true },
    { id: "ordinary", role: "user", text: "ordinary", status: "completed" },
  ]);
});
