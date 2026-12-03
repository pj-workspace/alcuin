import { expect, test } from "@playwright/test";

type Loopback = {
  client?: RTCPeerConnection; server?: RTCPeerConnection; mic?: MediaStreamTrack;
  micGain?: GainNode; remoteAudio?: MediaStreamTrack; channel?: RTCDataChannel; audio?: AudioContext;
  received: string[];
  micRequests: number; answer: (offer: string) => Promise<string>;
};
declare global { interface Window { studioLoopback: Loopback } }

(["manual", "speech"] as const).forEach(interruption => test(`Studio live voice exchanges native WebRTC audio and transcript events with a local peer (${interruption})`, async ({ page, request }, info) => {
  test.setTimeout(60_000);
  const zh = info.project.name === "mobile";
  if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  const capture = async (name: string) => {
    const path = info.outputPath(name + ".png");
    await page.screenshot({ path, scale: "css", animations: "disabled" });
    await info.attach(name, { path, contentType: "image/png" });
  };
  const greeting = zh ? "现在可以开始了吗？" : "Are we ready to begin?";
  const firstReply = zh ? "本地通话已接通。" : "Received from the local peer.";
  const userDelta = zh ? "等一下" : "Continue";
  const nextQuestion = zh ? "等一下，请先回答我的下一个问题。" : "Continue after interruption.";
  const nextAnswer = zh ? "我听到了你的新问题。" : "I heard your next question.";
  const marker = zh ? "接话" : "Interrupted a reply";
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
    function tone(frequency: number, microphone = false) {
      const context = fixture.audio ??= new AudioContext();
      const destination = context.createMediaStreamDestination();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      gain.gain.value = microphone ? 0.3 : 0.02;
      if (microphone) fixture.micGain = gain;
      oscillator.frequency.value = frequency;
      oscillator.connect(gain).connect(destination);
      oscillator.start();
      return destination.stream;
    }
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      fixture.micRequests++;
      const stream = tone(220, true);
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
  const meter = dialog.locator("[data-microphone-level]");
  const level = () => meter.evaluate((element: HTMLElement) => element.style.getPropertyValue("--mic-level"));
  const setMicAmplitude = (amplitude: number) => page.evaluate(value => {
    window.studioLoopback.micGain!.gain.value = value;
  }, amplitude);
  if (interruption === "speech") {
    await expect(meter).toHaveAttribute("aria-hidden", "true");
    if (zh) {
      await expect(meter).toBeHidden();
      expect(await level()).toBe("");
      await page.emulateMedia({ reducedMotion: "no-preference" });
    }
    await expect.poll(async () => Number(await level())).toBeGreaterThan(0.3);
    await capture("microphone-input");
    await setMicAmplitude(0);
    await expect.poll(async () => parseFloat(await level())).toBeLessThan(0.02);
    await setMicAmplitude(0.3);
    await expect.poll(async () => Number(await level())).toBeGreaterThan(0.3);
    const mute = dialog.getByRole("button", { name: zh ? "麦克风静音" : "Mute microphone", exact: true });
    await mute.press("Enter");
    await expect.poll(level).toBe("");
    await dialog.getByRole("button", { name: zh ? "取消麦克风静音" : "Unmute microphone", exact: true }).press("Enter");
    await expect.poll(async () => Number(await level())).toBeGreaterThan(0.3);
    if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  }
  const emit = (event: Record<string, unknown>) => page.evaluate((payload) =>
    window.studioLoopback.channel!.send(JSON.stringify(payload)), event);
  await emit({ type: "input_audio_buffer.speech_started", item_id: "greeting" });
  await emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "greeting", transcript: greeting });
  const greetingRow = dialog.getByRole("listitem").filter({ hasText: greeting });
  await expect(greetingRow).toBeVisible();
  await expect(greetingRow.locator("[data-took-over-reply]")).toHaveCount(0);
  await emit({ type: "response.output_audio_transcript.done", response_id: "native-response", item_id: "native-audio-turn", transcript: firstReply });
  await expect(dialog.getByRole("listitem").filter({ hasText: firstReply })).toBeVisible();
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

  await emit({ type: "output_audio_buffer.stopped", response_id: "native-response" });
  await emit({ type: "response.created", response: { id: "interrupted-response", status: "in_progress" } });
  await emit({ type: "output_audio_buffer.started", response_id: "interrupted-response" });
  const cutText = zh ? "我想先说明一下……" : "Partial reply before interruption.";
  await emit({ type: "response.output_audio_transcript.delta", response_id: "interrupted-response", item_id: "cut-answer", delta: cutText });
  await expect(dialog.getByRole("listitem").filter({ hasText: cutText })).toBeVisible();
  const playback = dialog.locator("audio");
  await expect.poll(level).toBe("");
  const checkMic = async () => expect(await page.evaluate(() => {
    const { mic, micRequests } = window.studioLoopback;
    return [mic?.enabled, mic?.readyState, micRequests];
  })).toEqual([true, "live", 1]);
  await checkMic();
  if (interruption === "speech") {
    await emit({ type: "input_audio_buffer.speech_started", item_id: "next-question" });
    await emit({ type: "input_audio_buffer.speech_started", item_id: "next-question" });
  } else {
    await dialog.getByRole("button", { name: zh ? "打断回复" : "Interrupt reply", exact: true }).press("Enter");
  }
  await expect.poll(() => page.evaluate(() => window.studioLoopback.received.filter((type) =>
    type === "response.cancel" || type === "output_audio_buffer.clear"))).toEqual(interruption === "manual" ? ["response.cancel", "output_audio_buffer.clear"] : []);
  await expect(playback).toHaveJSProperty("muted", true);
  await checkMic();
  const unheard = zh ? "这句结尾并未播放。" : "An unheard ending from the provider.";
  await emit({ type: "response.output_audio_transcript.done", response_id: "interrupted-response", item_id: "cut-answer", transcript: cutText + " " + unheard });
  await emit({ type: "output_audio_buffer.started", response_id: "interrupted-response" });
  // The ordered channel delivers the following transcript after the late start.
  await emit({ type: "conversation.item.input_audio_transcription.delta", item_id: "next-question", delta: userDelta });
  await expect(dialog.getByRole("listitem").filter({ hasText: userDelta })).toBeVisible();
  const checkTurnMarker = async (utterance: string) => {
    const row = dialog.getByRole("listitem").filter({ hasText: utterance });
    await expect(row).toBeVisible();
    await expect(dialog.locator("[data-took-over-reply]")).toHaveCount(interruption === "speech" ? 1 : 0);
    if (interruption === "speech") await expect(row.locator("[data-took-over-reply]")).toHaveText(marker);
  };
  await checkTurnMarker(userDelta);
  await expect(playback).toHaveJSProperty("muted", true);
  if (interruption === "speech") {
    await expect(dialog.getByRole("status").filter({ hasText: zh ? "你正在说话" : "You’re speaking" })).toBeVisible();
    if (!zh) await expect.poll(async () => Number(await level())).toBeGreaterThan(0.3);
    await capture("speech-interrupted-reply");
  }
  await emit({ type: "output_audio_buffer.cleared", response_id: "interrupted-response" });
  await emit({ type: "response.done", response: { id: "interrupted-response", status: "cancelled" } });
  await checkMic();
  await emit({ type: "input_audio_buffer.speech_started", item_id: "next-question" });
  await emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "next-question", transcript: nextQuestion });
  await emit({ type: "response.created", response: { id: "next-reply", status: "in_progress" } });
  await emit({ type: "output_audio_buffer.started", response_id: "next-reply" });
  await expect(playback).toHaveJSProperty("muted", false);
  const resumedAt = await playback.evaluate((audio: HTMLAudioElement) => audio.currentTime);
  await expect.poll(() => playback.evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeGreaterThan(resumedAt);
  await checkMic();
  await emit({ type: "response.output_audio_transcript.done", response_id: "next-reply", item_id: "next-answer", transcript: nextAnswer });
  await emit({ type: "output_audio_buffer.stopped", response_id: "next-reply" });
  await expect(dialog.getByRole("listitem").filter({ hasText: nextAnswer })).toBeVisible();
  expect(await page.evaluate(() => window.studioLoopback.received.filter(type =>
    type === "response.cancel" || type === "output_audio_buffer.clear"))).toEqual(
    interruption === "manual" ? ["response.cancel", "output_audio_buffer.clear"] : [],
  );
  if (interruption === "manual") {
    await dialog.getByRole("listitem").filter({ hasText: nextAnswer })
      .getByRole("button", { name: zh ? "标记重点" : "Highlight turn" }).click();
  }
  await dialog.getByRole("button", { name: zh ? "结束通话" : "End call" }).click();
  await expect.poll(() => page.evaluate(() => {
    const { client, server, channel, remoteAudio, mic } = window.studioLoopback;
    return [client?.connectionState, server?.connectionState, channel?.readyState, remoteAudio?.readyState, mic?.readyState];
  })).toEqual(["closed", "closed", "closed", "ended", "ended"]);
  expect(await dialog.locator("audio").evaluate((audio: HTMLAudioElement) => audio.srcObject)).toBeNull();
  await expect(dialog.getByRole("heading", { name: zh ? "选择要保留的发言" : "Choose what to keep" })).toBeFocused();
  if (interruption === "manual") {
    const highlight = dialog.getByRole("listitem").filter({ hasText: nextAnswer });
    await expect(highlight.getByRole("checkbox")).toBeChecked();
    await expect(highlight.getByRole("checkbox")).toBeInViewport();
    await dialog.getByRole("button", { name: zh ? "全选" : "Select all", exact: true }).click();
  } else {
    expect(await dialog.getByRole("list").evaluate(element => element.scrollTop)).toBe(0);
  }

  await checkTurnMarker(nextQuestion);
  if (interruption === "speech") {
    await expect(dialog.getByText(zh ? "你打断的回复已从转写中略去。" : "Replies you interrupted are omitted from this transcript.", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("listitem").filter({ hasText: unheard })).toHaveCount(0);
    await capture("completed-turns-review");
    if (zh) {
      await dialog.getByRole("button", { name: "关闭语音通话" }).click();
      await page.getByRole("button", { name: "查看语音转写", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "查看语音转写" })).toBeVisible();
      await checkTurnMarker(nextQuestion);
      await capture("parked-turns-review");
    }
  }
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
  expect(excerpt).not.toContain(unheard);
  if (interruption === "speech") {
    expect(excerpt.split(marker)).toHaveLength(2);
    expect(excerpt).toContain((zh ? "你" : "You") + " · " + marker + "\n  " + nextQuestion);
  } else {
    expect(excerpt).not.toContain(marker);
  }
  for (const line of [greeting, firstReply, nextQuestion, nextAnswer]) {
    expect(excerpt).toContain(line);
  }
}));
