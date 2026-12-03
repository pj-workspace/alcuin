import { expect, test, type Page, type Route } from "@playwright/test";

async function setupStudio(page: Page, options: { transcribe?: (route: Route) => Promise<void>; acceptRun?: () => Promise<void> } = {}) {
  const timestamp = "2026-09-08T12:00:00Z";
  const thread = { id: "thr_voice", workspace_id: "ws_demo", agent_id: "agt_voice", agent_version_id: "av_voice", title: "Voice test", context: {}, created_at: timestamp };
  const secondThread = { ...thread, id: "thr_second", title: "Second conversation" };
  const agent = { id: thread.agent_id, workspace_id: thread.workspace_id, is_chat_default: true, slug: "voice", name: "Voice test", description: "", status: "published", current_version_id: thread.agent_version_id, published_version_id: thread.agent_version_id, version: 1, created_at: timestamp, updated_at: timestamp,
    definition: { schema_version: "1.0", identity: { name: "Voice test", description: "", icon: "A" }, instructions: "", model: { provider: "deepseek", model: "fixture" }, extensions: [], tools: [], knowledge: [], skills: [], rules: [], runtime: { adapter: "langgraph", max_steps: 10 }, policies: { mutating_tools: "ask", external_side_effects: "ask" }, context_policy: {}, output_schema: {}, starter_prompts: [] } };
  const run = { id: "run_voice", workspace_id: thread.workspace_id, thread_id: thread.id, agent_version_id: thread.agent_version_id, status: "completed", input: "A short answer", created_at: timestamp, completed_at: timestamp };
  const events = [{ id: "e1", sequence: 1, run_id: run.id, type: "message.delta", payload: { delta: "Here is the answer." }, timestamp }];
  const acceptedRuns: (typeof run)[] = [];
  const operations: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const wav = Buffer.alloc(46);
  wav.write("RIFF"); wav.writeUInt32LE(38, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(2, 40);
  await page.addInitScript(() => {
    localStorage.setItem("alcuin-locale", "en");
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      const context = new AudioContext();
      const output = context.createMediaStreamDestination();
      const source = context.createOscillator();
      source.connect(output);
      source.start();
      await context.resume();
      Object.assign(window, { voiceTestStream: output.stream, voiceTestContext: context });
      return output.stream;
    } });
  });
  await page.route("**/v1/**", async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" };
    const json = (value: unknown) => route.fulfill({ headers, json: value });
    if (req.method() === "OPTIONS") return route.fulfill({ headers, status: 204 });
    if (req.method() === "POST") operations.push(path + new URL(req.url()).search);
    if (path === "/v1/bootstrap") return json({ workspace: { id: thread.workspace_id, name: "Studio", created_at: timestamp }, agents: [agent], extensions: [], tools: [], knowledge_sources: [], threads: [thread, secondThread], runs: [run, ...acceptedRuns] });
    if (path === "/v1/providers") return json([{ id: "openai-compatible", configured: true, base_url: "https://api.openai.com/v1", default_model: "unused", protocol: "chat_completions", models: [], input_modalities: ["text"] }]);
    if (path === "/v1/threads/thr_voice/runs" && req.method() === "POST") {
      await options.acceptRun?.();
      const accepted = { ...run, id: "run_sent_" + acceptedRuns.length, input: req.postDataJSON().input };
      acceptedRuns.push(accepted);
      return json(accepted);
    }
    const accepted = acceptedRuns.find((item) => path.startsWith("/v1/runs/" + item.id + "/") || path === "/v1/runs/" + item.id);
    if (accepted && path.endsWith("/events")) {
      const event = { id: accepted.id + "_done", run_id: accepted.id, sequence: 1, type: "run.completed", payload: {}, timestamp };
      return route.fulfill({ headers, contentType: "text/event-stream", body: `data: ${JSON.stringify(event)}\n\n` });
    }
    if (accepted && path === "/v1/runs/" + accepted.id) return json({ ...accepted, events: [] });
    if (path === "/v1/threads/thr_voice") return json({ thread, messages: [], runs: [run, ...acceptedRuns] });
    if (path === "/v1/threads/thr_second") return json({ thread: secondThread, messages: [], runs: [] });
    if (path.endsWith("/configuration")) return json({
      thread_id: path.split("/")[3], workspace_id: thread.workspace_id, agent_version_id: thread.agent_version_id,
      revision: 1, active_skill_version_ids: [], manual_rule_version_ids: [], created_at: timestamp, updated_at: timestamp,
    });
    if (path === "/v1/runs/run_voice") return json({ ...run, events });
    if (path.endsWith("/context")) return route.fulfill({ status: 404, headers, json: {} });
    if (path === "/v1/media/transcriptions") {
      if (options.transcribe) return options.transcribe(route);
      const form = req.postDataBuffer()?.toString("latin1") ?? "";
      if (/filename="recording\.(webm|m4a|ogg)"/.test(form)) return json({ text: "Recorded speech.", model: "fixture" });
      expect(form).toContain('filename="sample.wav"');
      await gate;
      return json({ text: "Transcribed speech.", model: "fixture" });
    }
    if (path === "/v1/runs/run_voice/speech") {
      const paging = new URL(req.url()).search ? {} : { "X-Alcuin-Speech-Next": "1900" };
      return route.fulfill({ headers: { ...headers, "Access-Control-Expose-Headers": "X-Alcuin-Speech-Next", ...paging }, contentType: "audio/wav", body: wav });
    }
    if (path.endsWith("/artifacts") || path.endsWith("/citations")) return json([]);
    if (["/v1/skills", "/v1/rules", "/v1/tasks"].includes(path)) return json([]);
    return route.fulfill({ status: 404, headers, json: { detail: "Unknown voice fixture route" } });
  });
  await page.goto("/studio?thread=thr_voice");
  const draft = page.getByRole("textbox", { name: "Message input" });
  await expect(draft).toBeVisible();
  return { operations, acceptedRuns, wav, release, draft };
}

async function openVoice(page: Page) {
  await page.getByRole("button", { name: "Add content and tools" }).click();
  await page.getByRole("button", { name: "Record or transcribe audio" }).click();
}

async function switchThread(page: Page, name: string) {
  const thread = page.getByRole("button", { name, exact: true });
  if (!await thread.isVisible()) await page.getByRole("button", { name: "Toggle sidebar" }).first().click();
  await thread.click();
  await expect(page).toHaveURL(new RegExp("thread=" + (name === "Voice test" ? "thr_voice" : "thr_second")));
}

test("Studio transcribes a chosen source into the current editable draft and reads a completed answer", async ({ page }) => {
  const { operations, wav, release, draft } = await setupStudio(page);
  await page.getByRole("button", { name: "Add content and tools" }).click();
  await page.getByRole("button", { name: "Record or transcribe audio" }).click();
  const transcribe = page.getByRole("button", { name: "Transcribe to draft" });
  await expect(transcribe).toBeDisabled();
  await page.getByRole("button", { name: "Start recording" }).click();
  await page.waitForFunction(() => (window as Window & { voiceTestContext?: AudioContext }).voiceTestContext?.currentTime! > 0.4);
  await page.getByRole("button", { name: "Stop recording" }).click();
  await expect(page.getByText(/^recording\.(webm|m4a|ogg)$/)).toBeVisible();
  expect(await page.evaluate(() => (window as Window & { voiceTestStream: MediaStream }).voiceTestStream.getTracks().every((track) => track.readyState === "ended"))).toBeTruthy();
  expect(operations).toEqual([]);
  await transcribe.click();
  await expect(draft).toHaveValue("Recorded speech.");
  await page.getByRole("button", { name: "Add content and tools" }).click();
  await page.getByRole("button", { name: "Record or transcribe audio" }).click();
  await page.getByLabel("Choose audio file").setInputFiles({ name: "sample.wav", mimeType: "audio/wav", buffer: wav });
  await expect(page.getByText("sample.wav", { exact: true })).toBeVisible();
  expect(operations).toEqual(["/v1/media/transcriptions"]);
  await transcribe.click();
  await expect.poll(() => operations).toEqual(["/v1/media/transcriptions", "/v1/media/transcriptions"]);
  await draft.fill("New draft text.");
  release();
  await expect(draft).toHaveValue("New draft text.\n\nTranscribed speech.");
  await draft.fill("Edited before sending");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Read aloud" }).click();
  const player = page.getByLabel("Spoken answer");
  await expect(player).toHaveAttribute("src", /^blob:/);
  const first = await player.getAttribute("src");
  await page.getByRole("button", { name: "Read next segment" }).click();
  await expect(page.getByText("Segment 2", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Read previous segment" }).click();
  await expect(player).toHaveAttribute("src", first!);
  await page.getByRole("button", { name: "Read next segment" }).click();
  await expect(page.getByText("Segment 2", { exact: true })).toBeVisible();
  expect(operations).toEqual(["/v1/media/transcriptions", "/v1/media/transcriptions", "/v1/runs/run_voice/speech", "/v1/runs/run_voice/speech?start=1900"]);
});

test("Studio restores each conversation's text draft across navigation and reload", async ({ page }) => {
  const { draft, operations } = await setupStudio(page);
  await draft.fill("First conversation notes");
  await switchThread(page, "Second conversation");
  await expect(draft).toHaveValue("");
  await draft.fill("Second conversation notes");
  await switchThread(page, "Voice test");
  await expect(draft).toHaveValue("First conversation notes");
  await page.reload();
  await expect(draft).toHaveValue("First conversation notes");
  await switchThread(page, "Second conversation");
  await expect(draft).toHaveValue("Second conversation notes");
  await draft.fill("");
  const sidebar = page.locator("#workbench-sidebar");
  const first = sidebar.getByRole("button", { name: "Voice test", exact: true });
  if (!await first.isVisible()) await page.getByRole("button", { name: "Toggle sidebar", exact: true }).first().click();
  await expect(first).toHaveAccessibleDescription("Draft");
  await expect(first.locator('.sidebar-draft-marker[data-visible="true"]')).toBeVisible();
  const second = sidebar.getByRole("button", { name: "Second conversation", exact: true });
  await expect(second).toHaveAccessibleDescription("");
  await expect(second.locator('.sidebar-draft-marker[data-visible="true"]')).toHaveCount(0);
  expect(operations).toEqual([]);
});

test("Studio clears an accepted draft and preserves edits made before a later acceptance", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let submissions = 0;
  const { draft, acceptedRuns } = await setupStudio(page, { acceptRun: async () => {
    submissions++;
    if (submissions === 2) await gate;
  } });
  const send = page.getByRole("button", { name: "Send message" });
  await draft.fill("Send this first");
  await send.click();
  await expect(draft).toHaveValue("");
  await page.reload();
  await expect(draft).toHaveValue("");
  await draft.fill("Send this next");
  await send.click();
  await expect.poll(() => submissions).toBe(2);
  await draft.fill("New text composed during submission");
  release();
  await expect(send).toBeEnabled();
  await expect(draft).toHaveValue("New text composed during submission");
  await page.reload();
  await expect(draft).toHaveValue("New text composed during submission");
  expect(acceptedRuns.map((item) => item.input)).toEqual(["Send this first", "Send this next"]);
});

test("Studio keeps the selected audio private to its conversation and allows retry after a transcription error", async ({ page }) => {
  let attempts = 0;
  const { draft, operations, wav } = await setupStudio(page, { transcribe: async (route) => {
    attempts++;
    expect(route.request().postDataBuffer()?.toString("latin1")).toContain('filename="private.wav"');
    await route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      status: attempts === 1 ? 503 : 200,
      json: attempts === 1 ? { detail: "Transcription temporarily unavailable" } : { text: "Recovered transcript.", model: "fixture" },
    });
  } });
  await draft.fill("Original notes");
  await openVoice(page);
  await page.getByLabel("Choose audio file").setInputFiles({ name: "private.wav", mimeType: "audio/wav", buffer: wav });
  const clip = page.getByText("private.wav", { exact: true });
  await expect(clip).toBeVisible();
  await page.getByLabel("Choose audio file").setInputFiles({ name: "empty.wav", mimeType: "audio/wav", buffer: Buffer.alloc(0) });
  const panel = page.getByRole("region", { name: "Record or transcribe audio" });
  await expect(panel.getByRole("alert")).toContainText(/empty/i);
  await expect(clip).toBeVisible();
  await expect(panel.getByRole("link", { name: "Download audio" })).toHaveAttribute("download", "private.wav");
  await page.getByRole("button", { name: "Close voice panel" }).click();
  await openVoice(page);
  await expect(clip).toBeVisible();
  await switchThread(page, "Second conversation");
  await openVoice(page);
  await expect(clip).toHaveCount(0);
  const transcribe = page.getByRole("button", { name: "Transcribe to draft" });
  await expect(transcribe).toBeDisabled();
  await switchThread(page, "Voice test");
  await openVoice(page);
  await expect(clip).toBeVisible();
  await expect(draft).toHaveValue("Original notes");
  await expect(transcribe).toBeInViewport({ ratio: 1 });
  await transcribe.click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(draft).toHaveValue("Original notes");
  await expect(clip).toBeVisible();
  await draft.fill("Edited after failure");
  await transcribe.click();
  await expect(draft).toHaveValue("Edited after failure\n\nRecovered transcript.");
  expect(operations).toEqual(["/v1/media/transcriptions", "/v1/media/transcriptions"]);
});

for (const action of ["closing the panel", "switching threads"] as const) {
  test(`Studio saves an unfinished recording in its own conversation when ${action}`, async ({ page }) => {
    const { draft, operations } = await setupStudio(page);
    await openVoice(page);
    const panel = page.getByRole("region", { name: "Record or transcribe audio", exact: true });
    await panel.getByRole("button", { name: "Start recording", exact: true }).click();
    const save = panel.getByRole("button", { name: "Save recording and close", exact: true });
    await expect(save).toBeVisible();
    await page.waitForFunction(() => {
      const state = window as Window & { voiceTestContext: AudioContext; voiceTestStream: MediaStream };
      return state.voiceTestContext.currentTime > 0.5 && state.voiceTestStream.getAudioTracks()[0]?.readyState === "live";
    });

    if (action === "closing the panel") {
      await save.click();
      await expect(panel).toHaveCount(0);
    } else {
      await switchThread(page, "Second conversation");
    }
    await expect.poll(() => page.evaluate(() => {
      const { voiceTestStream } = window as Window & { voiceTestStream: MediaStream };
      return voiceTestStream.getAudioTracks().map((track) => track.readyState);
    })).toEqual(["ended"]);

    if (action === "closing the panel") await switchThread(page, "Second conversation");
    await openVoice(page);
    await expect(panel.getByLabel("Audio preview")).toHaveCount(0);
    await expect(panel.getByRole("link", { name: "Download audio" })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Transcribe to draft" })).toBeDisabled();
    await expect(draft).toHaveValue("");
    await switchThread(page, "Voice test");
    await openVoice(page);
    const preview = panel.getByLabel("Audio preview");
    await expect(preview).toHaveAttribute("src", /^blob:/);
    await preview.evaluate((element) => (element as HTMLAudioElement).play());
    await expect.poll(() => preview.evaluate((element) => (element as HTMLAudioElement).currentTime)).toBeGreaterThan(0);
    const download = panel.getByRole("link", { name: "Download audio" });
    await expect(download).toHaveAttribute("download", /^recording\.(webm|m4a|ogg)$/);
    await expect(download).toHaveAttribute("href", (await preview.getAttribute("src"))!);
    await expect(draft).toHaveValue("");
    expect(operations).toEqual([]);
  });
}
