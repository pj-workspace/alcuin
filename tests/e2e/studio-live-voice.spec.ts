import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";

type VoiceFixture = {
  calls: number; denied: boolean; track?: MediaStreamTrack; peerClosed: boolean;
  sent: { type: string; response_id?: string; event_id: string }[];
  emit?: (event: object) => void;
  changeConnection?: (state: RTCPeerConnectionState) => void;
};

async function createThread(request: APIRequestContext, title: string) {
  const res = await request.post("http://localhost:8100/v1/threads", {
    headers: { "X-Alcuin-Workspace": "ws_demo" }, data: { agent_id: "agt_operations", title, context: {} },
  });
  expect(res.status()).toBe(201);
  return (await res.json()).id as string;
}

async function mockVoice(page: Page, zh: boolean, model = "fixture") {
  const sessions: unknown[] = [];
  const runs: string[] = [];
  const uploads: string[] = [];
  await page.addInitScript((zh) => {
    localStorage.setItem("alcuin-locale", zh ? "zh" : "en");
    const fixture: VoiceFixture = { calls: 0, denied: false, peerClosed: false, sent: [] };
    Object.assign(window, { liveVoiceFixture: fixture });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      fixture.calls++;
      if (fixture.denied) throw new DOMException("Permission denied", "NotAllowedError");
      const context = new AudioContext();
      const stream = context.createMediaStreamDestination().stream;
      fixture.track = stream.getAudioTracks()[0];
      return stream;
    } });
    class LocalPeer {
      connectionState: RTCPeerConnectionState = "new";
      onconnectionstatechange: (() => void) | null = null;
      constructor() {
        fixture.changeConnection = (state) => {
          this.connectionState = state;
          this.onconnectionstatechange?.();
        };
      }
      channel = {
        readyState: "connecting", onopen: null as (() => void) | null,
        send(raw: string) {
          if (this.readyState !== "open") throw new DOMException("Channel closed", "InvalidStateError");
          fixture.sent.push(JSON.parse(raw));
        },
        onmessage: null as ((event: { data: string }) => void) | null, close() {},
      };
      addTrack() {}
      createDataChannel() {
        fixture.emit = (event) => this.channel.onmessage?.({ data: JSON.stringify(event) });
        return this.channel;
      }
      async createOffer() { return { type: "offer", sdp: "v=0\r\nfixture-offer" }; }
      async setLocalDescription() {}
      async setRemoteDescription() {
        this.channel.readyState = "open";
        this.channel.onopen?.();
      }
      close() { fixture.peerClosed = true; }
    }
    Object.defineProperty(window, "RTCPeerConnection", { configurable: true, value: LocalPeer });
  }, zh);
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/v1/attachments") uploads.push(request.url());
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/runs")) runs.push(request.url());
  });
  await page.route("**/v1/providers", (route) => route.fulfill({
    headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" },
    json: [{ id: "openai-compatible", configured: true, realtime_voice: true, base_url: "https://api.openai.com/v1", default_model: model, protocol: "chat_completions", models: [], input_modalities: ["text"] }],
  }));
  await page.route("**/v1/media/realtime/sessions", async (route) => {
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST, OPTIONS" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    sessions.push(route.request().postDataJSON());
    return route.fulfill({ headers, status: 201, json: { sdp: "fixture-answer", model } });
  });
  return { sessions, runs, uploads };
}

declare global { interface Window { liveVoiceFixture: VoiceFixture } }

test("Studio live voice requests consent, orders both speakers, and stages only an explicitly chosen transcript", async ({ page, request }, info) => {
  const zh = info.project.name === "mobile";
  const { sessions, runs, uploads } = await mockVoice(page, zh);
  const threadId = await createThread(request, "Live voice draft");
  await page.goto(`/studio?thread=${threadId}`);
  const draft = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  await draft.fill("Existing notes");
  const entry = page.getByRole("button", { name: zh ? "实时语音对话" : "Live voice", exact: true });
  await entry.click();
  const dialog = page.getByRole("dialog", { name: zh ? "实时语音通话" : "Live voice call" });
  await expect(dialog).toContainText("OpenAI");
  expect(await page.evaluate(() => window.liveVoiceFixture.calls)).toBe(0);
  expect(sessions).toHaveLength(0);
  await page.keyboard.press("Escape");
  await expect(entry).toBeFocused();
  await entry.click();
  await dialog.getByRole("button", { name: zh ? "开始通话" : "Start call" }).click();
  const mute = dialog.getByRole("button", { name: zh ? "麦克风静音" : "Mute microphone", exact: true });
  await mute.click();
  expect(await page.evaluate(() => window.liveVoiceFixture.track?.enabled)).toBe(false);
  await dialog.getByRole("button", { name: zh ? "取消麦克风静音" : "Unmute microphone" }).click();
  expect(await page.evaluate(() => window.liveVoiceFixture.track?.enabled)).toBe(true);
  expect(sessions).toEqual([{ thread_id: threadId, sdp: "v=0\r\nfixture-offer" }]);
  const spoken = zh
    ? { question: "我们刚才决定了什么？", answer: "先确认交付范围，再安排下一步。" }
    : { question: "What did we decide?", answer: "Confirm the scope before planning the next step." };
  await page.evaluate(({ question, answer }) => {
    const emit = window.liveVoiceFixture.emit!;
    emit({ type: "conversation.item.added", previous_item_id: null, item: { id: "u1", type: "message", role: "user" } });
    emit({ type: "response.output_audio_transcript.done", item_id: "a1", response_id: "r1", transcript: answer });
    emit({ type: "output_audio_buffer.stopped", response_id: "r1" });
    emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: question });
  }, spoken);
  await expect(dialog.getByRole("listitem").first()).toContainText(spoken.question);
  await expect(dialog.getByRole("listitem").last()).toContainText(spoken.answer);
  await dialog.screenshot({ path: info.outputPath("live-voice-connected.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: zh ? "结束通话" : "End call" }).click();
  await expect(dialog.getByRole("status")).toHaveText(zh ? "通话已结束" : "Call ended");
  expect(await page.evaluate(() => [window.liveVoiceFixture.track?.readyState, window.liveVoiceFixture.peerClosed])).toEqual(["ended", true]);
  await expect(draft).toHaveValue("Existing notes");
  expect(await page.evaluate((question) => JSON.stringify(sessionStorage).includes(question), spoken.question)).toBe(false);
  const add = dialog.getByRole("button", { name: zh ? "将转写加入草稿" : "Add transcript to draft" });
  const attach = dialog.getByRole("button", { name: zh ? "作为来源附件" : "Attach as a source" });
  const choice = (text: string) => dialog.getByRole("listitem").filter({ hasText: text }).getByRole("checkbox");
  for (const text of [spoken.question, spoken.answer]) {
    await expect(choice(text)).toBeChecked();
    await choice(text).uncheck();
  }
  await expect(add).toBeDisabled();
  await expect(attach).toBeDisabled();
  await choice(spoken.answer).check();
  const revisedAnswer = zh ? "先确认本次交付范围，再安排周五的评审。" : "Confirm the scope before scheduling Friday’s review.";
  const answerRow = dialog.getByRole("listitem").filter({ hasText: spoken.answer });
  await answerRow.getByRole("button", { name: zh ? "校对转写" : "Edit transcript" }).click();
  await dialog.getByRole("textbox", { name: zh ? "转写文本" : "Transcript text" }).fill(revisedAnswer);
  await dialog.getByRole("button", { name: zh ? "保存" : "Save", exact: true }).click();
  await expect(draft).toHaveValue("Existing notes");
  await dialog.screenshot({ path: info.outputPath("review-chosen-turn.png"), animations: "disabled" });
  await add.click();
  await expect(draft).toHaveValue(zh ? `Existing notes\n\n助手 · 已由你校对：${revisedAnswer}` : `Existing notes\n\nAssistant · Edited by you: ${revisedAnswer}`);
  await draft.fill("My edited text");
  expect(uploads).toEqual([]);
  expect(runs).toEqual([]);
});

test("Studio live voice can retry denied microphone permission and releases the call on browser navigation", async ({ page, request }, info) => {
  const zh = info.project.name === "mobile";
  const { sessions, runs } = await mockVoice(page, zh);
  const title = "First voice conversation " + crypto.randomUUID();
  const first = await createThread(request, title);
  const other = await createThread(request, "Other voice conversation");
  await page.goto(`/studio?thread=${other}`);
  await expect(page.getByRole("textbox", { name: /^(Message input|消息输入)$/ })).toBeVisible();
  const row = page.getByRole("button", { name: title, exact: true });
  if (!await row.isVisible()) await page.getByRole("button", { name: zh ? "切换侧栏" : "Toggle sidebar", exact: true }).first().click();
  await row.click();
  await expect(page).toHaveURL(new RegExp(first));
  const entry = page.getByRole("button", { name: zh ? "实时语音对话" : "Live voice", exact: true });
  await entry.click();
  await page.evaluate(() => { window.liveVoiceFixture.denied = true; });
  await page.getByRole("button", { name: zh ? "开始通话" : "Start call" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(zh ? "麦克风" : "microphone");
  expect(sessions).toHaveLength(0);
  await page.evaluate(() => { window.liveVoiceFixture.denied = false; });
  await page.getByRole("button", { name: zh ? "重新连接" : "Reconnect" }).click();
  await expect(page.getByRole("button", { name: zh ? "结束通话" : "End call" })).toBeVisible();
  await expect.poll(() => sessions.length).toBe(1);
  const note = zh ? "请把讨论结果留在这个对话里。" : "Private spoken note";
  await page.evaluate((transcript) => window.liveVoiceFixture.emit!({ type: "conversation.item.input_audio_transcription.completed", item_id: "private", transcript }), note);
  await expect(page.getByRole("dialog")).toContainText(note);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(other));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => [window.liveVoiceFixture.track?.readyState, window.liveVoiceFixture.peerClosed])).toEqual(["ended", true]);
  await expect(page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" })).toHaveValue("");
  const label = zh ? "查看语音转写" : "Review voice transcript";
  const reviewEntry = page.getByRole("button", { name: label, exact: true });
  await expect(reviewEntry).toHaveCount(0);
  await expect(page.getByText(note, { exact: true })).toHaveCount(0);
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(first));
  await reviewEntry.click();
  await expect(page.getByRole("dialog", { name: label })).toContainText(note);
  await checkStorage(page, [note]);
  expect(runs).toEqual([]);
});

test("Studio live voice opens the first call in a new conversation and stops on pagehide", async ({ page }) => {
  const { sessions, runs } = await mockVoice(page, false);
  await page.goto("/studio?thread=new");
  const draft = page.getByRole("textbox", { name: "Message input" });
  await draft.fill("Notes before the first call");
  await page.getByRole("button", { name: "Live voice", exact: true }).click();
  await page.getByRole("button", { name: "Start call" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Mute microphone", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/[?&]thread=thr_/);
  const threadId = new URL(page.url()).searchParams.get("thread");
  expect(threadId).toMatch(/^thr_/);
  expect(sessions).toEqual([{ thread_id: threadId, sdp: "v=0\r\nfixture-offer" }]);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  await expect(dialog.getByRole("status")).toHaveText("Call ended");
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  expect(await page.evaluate(() => [window.liveVoiceFixture.calls, window.liveVoiceFixture.track?.readyState])).toEqual([1, "ended"]);
  await dialog.getByRole("button", { name: "Close voice call" }).click();
  await expect(draft).toHaveValue("Notes before the first call");
  expect(runs).toEqual([]);
});

test("Studio preserves chosen voice turns as a scoped source after sending and reopening", async ({ page, request }, info) => {
  const zh = info.project.name === "mobile";
  const { uploads, runs } = await mockVoice(page, zh);
  const id = await createThread(request, "Voice excerpt source");
  const api = "http://localhost:8100/v1";
  const headers = { "X-Alcuin-Workspace": "ws_demo" };
  await page.goto(`/studio?thread=${id}`);
  const draft = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  const initial = "Existing notes";
  await draft.fill(initial);
  await page.getByRole("button", { name: zh ? "实时语音对话" : "Live voice", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: zh ? "实时语音通话" : "Live voice call" });
  await dialog.getByRole("button", { name: zh ? "开始通话" : "Start call" }).click();
  await expect(dialog.getByRole("button", { name: zh ? "麦克风静音" : "Mute microphone" })).toBeVisible();
  const lines = ["Private remark to omit", "Résumé <strong>literal</strong>", "下一步：核对范围。"];
  await page.evaluate((lines) => {
    const emit = window.liveVoiceFixture.emit!;
    lines.forEach((transcript, i) => {
      const role = i === 1 ? "assistant" : "user";
      emit({ type: "conversation.item.added", previous_item_id: i ? String(i - 1) : null, item: { id: String(i), type: "message", role } });
      emit({ type: role === "assistant" ? "response.output_audio_transcript.done" : "conversation.item.input_audio_transcription.completed", item_id: String(i), response_id: role === "assistant" ? "r1" : undefined, transcript });
      if (role === "assistant") emit({ type: "output_audio_buffer.stopped", response_id: "r1" });
    });
  }, lines);
  await dialog.getByRole("button", { name: zh ? "结束通话" : "End call" }).click();
  for (const line of lines) {
    await expect(dialog.getByRole("listitem").filter({ hasText: line }).getByRole("checkbox")).toBeChecked();
  }
  await dialog.getByRole("listitem").filter({ hasText: lines[0] }).getByRole("checkbox").uncheck();
  await dialog.screenshot({ path: info.outputPath("voice-excerpt-review.png"), animations: "disabled" });
  await expect(draft).toHaveValue(initial);
  expect(uploads).toHaveLength(0);
  expect(runs).toHaveLength(0);

  const uploading = page.waitForResponse((res) => res.url() === api + "/attachments" && res.request().method() === "POST");
  await page.keyboard.press("Escape");
  const review = page.getByRole("dialog", { name: zh ? "查看语音转写" : "Review voice transcript" });
  await page.getByRole("button", { name: zh ? "查看语音转写" : "Review voice transcript", exact: true }).click();
  await expect(review.getByRole("checkbox").first()).not.toBeChecked();
  await review.getByRole("button", { name: zh ? "作为来源附件" : "Attach as a source" }).click();
  const uploaded = await uploading;
  expect(uploaded.status()).toBe(201);
  const attachment = await uploaded.json();
  expect(attachment).toMatchObject({ kind: "document", media_type: "text/plain" });
  expect(attachment.name).toMatch(zh ? /^语音摘录.*\d{4}.*\.txt$/ : /^Voice excerpt.*\d{4}.*\.txt$/);
  const contentURL = `${api}/attachments/${attachment.id}/content`;
  const content = await request.get(contentURL, { headers });
  expect(content.status()).toBe(200);
  const excerpt = new TextDecoder("utf-8", { fatal: true }).decode(await content.body());
  expect(excerpt).not.toContain(lines[0]);
  expect(excerpt.split("\n")[0]).toBe(zh ? "语音摘录" : "Voice excerpt");
  expect(excerpt).toContain("fixture");
  expect(excerpt).toContain(`2. ${zh ? "助手" : "Assistant"}\n  ${lines[1]}\n`);
  expect(excerpt).toContain(`3. ${zh ? "你" : "You"}\n  ${lines[2]}`);
  expect(excerpt.indexOf(lines[1])).toBeLessThan(excerpt.indexOf(lines[2]));
  expect((await request.get(contentURL, { headers: { "X-Alcuin-Workspace": "ws_other" } })).status()).toBe(404);
  await expect(draft).toHaveValue(initial);
  const prompt = "Summarize the attached source";
  await draft.fill(prompt);
  const preview = page.getByRole("button", { name: (zh ? "预览 " : "Preview ") + attachment.name, exact: true });
  const viewer = page.getByRole("dialog", { name: attachment.name, exact: true });
  await preview.click();
  await expect(viewer.locator("pre")).toHaveText(excerpt);
  await expect(viewer.locator("pre strong")).toHaveCount(0);
  expect(await viewer.evaluate((element) => element.matches("dialog:modal"))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  expect(runs).toHaveLength(0);
  const sending = page.waitForResponse((res) => res.url() === `${api}/threads/${id}/runs` && res.request().method() === "POST");
  await page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true }).click();
  const sent = await sending;
  expect(sent.status()).toBe(202);
  expect(sent.request().postDataJSON()).toMatchObject({ input: prompt, attachment_ids: [attachment.id] });
  expect(sent.request().postData()).not.toContain(lines[0]);
  const detail = await request.get(`${api}/threads/${id}`, { headers });
  expect(detail.ok()).toBe(true);
  const stored = await detail.json();
  const userMessages = stored.messages.filter((message: { role: string }) => message.role === "user");
  expect(userMessages).toHaveLength(1);
  expect(userMessages[0].parts.map((part: { type: string }) => part.type).sort()).toEqual(["attachment", "text"]);
  expect(userMessages[0].parts).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "text", text: prompt }),
    expect.objectContaining({ type: "attachment", attachment_id: attachment.id }),
  ]));
  expect(JSON.stringify(userMessages)).not.toContain(lines[0]);
  await page.reload();
  await preview.click();
  const passages = viewer.getByRole("radiogroup");
  await expect(passages.getByRole("radio", { name: lines[1], exact: true })).toBeVisible();
  await expect(passages.getByRole("radio", { name: lines[2], exact: true })).toBeVisible();
  await expect(passages).not.toContainText(lines[0]);
  await viewer.screenshot({ path: info.outputPath("voice-excerpt-sent-preview.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: (zh ? "下载 " : "Download ") + attachment.name, exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(attachment.name);
  const downloaded = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of downloaded!) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(excerpt, "utf8"));
  await page.screenshot({ path: info.outputPath("voice-excerpt-sent.png"), animations: "disabled" });
  expect(uploads).toHaveLength(1);
  expect(runs).toHaveLength(1);
});

test("Studio keeps the chosen excerpt available when the attachment tray is full", async ({ page, request }, info) => {
  const zh = info.project.name === "mobile";
  const { uploads, runs } = await mockVoice(page, zh);
  const threadId = await createThread(request, "Full attachment tray");
  await page.goto(`/studio?thread=${threadId}`);
  const draft = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  await draft.fill("Notes");
  const files = Array.from({ length: 4 }, (_, i) => ({
    name: `source-${i}.txt`, mimeType: "text/plain", buffer: Buffer.from(`Source ${i}`),
  }));
  await page.locator(".composer input[type=file]").setInputFiles(files);
  for (const file of files) {
    await expect(page.getByRole("button", { name: (zh ? "预览 " : "Preview ") + file.name, exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: zh ? "实时语音对话" : "Live voice", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: zh ? "实时语音通话" : "Live voice call" });
  await dialog.getByRole("button", { name: zh ? "开始通话" : "Start call" }).click();
  await expect(dialog.getByRole("button", { name: zh ? "麦克风静音" : "Mute microphone" })).toBeVisible();
  await page.evaluate(() => window.liveVoiceFixture.emit!({
    type: "conversation.item.input_audio_transcription.completed", item_id: "only", transcript: "Keep these words",
  }));
  await dialog.getByRole("button", { name: zh ? "结束通话" : "End call" }).click();
  await dialog.getByRole("button", { name: zh ? "作为来源附件" : "Attach as a source" }).click();
  await expect(dialog.getByRole("alert")).toContainText(zh ? "每条消息最多添加 4 个文件" : "Attach up to 4 files per message");
  await expect(dialog.getByRole("checkbox")).toBeChecked();
  await expect(draft).toHaveValue("Notes");
  await dialog.getByRole("button", { name: zh ? "将转写加入草稿" : "Add transcript to draft" }).click();
  await expect(draft).toHaveValue(zh ? "Notes\n\n你：Keep these words" : "Notes\n\nYou: Keep these words");
  expect(uploads).toHaveLength(4);
  expect(runs).toHaveLength(0);
});

async function openVoiceCall(page: Page, zh: boolean) {
  await page.getByRole("button", { name: zh ? "实时语音对话" : "Live voice", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: zh ? "实时语音通话" : "Live voice call" });
  await dialog.getByRole("button", { name: zh ? "开始通话" : "Start call" }).click();
  await expect(dialog.getByRole("button", { name: zh ? "麦克风静音" : "Mute microphone", exact: true })).toBeVisible();
  return dialog;
}

async function expectTouchTargets(targets: Locator) {
  const sizes = await targets.evaluateAll((elements) => elements.map((element) => {
    const { width, height } = element.getBoundingClientRect();
    return { width, height };
  }));
  expect(sizes.length).toBeGreaterThan(0);
  for (const { width, height } of sizes) {
    expect(width).toBeGreaterThanOrEqual(44);
    expect(height).toBeGreaterThanOrEqual(44);
  }
}

async function checkStorage(page: Page, privateLines: string[]) {
  const stored = await page.evaluate(() => JSON.stringify([JSON.stringify(sessionStorage), JSON.stringify(localStorage)]));
  for (const line of privateLines) expect(stored).not.toContain(line);
}

test("Studio parks active voice calls in memory and restores the chosen turns only in their conversation", async ({ page, request }, info) => {
  const zh = info.project.name === "mobile";
  if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  const { uploads, runs } = await mockVoice(page, zh);
  const title = (zh ? "交付范围讨论 " : "Parked voice ") + crypto.randomUUID().slice(0, 6);
  const first = await createThread(request, title);
  const other = await createThread(request, "Other parked voice");
  await page.goto(`/studio?thread=${other}`);
  await expect(page.getByRole("textbox", { name: /^(Message input|消息输入)$/ })).toBeVisible();
  const row = page.getByRole("button", { name: title, exact: true });
  if (!await row.isVisible()) await page.getByRole("button", { name: zh ? "切换侧栏" : "Toggle sidebar", exact: true }).first().click();
  await row.click();
  await expect(page).toHaveURL(new RegExp(first));
  const call = await openVoiceCall(page, zh);
  const lines = zh
    ? { question: "明天评审前，我们要准备什么？", answer: "请先整理交付清单，标出需要客户确认的两项内容。", partial: "我再补充一点", buffered: "还可以安排一次预演。" }
    : { question: "First private question", answer: "Played answer", partial: "Unfinished thought", buffered: "Buffered reply" };
  await page.evaluate((lines) => {
    const emit = window.liveVoiceFixture.emit!;
    emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: lines.question });
    emit({ type: "response.output_audio_transcript.done", item_id: "a1", response_id: "r1", transcript: lines.answer });
    emit({ type: "output_audio_buffer.stopped", response_id: "r1" });
    emit({ type: "conversation.item.input_audio_transcription.delta", item_id: "u2", delta: lines.partial });
    emit({ type: "response.output_audio_transcript.done", item_id: "a2", response_id: "r2", transcript: lines.buffered });
  }, lines);
  await expect(call).toContainText(lines.buffered);
  if (zh) await call.getByRole("button", { name: "关闭语音通话" }).click();
  else await page.keyboard.press("Escape");
  expect(await page.evaluate(() => [window.liveVoiceFixture.track?.readyState, window.liveVoiceFixture.peerClosed])).toEqual(["ended", true]);
  const label = zh ? "查看语音转写" : "Review voice transcript";
  const entry = page.getByRole("button", { name: label, exact: true });
  const review = page.getByRole("dialog", { name: label });
  await expect(call).toHaveCount(0);
  if (zh) {
    await expectTouchTargets(entry);
    await page.screenshot({ path: info.outputPath("composer-voice-entry-mobile.png"), scale: "css" });
  }
  await entry.click();
  const choices = review.getByRole("checkbox");
  await expect(choices).toHaveCount(2);
  await expect(review).toContainText(lines.question);
  await expect(review).toContainText(lines.answer);
  await expect(review).not.toContainText(lines.partial);
  await expect(review).not.toContainText(lines.buffered);
  await choices.first().uncheck();
  if (zh) {
    const box = await review.boundingBox();
    const viewport = page.viewportSize()!;
    expect(box).toBeTruthy();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 1);
    await expectTouchTargets(review.locator("button, li label"));
    const clipped = await review.evaluate((dialog) => [dialog, ...dialog.querySelectorAll("ol"), document.documentElement]
      .some((node) => node.scrollWidth > node.clientWidth + 1));
    expect(clipped).toBe(false);
    await page.screenshot({ path: info.outputPath("composer-voice-recovery-mobile.png"), scale: "css" });
  }
  const exit = await review.getByRole("button", { name: zh ? "关闭审阅" : "Close review" }).evaluate(async (button) => {
    const dialog = button.closest("dialog")!;
    (button as HTMLButtonElement).click();
    await Promise.resolve();
    return {
      open: dialog.open,
      leaving: dialog.hasAttribute("data-closing"),
      duration: getComputedStyle(dialog).animationDuration,
    };
  });
  if (zh) expect(exit.open).toBe(false);
  else expect(exit).toEqual({ open: true, leaving: true, duration: "0.15s" });
  await expect(review).toHaveCount(0);
  await expect(entry).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(other));
  await expect(entry).toHaveCount(0);
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(first));
  await entry.click();
  await expect(choices.first()).not.toBeChecked();
  await expect(choices.last()).toBeChecked();
  await checkStorage(page, Object.values(lines));
  await review.getByRole("button", { name: zh ? "将转写加入草稿" : "Add transcript to draft" }).click();
  await expect(page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" })).toHaveValue(zh ? `助手：${lines.answer}` : `Assistant: ${lines.answer}`);
  await expect(entry).toHaveCount(0);
  if (zh) await page.screenshot({ path: info.outputPath("composer-voice-draft-mobile.png"), scale: "css" });
  await checkStorage(page, [lines.question, lines.partial, lines.buffered]);
  expect(uploads).toEqual([]);
  expect(runs).toEqual([]);
});

test("Studio keeps interrupted voice calls separate across reconnect, discard, and refresh", async ({ page, request }, info) => {
  const zh = info.project.name === "mobile";
  const { uploads, runs, sessions } = await mockVoice(page, zh);
  const id = await createThread(request, "Reconnect voice");
  await page.goto(`/studio?thread=${id}`);
  const call = await openVoiceCall(page, zh);
  const lines = zh ? ["这个细节先放一放。", "第一轮先核对交付清单。", "下一轮请补充验收时间。"] : ["Omitted first-call remark", "First-call decision", "Second-call decision"];
  await page.evaluate((lines) => {
    const emit = window.liveVoiceFixture.emit!;
    lines.slice(0, 2).forEach((transcript, index) => emit({
      type: "conversation.item.input_audio_transcription.completed", item_id: String(index), transcript,
    }));
    emit({ type: "error" });
  }, lines);
  await expect(call.getByRole("checkbox")).toHaveCount(2);
  await call.getByRole("checkbox").first().uncheck();
  await call.getByRole("button", { name: zh ? "重新连接" : "Reconnect" }).click();
  await expect(call.getByRole("button", { name: zh ? "麦克风静音" : "Mute microphone", exact: true })).toBeVisible();
  await page.evaluate((transcript) => window.liveVoiceFixture.emit!({
    type: "conversation.item.input_audio_transcription.completed", item_id: "0", transcript,
  }), lines[2]);
  await expect(call).toContainText(lines[2]);
  await page.keyboard.press("Escape");
  const label = zh ? "查看语音转写" : "Review voice transcript";
  const entry = page.getByRole("button", { name: label, exact: true });
  const review = page.getByRole("dialog", { name: label });
  await entry.click();
  const calls = review.getByRole("combobox", { name: zh ? "通话记录" : "Call", exact: true });
  await expect(calls.locator("option")).toHaveCount(2);
  await calls.selectOption({ index: 1 });
  await expect(review).toContainText(lines[1]);
  await expect(review).not.toContainText(lines[2]);
  await expect(review.getByRole("checkbox").first()).not.toBeChecked();
  await expect(review.getByRole("checkbox").last()).toBeChecked();
  await calls.selectOption({ index: 0 });
  await expect(review).toContainText(lines[2]);
  await expect(review).not.toContainText(lines[1]);
  await review.getByRole("button", { name: zh ? "丢弃转写" : "Discard transcript" }).click();
  await expect(review).toHaveCount(0);
  await entry.click();
  await expect(review).toContainText(lines[1]);
  await expect(review).not.toContainText(lines[2]);
  await expect(review.getByRole("checkbox").first()).not.toBeChecked();
  await checkStorage(page, lines);
  await page.reload();
  await expect(page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" })).toHaveValue("");
  await expect(entry).toHaveCount(0);
  expect(sessions).toHaveLength(2);
  expect(uploads).toEqual([]);
  expect(runs).toEqual([]);
});

test("Studio keeps voice review actions reachable while reading a long transcript on a small screen", async ({ page, request }, info) => {
  const zh = info.project.name === "mobile";
  await page.setViewportSize(zh ? { width: 320, height: 568 } : { width: 740, height: 375 });
  await mockVoice(page, zh);
  await page.addInitScript(() => localStorage.setItem("alcuin-theme", "dark"));
  const id = await createThread(request, "Review long call");
  await page.goto(`/studio?thread=${id}`);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const call = await openVoiceCall(page, zh);
  const statement = zh ? "逐项核对清单里的数量、交付时间和验收人，记录需要对方答复的问题。" : "Check the quantity, delivery date and reviewer for each item, then record the outstanding questions.";
  await page.evaluate(text => {
    for (let i = 0; i < 30; i++) window.liveVoiceFixture.emit!({
      type: "conversation.item.input_audio_transcription.completed", item_id: String(i), transcript: `${i + 1} — ${text}`,
    });
  }, statement);
  await expect(call.getByRole("listitem")).toHaveCount(30);
  await page.keyboard.press("Escape");
  const label = zh ? "查看语音转写" : "Review voice transcript";
  const entry = page.getByRole("button", { name: label, exact: true });
  await expect(entry).toBeFocused();
  await entry.click();
  const dialog = page.getByRole("dialog", { name: label });
  const list = dialog.getByRole("list");
  const action = dialog.getByRole("button", { name: zh ? "将转写加入草稿" : "Add transcript to draft" });
  await dialog.evaluate(async node => { await Promise.all(node.getAnimations().map(animation => animation.finished)); });
  const footerStart = await action.boundingBox();
  expect(footerStart).toBeTruthy();
  await list.getByRole("checkbox").last().uncheck();
  const footerEnd = await action.boundingBox();
  expect(footerEnd).toBeTruthy();
  expect(Math.abs(footerEnd!.y - footerStart!.y)).toBeLessThan(1);
  expect(footerEnd!.y + footerEnd!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await expect(dialog.getByText(zh ? "已选 29/30 条" : "29 of 30 selected")).toBeVisible();
  const horizontalOverflow = await dialog.evaluate(el => el.scrollWidth - el.clientWidth);
  expect(horizontalOverflow).toBeLessThanOrEqual(1);
  if (zh) await dialog.screenshot({ path: info.outputPath("voice-review-dark-compact.png"), scale: "css" });
  await page.keyboard.press("Escape");
  await expect(entry).toBeFocused();
});

test("Studio interrupts a playing reply while muted and continues the same voice call", async ({ page, request }, info) => {
  const zh = info.project.name === "mobile";
  if (zh) await page.setViewportSize({ width: 320, height: 568 });
  const { sessions, runs, uploads } = await mockVoice(page, zh);
  const threadId = await createThread(request, "Interrupt a spoken reply");
  await page.goto(`/studio?thread=${threadId}`);
  const draft = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  await draft.fill("Original notes");
  const call = await openVoiceCall(page, zh);
  const interrupt = call.getByRole("button", { name: zh ? "打断回复" : "Interrupt reply", exact: true });
  await expect(interrupt).toBeDisabled();
  const lines = zh ? ["请确认时间。", "我们可以安排在明天", "改到周五吧。", "好的，定在周五。"]
    : ["Confirm the time.", "We could schedule it for tomorrow", "Make it Friday.", "Friday it is."];
  await page.evaluate(([question]) => {
    const emit = window.liveVoiceFixture.emit!;
    emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "u1", transcript: question });
    emit({ type: "response.created", response: { id: "r1", status: "in_progress" } });
  }, lines);
  await expect(call.getByRole("status")).toHaveText(zh ? "助手正在准备回复" : "Assistant preparing a reply");
  await page.evaluate(partial => {
    const emit = window.liveVoiceFixture.emit!;
    emit({ type: "output_audio_buffer.started", response_id: "r1" });
    emit({ type: "response.output_audio_transcript.delta", response_id: "r1", item_id: "a1", delta: partial });
  }, lines[1]);
  const speaking = call.getByText(zh ? "助手正在说话" : "Assistant speaking", { exact: true });
  await expect(speaking).toBeVisible();
  await call.getByRole("button", { name: zh ? "麦克风静音" : "Mute microphone", exact: true }).click();
  const unmute = call.getByRole("button", { name: zh ? "取消麦克风静音" : "Unmute microphone" });
  await expect(unmute).toHaveAttribute("aria-pressed", "true");
  await expect(call.getByText(zh ? "麦克风已静音" : "Microphone muted", { exact: true })).toBeVisible();
  await expect(speaking).toBeVisible();
  await expect(interrupt).toBeEnabled();
  const end = call.getByRole("button", { name: zh ? "结束通话" : "End call" });
  if (zh) {
    for (const control of [unmute, interrupt, end]) {
      await expect(control).toBeInViewport({ ratio: 1 });
      await expectTouchTargets(control);
    }
    expect(await call.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath("voice-interrupt-muted-mobile.png"), scale: "css" });
    await interrupt.tap();
  } else {
    for (let i = 0; i < 6 && !await interrupt.evaluate(el => el === document.activeElement); i++) {
      await page.keyboard.press("Tab");
    }
    await expect(interrupt).toBeFocused();
    await page.keyboard.press("Enter");
  }
  const sent = await page.evaluate(() => window.liveVoiceFixture.sent);
  expect(sent.map(command => command.type)).toEqual(["response.cancel", "output_audio_buffer.clear"]);
  expect(sent[0].response_id).toBe("r1");
  await expect(interrupt).toBeDisabled();
  if (!zh) await expect(interrupt).toBeFocused();
  await expect(speaking).toBeHidden();
  await expect(unmute).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => [window.liveVoiceFixture.track?.enabled, window.liveVoiceFixture.peerClosed])).toEqual([false, false]);
  await unmute.click();
  await page.evaluate(() => window.liveVoiceFixture.emit!({ type: "input_audio_buffer.speech_started", item_id: "u2" }));
  await expect(call.getByRole("status")).toHaveText(zh ? "你正在说话" : "You’re speaking");
  await page.evaluate(([, partial, followup, answer]) => {
    const emit = window.liveVoiceFixture.emit!;
    emit({ type: "error", error: { code: "response_cancel_not_active", event_id: window.liveVoiceFixture.sent[0].event_id } });
    emit({ type: "response.output_audio_transcript.done", response_id: "r1", item_id: "a1", transcript: partial });
    emit({ type: "output_audio_buffer.stopped", response_id: "r1" });
    emit({ type: "input_audio_buffer.speech_stopped", item_id: "u2" });
    emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "u2", transcript: followup });
    emit({ type: "response.created", response: { id: "r2", status: "in_progress" } });
    emit({ type: "output_audio_buffer.started", response_id: "r2" });
    emit({ type: "response.output_audio_transcript.done", response_id: "r2", item_id: "a2", transcript: answer });
    emit({ type: "response.done", response: { id: "r2", status: "completed" } });
    emit({ type: "output_audio_buffer.stopped", response_id: "r2" });
  }, lines);
  await expect(call).toContainText(lines[3]);
  await end.click();
  await expect(call.getByRole("checkbox")).toHaveCount(3);
  for (const index of [0, 2, 3]) await expect(call.getByRole("listitem").filter({ hasText: lines[index] }).getByRole("checkbox")).toBeChecked();
  await expect(call).not.toContainText(lines[1]);
  const note = zh ? "你打断的回复已从转写中略去。" : "Replies you interrupted are omitted from this transcript.";
  await expect(call.getByText(note)).toBeVisible();
  if (zh) await call.screenshot({ path: info.outputPath("voice-interrupt-review-mobile.png"), scale: "css", animations: "disabled" });
  await page.keyboard.press("Escape");
  const reviewName = zh ? "查看语音转写" : "Review voice transcript";
  await page.getByRole("button", { name: reviewName, exact: true }).click();
  const review = page.getByRole("dialog", { name: reviewName });
  await expect(review.getByText(note)).toBeVisible();
  await expect(review.getByRole("checkbox")).toHaveCount(3);
  await expect(review).not.toContainText(lines[1]);
  await expect(draft).toHaveValue("Original notes");
  expect(sessions).toHaveLength(1);
  expect(await page.evaluate(() => window.liveVoiceFixture.calls)).toBe(1);
  expect(runs).toEqual([]);
  expect(uploads).toEqual([]);
});

test("a brief disconnection keeps the same call and mute choice, then a lost connection releases the mic for review", async ({ page, request }, info) => {
  const zh = info.project.name === "mobile";
  const thread = await createThread(request, "Voice network recovery");
  const { sessions, runs, uploads } = await mockVoice(page, zh);
  await page.goto("/studio?thread=" + thread);
  const draft = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
  await draft.fill("Keep these notes");
  await page.getByRole("button", { name: zh ? "实时语音对话" : "Live voice", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: zh ? "开始通话" : "Start call" }).click();
  const mute = dialog.getByRole("button", { name: zh ? "麦克风静音" : "Mute microphone", exact: true });
  await mute.click();
  await page.evaluate(() => {
    window.liveVoiceFixture.emit?.({ type: "conversation.item.input_audio_transcription.completed", item_id: "one", transcript: "Keep this turn." });
    window.liveVoiceFixture.changeConnection?.("disconnected");
  });
  const status = dialog.getByRole("status");
  await expect(status).toContainText(zh ? "正在恢复连接" : "Reconnecting");
  await expect(dialog.getByRole("button", { name: zh ? "结束通话" : "End call" })).toBeEnabled();
  await expect(dialog.getByRole("button", { name: zh ? "打断回复" : "Interrupt reply" })).toHaveAttribute("aria-disabled", "true");
  const unmute = dialog.getByRole("button", { name: zh ? "取消麦克风静音" : "Unmute microphone", exact: true });
  await expect(unmute).toHaveAttribute("aria-pressed", "true");
  await dialog.screenshot({ path: info.outputPath("voice-recovering.png"), animations: "disabled" });
  await page.evaluate(() => window.liveVoiceFixture.changeConnection?.("connected"));
  await expect(status).toHaveText(zh ? "麦克风已静音" : "Microphone muted");
  await expect(unmute).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => [window.liveVoiceFixture.calls, window.liveVoiceFixture.track?.enabled])).toEqual([1, false]);
  await page.evaluate(() => window.liveVoiceFixture.changeConnection?.("disconnected"));
  await expect(dialog.getByRole("alert")).toContainText(zh ? "连接已中断" : "connection was lost", { timeout: 15_000 });
  expect(await page.evaluate(() => [window.liveVoiceFixture.track?.readyState, window.liveVoiceFixture.peerClosed])).toEqual(["ended", true]);
  await expect(dialog.getByRole("button", { name: zh ? "重新连接" : "Reconnect" })).toBeEnabled();
  await dialog.getByRole("button", { name: zh ? "将转写加入草稿" : "Add transcript to draft" }).click();
  await expect(draft).toHaveValue(zh ? "Keep these notes\n\n你：Keep this turn." : "Keep these notes\n\nYou: Keep this turn.");
  expect(sessions).toHaveLength(1);
  expect(runs).toHaveLength(0);
  expect(uploads).toHaveLength(0);
});

test("Studio sends a reviewed voice turn as a source and reopens the correction from the sent message", async ({ page, request }, info) => {
  test.setTimeout(60_000);
  const zh = info.project.name === "mobile";
  const { runs, uploads } = await mockVoice(page, zh);
  if (zh) {
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.addInitScript(() => localStorage.setItem("alcuin-theme", "dark"));
  }
  const original = zh ? "周三下午两点，林悦主持项目评审。" : "Lynn hosts the project review on Wednesday at two.";
  const firstCorrection = zh ? "周四下午三点，林悦主持项目评审。" : "Lynn hosts the project review on Thursday at three.";
  const corrected = zh ? "周四下午三点，林越主持项目评审。" : "Lin hosts the project review on Thursday at three.";
  const omitted = zh ? "茶歇安排稍后再聊。" : "We can discuss refreshments later.";
  const interrupted = zh ? "还可以邀请其他同事" : "We could also invite another colleague";
  const prompt = zh ? "请根据附件起草会议邀请。" : "Draft a meeting invitation from the attached excerpt.";
  const thread = await createThread(request, zh ? "项目评审会" : "Project review meeting");
  await page.goto(`/studio?thread=${thread}`);
  const draft = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  await draft.fill(prompt);
  const call = await openVoiceCall(page, zh);
  await page.evaluate(({ original, omitted, interrupted }) => {
    const emit = window.liveVoiceFixture.emit!;
    emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "meeting", transcript: original });
    emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "aside", transcript: omitted });
    emit({ type: "response.created", response: { id: "reply", status: "in_progress" } });
    emit({ type: "output_audio_buffer.started", response_id: "reply" });
    emit({ type: "response.output_audio_transcript.delta", response_id: "reply", item_id: "partial", delta: interrupted });
  }, { original, omitted, interrupted });
  await call.getByRole("button", { name: zh ? "打断回复" : "Interrupt reply", exact: true }).click();
  await call.getByRole("button", { name: zh ? "结束通话" : "End call" }).click();
  await expect(call.getByRole("checkbox")).toHaveCount(2);
  await call.getByRole("checkbox", { name: new RegExp(omitted) }).uncheck();
  const row = call.getByRole("listitem").filter({ has: page.getByRole("checkbox", { checked: true }) });
  const edit = row.getByRole("button", { name: zh ? "校对转写" : "Edit transcript", exact: true });
  const input = call.getByRole("textbox", { name: zh ? "转写文本" : "Transcript text", exact: true });
  const save = call.getByRole("button", { name: zh ? "保存" : "Save", exact: true });
  await edit.click();
  await expect(input).toHaveValue(original);
  await input.fill(firstCorrection);
  await call.getByRole("button", { name: zh ? "取消" : "Cancel", exact: true }).click();
  await expect(row).toContainText(original);
  await expect(row).not.toContainText(firstCorrection);
  await edit.click();
  await input.fill(firstCorrection);
  await call.screenshot({ path: info.outputPath("reviewed-voice-editor.png"), animations: "disabled", scale: "css" });
  await save.click();
  await expect(row).toContainText(firstCorrection);
  await call.getByRole("button", { name: zh ? "恢复初始转写" : "Restore original", exact: true }).click();
  await expect(row).toContainText(original);
  await expect(row).not.toContainText(firstCorrection);
  await edit.click();
  await input.fill(firstCorrection);
  await save.click();
  const reviewLabel = zh ? "查看语音转写" : "Review voice transcript";
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: reviewLabel, exact: true }).click();
  const review = page.getByRole("dialog", { name: reviewLabel, exact: true });
  await expect(review.getByRole("checkbox", { checked: true })).toHaveCount(1);
  const selected = review.getByRole("checkbox", { checked: true });
  await expect(selected).toHaveAccessibleDescription(firstCorrection);
  const parkedRow = review.getByRole("listitem").filter({ has: page.getByRole("checkbox", { checked: true }) });
  const parkedEdit = parkedRow.getByRole("button", { name: zh ? "校对转写" : "Edit transcript", exact: true });
  await parkedEdit.click();
  const parkedInput = review.getByRole("textbox", { name: zh ? "转写文本" : "Transcript text", exact: true });
  await expect(parkedInput).toHaveValue(firstCorrection);
  await parkedRow.locator("summary").click();
  await expect(parkedRow.getByText(original, { exact: true })).toBeVisible();
  await parkedInput.fill(corrected);
  await parkedInput.press("Escape");
  await expect(parkedEdit).toBeFocused();
  await expect(selected).toHaveAccessibleDescription(firstCorrection);
  await parkedEdit.click();
  await parkedInput.fill(corrected);
  await parkedInput.press(zh ? "Control+Enter" : "Meta+Enter");
  await expect(parkedEdit).toBeFocused();
  await expect(selected).toHaveAccessibleDescription(corrected);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: reviewLabel, exact: true }).click();
  await expect(selected).toHaveAccessibleDescription(corrected);
  await expect(review).toContainText(zh ? "已校对" : "Reviewed");
  await expect(draft).toHaveValue(prompt);
  expect(uploads).toHaveLength(0);
  expect(runs).toHaveLength(0);

  const api = "http://localhost:8100/v1";
  const uploading = page.waitForResponse(res => res.url() === api + "/attachments" && res.request().method() === "POST");
  await review.getByRole("button", { name: zh ? "作为来源附件" : "Attach as a source" }).click();
  const uploaded = await uploading;
  expect(uploaded.status()).toBe(201);
  const attachment = await uploaded.json();
  const headers = { "X-Alcuin-Workspace": "ws_demo" };
  const content = await request.get(`${api}/attachments/${attachment.id}/content`, { headers });
  expect(content.status()).toBe(200);
  const excerpt = await content.text();
  expect(excerpt).toContain(corrected);
  expect(excerpt).toContain(zh ? "你 · 已由你校对" : "You · Edited by you");
  for (const excluded of [original, firstCorrection, omitted, interrupted]) expect(excerpt).not.toContain(excluded);
  await expect(draft).toHaveValue(prompt);
  const sending = page.waitForResponse(res => res.url() === `${api}/threads/${thread}/runs` && res.request().method() === "POST");
  await page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true }).click();
  const sent = await sending;
  expect(sent.status()).toBe(202);
  expect(sent.request().postDataJSON()).toMatchObject({ input: prompt, attachment_ids: [attachment.id] });
  await page.reload();
  const bubble = page.locator(".user-message").filter({ hasText: prompt });
  await bubble.getByRole("button", { name: (zh ? "预览 " : "Preview ") + attachment.name, exact: true }).click();
  const viewer = page.getByRole("dialog", { name: attachment.name, exact: true });
  const signature = zh ? "1. 你 · 已由你校对" : "1. You · Edited by you";
  await expect(viewer.getByRole("radio", { name: signature, exact: true })).toBeVisible();
  const passage = viewer.getByRole("radio", { name: corrected, exact: true });
  await expect(passage).toBeVisible();
  for (const excluded of [original, firstCorrection, omitted, interrupted]) await expect(viewer).not.toContainText(excluded);
  await passage.click();
  await expect(passage).toBeChecked();
  await viewer.screenshot({ path: info.outputPath("reviewed-voice-sent-source.png"), animations: "disabled", scale: "css" });
  expect(uploads).toHaveLength(1);
  const question = zh ? "请引用原文，确认会议时间和主持人。" : "Please cite the excerpt and confirm the meeting time and host.";
  await viewer.getByRole("button", { name: zh ? "就这段追问" : "Ask about this excerpt", exact: true }).click();
  await expect(viewer).toHaveCount(0);
  await expect(draft).toBeFocused();
  await expect(page.getByTestId("composer-passage-reference")).toContainText(corrected);
  await draft.fill(question);
  await expect(draft).toHaveValue(question);
  const followUp = page.waitForResponse(res => res.url() === `${api}/threads/${thread}/runs` && res.request().method() === "POST");
  await page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true }).click();
  const accepted = await followUp;
  expect(accepted.status()).toBe(202);
  expect(accepted.request().postDataJSON()).toMatchObject({ input: question, passage_reference: { attachment_id: attachment.id } });
  const turn = page.locator(".conversation-turn").filter({ has: page.locator(".user-message").filter({ hasText: question }) });
  const reply = turn.locator(".agent-turn");
  await expect(reply).toContainText(corrected, { timeout: 20_000 });
  await reply.locator(".citation-inline").first().click();
  const citation = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
  await expect(citation.locator(".citation-excerpt")).toHaveText(corrected);
  await citation.getByRole("button", { name: zh ? "阅读原文" : "Read in document", exact: true }).click();
  const source = page.locator("dialog.citation-document-dialog");
  await expect(source).toContainText(attachment.name);
  await expect(source.locator("mark")).toHaveText(corrected);
  await expect(source).toContainText(signature);
  for (const excluded of [original, firstCorrection, omitted, interrupted]) await expect(source).not.toContainText(excluded);
  await source.screenshot({ path: info.outputPath("reviewed-voice-citation-source.png"), scale: "css", animations: "disabled" });
  expect(runs).toHaveLength(2);
});

async function emitVoiceEvents(page: Page, ...events: object[]) {
  await page.evaluate(events => events.forEach(event => window.liveVoiceFixture.emit!(event)), events);
}

test("Studio carries shift handover highlights from a live call into its saved source", async ({ page, request }, info) => {
  const zh = info.project.name === "mobile";
  const theme = zh ? "dark" : "light";
  await page.emulateMedia({ colorScheme: theme, reducedMotion: zh ? "reduce" : "no-preference" });
  await page.addInitScript(theme => localStorage.setItem("alcuin-theme", theme), theme);
  const model = "gpt-realtime";
  const { uploads, runs } = await mockVoice(page, zh, model);
  const words = zh ? {
    title: "晚班交接", other: "明日排班", aside: "先过一遍交接事项。",
    userStart: "冷库温度", user: "冷库温度已经恢复正常。",
    aiStart: "请晚班", ai: "请晚班在八点再测一次。",
    interrupted: "我们还可以把时间改到", extra: "交接本放在值班室。",
    prompt: "请根据附件整理晚班交接记录。",
  } : {
    title: "Evening shift handover", other: "Tomorrow’s rota", aside: "Let’s go over the handover.",
    userStart: "The cold room", user: "The cold room is back at its usual temperature.",
    aiStart: "Ask the evening shift", ai: "Ask the evening shift to check it again at eight.",
    interrupted: "We could move the check to", extra: "The logbook is in the duty office.",
    prompt: "Prepare the evening handover from the attached notes.",
  };
  const other = await createThread(request, words.other);
  const thread = await createThread(request, words.title);
  await page.goto(`/studio?thread=${other}`);
  await expect(page.getByRole("textbox", { name: /^(Message input|消息输入)$/ })).toBeVisible();
  const threadButton = page.getByRole("button", { name: words.title, exact: true }).first();
  if (!await threadButton.isVisible()) await page.getByRole("button", { name: zh ? "切换侧栏" : "Toggle sidebar", exact: true }).first().click();
  await threadButton.click();
  await expect(page).toHaveURL(new RegExp(thread));
  const call = await openVoiceCall(page, zh);
  const liveMark = (words: string) => call.getByRole("listitem").filter({ hasText: words })
    .getByRole("button", { name: zh ? /标记.*重点/ : /Highlight turn/i });
  await emitVoiceEvents(page,
    { type: "conversation.item.input_audio_transcription.completed", item_id: "opening", transcript: words.aside },
    { type: "conversation.item.input_audio_transcription.delta", item_id: "temperature", delta: words.userStart });
  await liveMark(words.userStart).click();
  await emitVoiceEvents(page, { type: "conversation.item.input_audio_transcription.completed", item_id: "temperature", transcript: words.user });
  const userMark = liveMark(words.user);
  await expect(userMark).toHaveAttribute("aria-pressed", "true");
  const tapTarget = await userMark.boundingBox();
  expect(tapTarget?.width).toBeGreaterThanOrEqual(44);
  expect(tapTarget?.height).toBeGreaterThanOrEqual(44);
  const iconMotion = await userMark.locator("svg").evaluate(icon => getComputedStyle(icon).transitionDuration);
  const durationMs = Math.max(...iconMotion.split(",").map(value =>
    parseFloat(value) * (value.trim().endsWith("ms") ? 1 : 1000)));
  if (zh) expect(durationMs).toBeLessThan(1);
  else expect(durationMs).toBe(160);
  await userMark.focus();
  await userMark.press("Space");
  await expect(userMark).toBeFocused();
  await expect(userMark).toHaveAttribute("aria-pressed", "false");
  await userMark.click();
  await emitVoiceEvents(page,
    { type: "response.created", response: { id: "check", status: "in_progress" } },
    { type: "output_audio_buffer.started", response_id: "check" },
    { type: "response.output_audio_transcript.delta", response_id: "check", item_id: "check-time", delta: words.aiStart });
  await liveMark(words.aiStart).click();
  await emitVoiceEvents(page,
    { type: "response.output_audio_transcript.done", response_id: "check", item_id: "check-time", transcript: words.ai },
    { type: "response.done", response: { id: "check", status: "completed" } },
    { type: "output_audio_buffer.stopped", response_id: "check" });
  await expect(liveMark(words.ai)).toHaveAttribute("aria-pressed", "true");
  await expect(call.getByText(zh ? "已标 2 条重点" : "2 highlighted", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("handover-live.png"), scale: "css" });
  await emitVoiceEvents(page,
    { type: "conversation.item.input_audio_transcription.completed", item_id: "logbook", transcript: words.extra },
    { type: "response.created", response: { id: "change", status: "in_progress" } },
    { type: "output_audio_buffer.started", response_id: "change" },
    { type: "response.output_audio_transcript.delta", response_id: "change", item_id: "reschedule", delta: words.interrupted });
  await liveMark(words.interrupted).click();
  await call.getByRole("button", { name: zh ? "打断回复" : "Interrupt reply", exact: true }).click();
  await call.getByRole("button", { name: zh ? "结束通话" : "End call", exact: true }).click();
  const choice = (panel: Locator, text: string) => panel.getByRole("listitem").filter({ hasText: text }).getByRole("checkbox");
  const bulk = (panel: Locator) => panel.getByRole("button", { name: zh ? "仅选重点" : "Select highlights", exact: true });
  await expect(call.getByRole("checkbox")).toHaveCount(4);
  await expect(call.getByRole("checkbox", { checked: true })).toHaveCount(2);
  await expect(choice(call, words.user)).toBeChecked();
  await expect(choice(call, words.ai)).toBeChecked();
  await expect(call).not.toContainText(words.interrupted);
  await choice(call, words.extra).check();
  await choice(call, words.ai).uncheck();
  await bulk(call).click();
  await expect(choice(call, words.extra)).not.toBeChecked();
  await expect(choice(call, words.ai)).toBeChecked();
  await choice(call, words.extra).check();
  await call.getByRole("button", { name: zh ? "关闭语音通话" : "Close voice call" }).click();
  const label = zh ? "查看语音转写" : "Review voice transcript";
  const entry = page.getByRole("button", { name: label, exact: true });
  await entry.click();
  const review = page.getByRole("dialog", { name: label, exact: true });
  const parkedMark = (text: string) => review.getByRole("listitem").filter({ hasText: text })
    .getByRole("button", { name: zh ? /标记.*重点/ : /Highlight turn/i });
  await expect(choice(review, words.extra)).toBeChecked();
  await expect(parkedMark(words.extra)).toHaveAttribute("aria-pressed", "false");
  await parkedMark(words.extra).click();
  await choice(review, words.extra).uncheck();
  await review.getByRole("button", { name: zh ? "关闭审阅" : "Close review" }).click();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(other));
  await expect(entry).toHaveCount(0);
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(thread));
  await entry.click();
  await expect(parkedMark(words.extra)).toHaveAttribute("aria-pressed", "true");
  await expect(choice(review, words.extra)).not.toBeChecked();
  await bulk(review).click();
  await expect(choice(review, words.extra)).toBeChecked();
  await parkedMark(words.extra).click();
  await bulk(review).click();
  await expect(review.getByRole("checkbox", { checked: true })).toHaveCount(2);
  await expect(choice(review, words.user)).toBeChecked();
  await expect(choice(review, words.ai)).toBeChecked();
  if (zh) {
    const row = review.getByRole("listitem").filter({ hasText: words.user });
    const edit = await row.getByRole("button", { name: "校对转写", exact: true }).boundingBox();
    const mark = await parkedMark(words.user).boundingBox();
    expect(edit?.height).toBeGreaterThanOrEqual(44);
    expect(mark?.height).toBeGreaterThanOrEqual(44);
    expect(Math.abs(edit!.y - mark!.y)).toBeLessThan(3);
  }
  await page.screenshot({ path: info.outputPath("handover-review.png"), scale: "css" });
  expect(uploads).toHaveLength(0);
  expect(runs).toHaveLength(0);
  const api = "http://localhost:8100/v1";
  const uploading = page.waitForResponse(r => r.url() === api + "/attachments" && r.request().method() === "POST");
  await review.getByRole("button", { name: zh ? "作为来源附件" : "Attach as a source" }).click();
  const uploaded = await uploading;
  expect(uploaded.status()).toBe(201);
  const attachment = await uploaded.json();
  const content = await request.get(`${api}/attachments/${attachment.id}/content`, { headers: { "X-Alcuin-Workspace": "ws_demo" } });
  expect(content.status()).toBe(200);
  const excerpt = await content.text();
  expect(excerpt).toContain((zh ? "语音模型" : "Voice model") + " · " + model);
  expect(excerpt).toMatch(/(?:通话开始时间|Call started) · \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC/);
  expect(excerpt.trimEnd().split("\n\n").slice(1)).toEqual([
    `2. ${zh ? "你" : "You"}\n  ${words.user}`,
    `3. ${zh ? "助手" : "Assistant"}\n  ${words.ai}`,
  ]);
  const draft = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  await draft.fill(words.prompt);
  const sending = page.waitForResponse(r => r.url() === `${api}/threads/${thread}/runs` && r.request().method() === "POST");
  await page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true }).click();
  const sent = await sending;
  expect(sent.status()).toBe(202);
  expect(sent.request().postDataJSON()).toMatchObject({ input: words.prompt, attachment_ids: [attachment.id] });
  await page.reload();
  const message = page.locator(".user-message").filter({ hasText: words.prompt });
  await message.getByRole("button", { name: (zh ? "预览 " : "Preview ") + attachment.name, exact: true }).click();
  const saved = page.getByRole("dialog", { name: attachment.name, exact: true });
  await expect(saved).toContainText(words.user);
  await expect(saved).toContainText(words.ai);
  await expect(saved).not.toContainText(words.extra);
  await page.screenshot({ path: info.outputPath("handover-saved.png"), scale: "css" });
});

test("losing the only highlighted reply leaves other handover turns unselected", async ({ page, request }, info) => {
  const zh = info.project.name === "mobile";
  await mockVoice(page, zh, "gpt-realtime");
  const thread = await createThread(request, zh ? "夜班巡检" : "Night shift checks");
  await page.goto(`/studio?thread=${thread}`);
  const call = await openVoiceCall(page, zh);
  const user = zh ? "夜班几点巡检？" : "When is the night shift inspection?";
  const partial = zh ? "可能在九点" : "It may be at nine";
  await emitVoiceEvents(page,
    { type: "conversation.item.input_audio_transcription.completed", item_id: "time", transcript: user },
    { type: "response.created", response: { id: "schedule", status: "in_progress" } },
    { type: "output_audio_buffer.started", response_id: "schedule" },
    { type: "response.output_audio_transcript.delta", response_id: "schedule", item_id: "estimate", delta: partial });
  await call.getByRole("listitem").filter({ hasText: partial }).getByRole("button", { name: zh ? /标记.*重点/ : /Highlight turn/i }).click();
  await call.getByRole("button", { name: zh ? "打断回复" : "Interrupt reply", exact: true }).click();
  await call.getByRole("button", { name: zh ? "结束通话" : "End call", exact: true }).click();
  await expect(call.getByRole("checkbox")).toHaveCount(1);
  await expect(call.getByRole("checkbox")).not.toBeChecked();
  await expect(call).toContainText(user);
  await expect(call).not.toContainText(partial);
  await expect(call.getByRole("button", { name: zh ? "作为来源附件" : "Attach as a source" })).toBeDisabled();
});
