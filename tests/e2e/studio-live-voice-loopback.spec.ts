import { expect, test } from "@playwright/test";

type Loopback = {
  client?: RTCPeerConnection; server?: RTCPeerConnection; mic?: MediaStreamTrack;
  remoteAudio?: MediaStreamTrack; channel?: RTCDataChannel; audio?: AudioContext;
  received: string[];
  micRequests: number; answer: (offer: string) => Promise<string>;
};
declare global { interface Window { studioLoopback: Loopback } }

test("Studio live voice exchanges native WebRTC audio and transcript events with a local peer", async ({ page, request }, info) => {
  test.setTimeout(60_000);
  const zh = info.project.name === "mobile";
  const created = await request.post("http://localhost:8100/v1/threads", {
    headers: { "X-Alcuin-Workspace": "ws_demo" }, data: { agent_id: "agt_operations", title: "Loopback voice", context: {} },
  });
  expect(created.status()).toBe(201);
  const threadId = (await created.json()).id;

  // The synthetic microphone bypasses Chromium’s permission flow. Grant the
  // test origin permission so native ICE can use routable local candidates.
  await page.context().grantPermissions(["microphone"], { origin: "http://localhost:3100" });
  await page.addInitScript((zh) => {
    localStorage.setItem("alcuin-locale", zh ? "zh" : "en");
    const NativePeer = window.RTCPeerConnection;
    const fixture: Loopback = {
      received: [],
      micRequests: 0,
      async answer(offer) {
        const server = fixture.server = new NativePeer({ iceServers: [] });
        // Chromium only reports decoded inbound audio energy when a sink
        // consumes the track. Play the synthetic microphone at the other end.
        const receiverAudio = document.createElement("audio");
        document.body.appendChild(receiverAudio);
        server.ontrack = ({ streams }) => {
          receiverAudio.srcObject = streams[0];
          void receiverAudio.play();
        };
        await server.setRemoteDescription({ type: "offer", sdp: offer });
        const stream = tone(440);
        fixture.remoteAudio = stream.getAudioTracks()[0];
        server.addTrack(fixture.remoteAudio, stream);
        server.ondatachannel = ({ channel }) => {
          fixture.channel = channel;
          channel.onmessage = ({ data }) => fixture.received.push(JSON.parse(data).type);
          channel.onclose = () => {
            server.close();
            receiverAudio.pause();
            receiverAudio.srcObject = null;
            receiverAudio.remove();
            fixture.remoteAudio?.stop();
            void fixture.audio?.close();
          };
        };
        // Include the local answerer's candidates in the single SDP response,
        // just as the application's non-trickle signaling endpoint requires.
        await server.setLocalDescription(await server.createAnswer());
        if (server.iceGatheringState !== "complete") {
          await new Promise<void>((resolve) => {
            const gathered = () => {
              if (server.iceGatheringState !== "complete") return;
              server.removeEventListener("icegatheringstatechange", gathered);
              resolve();
            };
            server.addEventListener("icegatheringstatechange", gathered);
          });
        }
        return server.localDescription!.sdp;
      },
    };
    window.studioLoopback = fixture;
    // Observe the client's native connection without replacing its transport.
    window.RTCPeerConnection = class extends NativePeer {
      constructor(config?: RTCConfiguration) { super(config); fixture.client = this; }
    };
    function tone(frequency: number) {
      const context = fixture.audio ??= new AudioContext();
      const destination = context.createMediaStreamDestination();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      gain.gain.value = 0.02;
      oscillator.frequency.value = frequency;
      oscillator.connect(gain).connect(destination);
      oscillator.start();
      return destination.stream;
    }
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      fixture.micRequests++;
      const stream = tone(220);
      await fixture.audio!.resume();
      fixture.mic = stream.getAudioTracks()[0];
      return stream;
    } });
  }, zh);

  const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST, GET, OPTIONS" };
  await page.route("**/v1/providers", (route) => route.fulfill({ headers, json: [{
    id: "openai-compatible", configured: true, realtime_voice: true, base_url: "https://api.openai.com/v1", default_model: "fixture",
    protocol: "chat_completions", models: [], input_modalities: ["text"],
  }] }));
  let exchanges = 0;
  await page.route("**/v1/media/realtime/sessions", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ headers, status: 204 });
    const offer = route.request().postDataJSON();
    expect(offer.thread_id).toBe(threadId);
    expect(offer.sdp).toContain("m=audio");
    expect(offer.sdp).toContain("m=application");
    const answer = await page.evaluate((sdp: string) => window.studioLoopback.answer(sdp), offer.sdp);
    exchanges++;
    return route.fulfill({ status: 201, headers, json: { sdp: answer, model: "local-loopback" } });
  });
  await page.goto(`/studio?thread=${threadId}`);
  await page.getByRole("button", { name: zh ? "实时语音对话" : "Live voice", exact: true }).click();
  const dialog = page.getByRole("dialog");
  expect(await page.evaluate(() => window.studioLoopback.micRequests)).toBe(0);
  await dialog.getByRole("button", { name: zh ? "开始通话" : "Start call" }).click();
  await expect(dialog.getByRole("button", { name: zh ? "麦克风静音" : "Mute microphone", exact: true })).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => page.evaluate(() => window.studioLoopback.channel?.readyState)).toBe("open");
  expect(exchanges).toBe(1);
  await page.evaluate(() => window.studioLoopback.channel!.send(JSON.stringify({
    type: "response.output_audio_transcript.done", response_id: "native-response", item_id: "native-audio-turn", transcript: "Received from the local peer.",
  })));
  await expect(dialog.getByRole("listitem")).toContainText("Received from the local peer.");
  await expect.poll(() => dialog.locator("audio").evaluate((audio: HTMLAudioElement) =>
    audio.srcObject instanceof MediaStream && audio.srcObject.getAudioTracks()[0]?.readyState === "live" &&
    !audio.paused && audio.currentTime > 0.1)).toBe(true);
  // Test both media directions independently of the transcript channel.
  await expect.poll(() => page.evaluate(async () => {
    const { client, server } = window.studioLoopback;
    return Promise.all([client!, server!].map(async (peer) => {
      const stats = await peer.getStats();
      return [...stats.values()].some((entry) => entry.type === "inbound-rtp" && entry.kind === "audio" && entry.totalAudioEnergy > 0);
    }));
  })).toEqual([true, true]);

  const emit = (event: Record<string, unknown>) => page.evaluate((payload) =>
    window.studioLoopback.channel!.send(JSON.stringify(payload)), event);
  await emit({ type: "output_audio_buffer.stopped", response_id: "native-response" });
  await emit({ type: "response.created", response: { id: "interrupted-response", status: "in_progress" } });
  await emit({ type: "output_audio_buffer.started", response_id: "interrupted-response" });
  const cutText = "Partial reply before interruption.";
  await emit({ type: "response.output_audio_transcript.delta", response_id: "interrupted-response", item_id: "cut-answer", delta: cutText });
  await expect(dialog.getByRole("listitem").filter({ hasText: cutText })).toBeVisible();
  const playback = dialog.locator("audio");
  const checkMic = async () => expect(await page.evaluate(() => {
    const { mic, micRequests } = window.studioLoopback;
    return [mic?.enabled, mic?.readyState, micRequests];
  })).toEqual([true, "live", 1]);
  await checkMic();
  await dialog.getByRole("button", { name: zh ? "打断回复" : "Interrupt reply", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.studioLoopback.received.filter((type) =>
    type === "response.cancel" || type === "output_audio_buffer.clear"))).toEqual(["response.cancel", "output_audio_buffer.clear"]);
  await expect(playback).toHaveJSProperty("muted", true);
  await checkMic();
  await emit({ type: "output_audio_buffer.started", response_id: "interrupted-response" });
  // The ordered channel delivers the following transcript after the late start.
  await emit({ type: "conversation.item.input_audio_transcription.delta", item_id: "next-question", delta: "Continue" });
  await expect(dialog.getByRole("listitem").filter({ hasText: "Continue" })).toBeVisible();
  await expect(playback).toHaveJSProperty("muted", true);
  await emit({ type: "output_audio_buffer.cleared", response_id: "interrupted-response" });
  await emit({ type: "response.done", response: { id: "interrupted-response", status: "cancelled" } });
  await checkMic();
  await emit({ type: "input_audio_buffer.speech_started", item_id: "next-question" });
  await emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "next-question", transcript: "Continue after interruption." });
  await emit({ type: "response.created", response: { id: "next-reply", status: "in_progress" } });
  await emit({ type: "output_audio_buffer.started", response_id: "next-reply" });
  await expect(playback).toHaveJSProperty("muted", false);
  const resumedAt = await playback.evaluate((audio: HTMLAudioElement) => audio.currentTime);
  await expect.poll(() => playback.evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeGreaterThan(resumedAt);
  await checkMic();
  await emit({ type: "response.output_audio_transcript.done", response_id: "next-reply", item_id: "next-answer", transcript: "I heard your next question." });
  await emit({ type: "output_audio_buffer.stopped", response_id: "next-reply" });
  await expect(dialog.getByRole("listitem").filter({ hasText: "I heard your next question." })).toBeVisible();
  await dialog.getByRole("button", { name: zh ? "结束通话" : "End call" }).click();
  await expect.poll(() => page.evaluate(() => {
    const { client, server, channel, remoteAudio, mic } = window.studioLoopback;
    return [client?.connectionState, server?.connectionState, channel?.readyState, remoteAudio?.readyState, mic?.readyState];
  })).toEqual(["closed", "closed", "closed", "ended", "ended"]);
  expect(await dialog.locator("audio").evaluate((audio: HTMLAudioElement) => audio.srcObject)).toBeNull();
  const uploading = page.waitForResponse((response) => response.url().endsWith("/v1/attachments") && response.request().method() === "POST");
  await dialog.getByRole("button", { name: zh ? "作为来源附件" : "Attach as a source" }).click();
  const uploaded = await uploading;
  expect(uploaded.status()).toBe(201);
  const attachment = await uploaded.json();
  const content = await request.get(`http://localhost:8100/v1/attachments/${attachment.id}/content`, {
    headers: { "X-Alcuin-Workspace": "ws_demo" },
  });
  expect(content.status()).toBe(200);
  const excerpt = await content.text();
  expect(excerpt).not.toContain(cutText);
  for (const line of ["Received from the local peer.", "Continue after interruption.", "I heard your next question."]) {
    expect(excerpt).toContain(line);
  }
});
