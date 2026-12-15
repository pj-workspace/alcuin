import { randomUUID } from "node:crypto";
import { expect, test as base, type APIRequestContext, type Locator, type Page, type Response } from "@playwright/test";

const api = "http://localhost:8100";
const headers = { "X-Alcuin-Workspace": "ws_demo" };
type Run = { id: string; thread_id: string; status: string; events: { type: string; payload: { delta?: string } }[] };
type Thread = { runs: Run[]; messages: { role: string; parts: { type: string; text?: string }[] }[] };
type StreamingChat = { run: Run; input: Locator; zh: boolean; partial: string; releaseGate: () => Promise<void> };

async function read<T>(request: APIRequestContext, path: string): Promise<T> {
  const response = await request.get(api + path, { headers });
  expect(response.ok()).toBe(true);
  return response.json();
}

function output(run: Run) {
  return run.events.filter(event => event.type === "message.delta").map(event => event.payload.delta).join("");
}

function createdRun(response: Response) {
  return response.request().method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(new URL(response.url()).pathname);
}

function stopAndSend(page: Page, zh: boolean) {
  return page.getByRole("button", { name: zh ? "停止并发送" : "Stop and send", exact: true });
}

const test = base.extend<{ chat: StreamingChat }>({
  chat: async ({ page, request, isMobile }, use) => {
    const zh = isMobile;
    await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
    await page.goto("/studio?thread=new");
    const input = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
    const gate = randomUUID();
    const releaseGate = async () => {
      const response = await request.post(`http://127.0.0.1:9412/_test/provider-gates/${gate}/release`);
      expect(response.ok()).toBe(true);
    };
    try {
      const created = page.waitForResponse(createdRun);
      await input.fill(`Search incidents and summarize [continuation-gate:${gate}]`);
      await input.press("Enter");
      const response = await created;
      expect(response.status()).toBe(202);
      const run: Run = await response.json();
      const current = () => read<Run>(request, `/v1/runs/${run.id}`);
      await expect.poll(async () => output(await current()), { timeout: 15_000 }).toContain("I reviewed");
      const snapshot = await current();
      expect(snapshot.status).toBe("running");
      const partial = output(snapshot);
      await expect(page.locator(".assistant-output")).toContainText(partial);
      await use({ run, input, zh, partial, releaseGate });
    } finally {
      await releaseGate();
    }
  },
});

test.setTimeout(60_000);

test("explicit stop and send starts one follow-up after cancellation and keeps both turns on reload", async ({ page, request, chat }, testInfo) => {
  const { run, input, zh, partial } = chat;
  const followup = zh ? "只列出需要今天处理的记录。" : "List only the records that need attention today.";
  const thread = () => read<Thread>(request, `/v1/threads/${run.thread_id}`);
  const statusesAtSubmission: string[] = [];
  await page.route(`**/v1/threads/${run.thread_id}/runs`, async route => {
    if (route.request().method() === "POST") {
      const previous = await read<Run>(request, `/v1/runs/${run.id}`);
      statusesAtSubmission.push(previous.status);
    }
    await route.continue();
  });
  await input.fill(followup);
  await input.press("Enter");
  await expect(input).toHaveValue(followup);
  const action = stopAndSend(page, zh);
  await expect(action).toBeEnabled();
  expect((await thread()).runs).toHaveLength(1);
  expect((await read<Run>(request, `/v1/runs/${run.id}`)).status).toBe("running");
  await expect(action).toBeInViewport();
  const composer = page.locator(".studio-composer");
  if (zh) {
    const phone = page.viewportSize()!;
    for (const width of [320, phone.width]) {
      await page.setViewportSize({ ...phone, width });
      await expect(action).toBeInViewport();
      expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await composer.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
  }
  await testInfo.attach("interrupt-choice", { body: await composer.screenshot({ animations: "disabled" }), contentType: "image/png" });
  const created = page.waitForResponse(createdRun);
  await action.click();
  const response = await created;
  expect(response.status()).toBe(202);
  expect(response.request().postDataJSON().followup_to_run_id).toBe(run.id);
  const next: Run = await response.json();
  expect(next.thread_id).toBe(run.thread_id);
  expect(next.id).not.toBe(run.id);
  const nextRun = () => read<Run>(request, `/v1/runs/${next.id}`);
  await expect.poll(async () => output(await nextRun()), { timeout: 15_000 }).toContain("I reviewed");
  await chat.releaseGate();
  await expect.poll(async () => (await nextRun()).status).toBe("completed");
  expect(statusesAtSubmission).toEqual(["cancelled"]);
  const history = await thread();
  expect(history.runs).toHaveLength(2);
  const users = history.messages.filter(message => message.role === "user");
  expect(users).toHaveLength(2);
  expect(users[1].parts).toContainEqual({ type: "text", text: followup });
  expect(output(await read<Run>(request, `/v1/runs/${run.id}`))).toBe(partial);
  await page.reload();
  await expect(page.locator(".assistant-output")).toHaveCount(2);
  await expect(page.locator(".assistant-output").first()).toContainText(partial);
  await expect(page.locator(".run-stop-receipt")).toHaveCount(1);
  await expect(input).toHaveValue("");
  await checkFollowupNavigation(page, chat, next);
});

async function checkFollowupNavigation(page: Page, { run, partial, zh }: StreamingChat, next: Run) {
  const source = page.locator(`[data-run-id="${next.id}"] [data-followup-to-run="${run.id}"]`);
  await expect(source).toHaveAccessibleName(zh ? "查看上一条回复" : "View previous reply");
  await source.click();
  const previous = page.locator(`[data-run-id="${run.id}"] .assistant-output`);
  await expect(previous).toBeInViewport();
  await expect(previous).toContainText(partial);
  await expect(page).toHaveURL(new RegExp(`thread=${run.thread_id}`));
  await page.getByRole("link", { name: zh ? "返回提问" : "Back to question", exact: true }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("run") === next.id && url.searchParams.get("speaker") === "user");
  await expect(source).toBeInViewport();
}

function sendAfterReply(page: Page, zh: boolean) {
  return page.getByRole("button", { name: zh ? "回复后发送" : "Send after reply", exact: true });
}

function cancelAutoSend(page: Page, zh: boolean) {
  return page.getByRole("button", { name: zh ? "取消自动发送" : "Cancel auto-send", exact: true });
}

function trackSubmissions(page: Page) {
  const submitted: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(new URL(req.url()).pathname)) submitted.push(req.url());
  });
  return submitted;
}

test("send after reply waits for natural completion and links exactly one follow-up across reload", async ({ page, request, chat }, testInfo) => {
  const { run, input, zh, partial } = chat;
  const draft = zh ? "只列出今天需要处理的记录。" : "List only the records that need attention today.";
  const submitted = trackSubmissions(page);
  const current = () => read<Run>(request, `/v1/runs/${run.id}`);
  const statuses: string[] = [];
  await page.route(`**/v1/threads/${run.thread_id}/runs`, async route => {
    if (route.request().method() === "POST") statuses.push((await current()).status);
    await route.continue();
  });
  const composer = page.locator(".studio-composer");
  const capture = async (action: Locator, state: string) => {
    await expect(action).toBeEnabled();
    await expect(action).toBeInViewport();
    if (zh) {
      expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await composer.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
    await composer.screenshot({ path: testInfo.outputPath(`after-reply-${state}.png`), animations: "disabled" });
  };
  if (zh) await page.setViewportSize({ ...page.viewportSize()!, width: 320 });
  await input.fill(draft);
  await input.press("Enter");
  await expect(input).toHaveValue(draft);
  await capture(sendAfterReply(page, zh), "before");
  await sendAfterReply(page, zh).click();
  await expect(input).toBeEditable();
  await expect(input).toHaveValue(draft);
  await expect(cancelAutoSend(page, zh)).toHaveAccessibleDescription(zh ? /本条回复完成后自动发送/ : /Will send when this reply finishes/);
  const clock = composer.locator('[data-queued="true"] [role="status"] svg');
  const pulsing = () => clock.evaluate(node => node.getAnimations().some(
    animation => animation.playState === "running" && animation.effect?.getTiming().iterations === Infinity));
  const reduced = await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  await expect.poll(pulsing).toBe(!reduced);
  await page.emulateMedia({ reducedMotion: reduced ? "no-preference" : "reduce" });
  await expect.poll(pulsing).toBe(reduced);
  await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
  await capture(cancelAutoSend(page, zh), "pending");
  expect(submitted).toEqual([]);
  expect((await current()).status).toBe("running");

  const created = page.waitForResponse(createdRun);
  await chat.releaseGate();
  const response = await created;
  expect(response.status()).toBe(202);
  expect(response.request().postDataJSON()).toMatchObject({
    input: draft, followup_to_run_id: run.id, followup_delivery: "after_reply",
  });
  expect(statuses).toEqual(["completed"]);
  const previous = await current();
  expect(previous.events.some(event => event.type.startsWith("run.cancel"))).toBe(false);
  expect(output(previous).length).toBeGreaterThan(partial.length);
  const next: Run = await response.json();
  expect(next.thread_id).toBe(run.thread_id);
  const nextRun = () => read<Run>(request, `/v1/runs/${next.id}`);
  await expect.poll(async () => output(await nextRun()), { timeout: 15_000 }).toContain("I reviewed");
  await chat.releaseGate();
  await expect.poll(async () => (await nextRun()).status).toBe("completed");
  await expect(input).toHaveValue("");
  await expect(page.locator(`[data-run-id="${next.id}"] [data-followup-to-run="${run.id}"]`)).toBeVisible();
  await page.reload();
  await expect(page.locator(".assistant-output")).toHaveCount(2);
  await expect(page.locator(".run-stop-receipt")).toHaveCount(0);
  await expect(input).toHaveValue("");
  await expect(page.locator(`[data-run-id="${next.id}"] .user-message`)).toContainText(zh ? "已在回复结束后发送" : "Sent after reply");
  await checkFollowupNavigation(page, chat, next);
  expect(submitted).toHaveLength(1);
  const history = await read<Thread>(request, `/v1/threads/${run.thread_id}`);
  expect(history.runs).toHaveLength(2);
  const users = history.messages.filter(message => message.role === "user");
  expect(users).toHaveLength(2);
  expect(users[1].parts).toContainEqual({ type: "text", text: draft });
  expect(users[1].parts.filter(part => part.type === "followup")).toEqual([
    { type: "followup", run_id: run.id, delivery: "after_reply" },
  ]);
});

for (const change of ["cancel auto-send", "Escape", "edit and restore", "stop generation", "reload"] as const) {
  test(`send after reply keeps the draft unsent on ${change}`, async ({ page, request, chat }) => {
    const { run, input, zh } = chat;
    const draft = zh ? "稍后再发送这条消息。" : "Keep this message for later.";
    const submitted = trackSubmissions(page);
    await input.fill(draft);
    await sendAfterReply(page, zh).click();
    await expect(cancelAutoSend(page, zh)).toBeEnabled();
    if (change === "stop generation") {
      await page.getByRole("button", { name: zh ? "停止生成" : "Stop generation", exact: true }).click();
      await expect(page.locator(".run-stop-receipt")).toBeVisible();
    } else {
      if (change === "cancel auto-send") await cancelAutoSend(page, zh).click();
      if (change === "Escape") {
        await page.keyboard.press("Escape");
        await expect(input).toBeFocused();
      }
      if (change === "edit and restore") {
        await input.fill(draft + "...");
        await expect(sendAfterReply(page, zh)).toBeEnabled();
        await input.fill(draft);
      }
      if (change === "reload") await page.reload();
      await expect(sendAfterReply(page, zh)).toBeEnabled();
      await expect(input).toHaveValue(draft);
      await chat.releaseGate();
    }
    await expect(page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true })).toBeEnabled();
    await expect(input).toHaveValue(draft);
    expect((await read<Run>(request, `/v1/runs/${run.id}`)).status).toBe(change === "stop generation" ? "cancelled" : "completed");
    expect((await read<Thread>(request, `/v1/threads/${run.thread_id}`)).runs).toHaveLength(1);
    expect(submitted).toEqual([]);
  });
}

// Delay delivery of one stream while the actual server and fixture produce its events.
async function holdStream(page: Page) {
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/v1/runs/*/events*", async route => {
    await paused;
    await route.continue();
  }, { times: 1 });
  return release;
}

test("automatic follow-ups append below a short reply without pinning it off screen", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "zh"));
  await page.goto("/studio?thread=new");
  const input = page.getByRole("textbox", { name: "消息输入", exact: true });
  const release = await holdStream(page);
  try {
    await input.fill("请帮我看看这份开放安排。阅读室周五下午两点开放。");
    await input.press("Enter");
    await expect(input).toHaveValue("");
    await input.fill("请帮我看看这份开放安排。另一个阅览室也在周五下午两点开放。");
    await sendAfterReply(page, true).click({ timeout: 6000 });
  } finally { release(); }
  await expect(page.locator(".assistant-output")).toHaveCount(2);
  await expect(page.locator(".turn-stream-spacer")).toHaveCSS("height", "0px");
  await expect(page.locator(".assistant-output").first()).toBeInViewport();
  await expect(page.locator(".assistant-output").last()).toBeInViewport();
});

test("sending automatically preserves a deliberate reading position until Back to latest", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=new");
  const input = page.getByRole("textbox", { name: "Message input", exact: true });
  await input.fill("Plan a Saturday visit to the City Archives. Meet at the south gate.");
  await input.press("Enter");
  await expect(page.locator(".assistant-output")).toBeVisible();
  const release = await holdStream(page);
  const history = page.locator(".conversation-scroll");
  try {
    await input.fill("Please review the reading room schedule. The reading room opens at 2 pm on Friday.");
    await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeEnabled();
    await input.press("Enter");
    await expect(input).toHaveValue("");
    await input.fill("Check the dates.");
    await sendAfterReply(page, false).click({ timeout: 6000 });
    await history.press("Home");
    await expect.poll(() => history.evaluate(node => node.scrollTop)).toBeLessThan(2);
    await expect(page.getByRole("button", { name: "Back to latest" })).toBeVisible();
  } finally { release(); }
  const link = page.locator("[data-followup-to-run]");
  await expect(page.locator(".assistant-output")).toHaveCount(3);
  await expect(link).not.toBeInViewport();
  expect(await history.evaluate(node => node.scrollTop)).toBeLessThan(2);
  await page.getByRole("button", { name: "Back to latest" }).click();
  await expect(link).toBeInViewport();
});

for (const kind of ["question", "approval"] as const) {
  test(`send after reply is cancelled by a new ${kind}, even after responding`, async ({ page, request, isMobile }) => {
    const zh = isMobile;
    await page.addInitScript(lang => localStorage.setItem("alcuin-locale", lang), zh ? "zh" : "en");
    await page.goto("/studio?thread=new");
    const input = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
    const release = await holdStream(page);
    const question = kind === "question";
    const draft = zh ? "用一段话概括最后的结论。" : "Summarize the final conclusion in one paragraph.";
    const response = page.waitForResponse(createdRun);
    await input.fill(question ? "Ask my audience before preparing a report" : "Update this incident to monitoring");
    await input.press("Enter");
    const run: Run = await (await response).json();
    const submitted = trackSubmissions(page);
    try {
      await expect(input).toHaveValue("");
      await input.fill(draft);
      await sendAfterReply(page, zh).click({ timeout: 6500 });
      await expect(cancelAutoSend(page, zh)).toBeEnabled();
    } finally { release(); }
    const decision = question ? (zh ? "跳过，由 AI 继续" : "Skip and let AI continue")
      : (zh ? "不允许" : "Do not allow");
    const action = page.getByRole("button", { name: decision, exact: true });
    await expect(action).toBeEnabled();
    await expect(cancelAutoSend(page, zh)).toHaveCount(0);
    await expect(input).toHaveValue(draft);
    await action.click();
    await expect.poll(async () => (await read<Run>(request, `/v1/runs/${run.id}`)).status).toBe("completed");
    await expect(page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true })).toBeEnabled();
    await expect(input).toHaveValue(draft);
    expect(submitted).toEqual([]);
  });
}

test("plain Stop preserves an unsent follow-up in the composer", async ({ page, request, chat }) => {
  const { run, input, zh } = chat;
  const draft = zh ? "这个草稿先保留。" : "Keep this as my unsent draft.";
  await input.fill(draft);
  await expect(stopAndSend(page, zh)).toBeVisible();
  await page.getByRole("button", { name: zh ? "停止生成" : "Stop generation", exact: true }).click();
  await expect(page.locator(".run-stop-receipt")).toBeVisible();
  await expect(input).toHaveValue(draft);
  await expect.poll(async () => (await read<Run>(request, `/v1/runs/${run.id}`)).status).toBe("cancelled");
  expect((await read<Thread>(request, `/v1/threads/${run.thread_id}`)).runs).toHaveLength(1);
});

test("editing the draft while cancellation is in flight leaves the revision unsent", async ({ page, request, chat }) => {
  const { run, input, zh } = chat;
  let resume!: () => void;
  const paused = new Promise<void>(resolve => { resume = resolve; });
  await page.route(`**/v1/runs/${run.id}/cancel`, async route => {
    await paused;
    await route.continue();
  });
  const revised = zh ? "等一下，我还要补充。" : "Wait, I have another detail to add.";
  try {
    await input.fill(zh ? "概括这些记录。" : "Summarize the records.");
    const cancellation = page.waitForRequest(req => req.url().endsWith(`/v1/runs/${run.id}/cancel`) && req.method() === "POST");
    await stopAndSend(page, zh).click();
    await cancellation;
    await input.fill(revised);
  } finally {
    resume();
  }
  await expect(page.locator(".run-stop-receipt")).toBeVisible();
  await expect(input).toHaveValue(revised);
  expect((await read<Thread>(request, `/v1/threads/${run.thread_id}`)).runs).toHaveLength(1);
});

async function selectThread(page: Page, id: string, zh: boolean) {
  const row = page.locator(`#workbench-sidebar [data-thread-id="${id}"] .thread-row`);
  if (!await row.isVisible()) {
    await page.getByRole("button", { name: zh ? "切换侧栏" : "Toggle sidebar", exact: true }).first().click();
  }
  await row.click();
  await expect(page).toHaveURL(new RegExp(`thread=${id}`));
}

async function prepareOtherThread(page: Page, request: APIRequestContext, chat: StreamingChat) {
  const otherResponse = await request.post(`${api}/v1/threads`, {
    headers, data: { agent_id: "agt_operations", title: `Other conversation ${randomUUID()}`, context: {} },
  });
  expect(otherResponse.status()).toBe(201);
  const other: { id: string } = await otherResponse.json();
  // Refresh the sidebar once so the destination exists before the interaction.
  await page.reload();
  await expect(page.locator(".assistant-output")).toContainText(chat.partial);
  return other;
}

test("send after reply disarms on switching threads, even when returning before completion", async ({ page, request, chat }) => {
  const { run, input, zh } = chat;
  const other = await prepareOtherThread(page, request, chat);
  const draft = zh ? "只在此会话保留。" : "Keep this in the first conversation.";
  const submitted = trackSubmissions(page);
  await input.fill(draft);
  await sendAfterReply(page, zh).click();
  await expect(cancelAutoSend(page, zh)).toBeEnabled();
  await selectThread(page, other.id, zh);
  await expect(input).toHaveValue("");
  await selectThread(page, run.thread_id, zh);
  await expect(input).toHaveValue(draft);
  await expect(sendAfterReply(page, zh)).toBeEnabled();
  await chat.releaseGate();
  await expect(page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true })).toBeEnabled();
  await expect(input).toHaveValue(draft);
  expect((await read<Run>(request, `/v1/runs/${run.id}`)).status).toBe("completed");
  expect((await read<Thread>(request, `/v1/threads/${run.thread_id}`)).runs).toHaveLength(1);
  expect((await read<Thread>(request, `/v1/threads/${other.id}`)).runs).toHaveLength(0);
  expect(submitted).toEqual([]);
});

test("switching threads before the cancellation response preserves each thread's own draft", async ({ page, request, chat }) => {
  const { run, input, zh } = chat;
  const other = await prepareOtherThread(page, request, chat);
  const firstDraft = zh ? "为当前会话保留这个草稿。" : "Keep this draft for the current conversation.";
  const secondDraft = zh ? "另一条会话的笔记。" : "Notes for the other conversation.";
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const submitted = trackSubmissions(page);
  let forwarded = false;
  await page.route(`**/v1/runs/${run.id}/cancel`, async route => {
    const response = await route.fetch();
    forwarded = response.ok();
    await held;
    await route.fulfill({ response });
  });
  try {
    await input.fill(firstDraft);
    await stopAndSend(page, zh).click();
    await expect.poll(() => forwarded).toBe(true);
    await selectThread(page, other.id, zh);
    await expect(input).toHaveValue("");
    await input.fill(secondDraft);
  } finally {
    release();
  }
  await expect.poll(async () => (await read<Run>(request, `/v1/runs/${run.id}`)).status).toBe("cancelled");
  await expect(input).toHaveValue(secondDraft);
  await selectThread(page, run.thread_id, zh);
  await expect(input).toHaveValue(firstDraft);
  await expect(page.locator(".run-stop-receipt")).toBeVisible();
  await selectThread(page, other.id, zh);
  await expect(input).toHaveValue(secondDraft);
  expect((await read<Thread>(request, `/v1/threads/${run.thread_id}`)).runs).toHaveLength(1);
  expect((await read<Thread>(request, `/v1/threads/${other.id}`)).runs).toHaveLength(0);
  expect(submitted).toEqual([]);
});

test("a lost cancellation response keeps the draft unsent even after the server stops the run", async ({ page, request, chat }) => {
  const { run, input, zh } = chat;
  const draft = zh ? "保留这条消息供我确认。" : "Keep this message for my confirmation.";
  const cancel = `/v1/runs/${run.id}/cancel`;
  await page.route(`**${cancel}`, async route => {
    const accepted = await route.fetch();
    expect(accepted.ok()).toBe(true);
    await route.abort("failed");
  });
  const failed = page.waitForEvent("requestfailed", req => req.method() === "POST" && req.url().endsWith(cancel));
  await input.fill(draft);
  await stopAndSend(page, zh).click();
  await failed;
  await expect.poll(async () => (await read<Run>(request, `/v1/runs/${run.id}`)).status).toBe("cancelled");
  await expect(page.locator(".run-stop-receipt")).toBeVisible();
  await expect(input).toHaveValue(draft);
  await page.reload();
  await expect(page.locator(".run-stop-receipt")).toBeVisible();
  await expect(input).toHaveValue(draft);
  expect((await read<Thread>(request, `/v1/threads/${run.thread_id}`)).runs).toHaveLength(1);
});

test("a lost auto-send response reads the accepted turn back without posting again", async ({ page, request, chat }) => {
  const { run, input, zh } = chat;
  const draft = zh ? "先列出最紧急的一项。" : "Start with just the most urgent one.";
  const submitted = trackSubmissions(page);
  await page.route(`**/v1/threads/${run.thread_id}/runs`, async route => {
    if (route.request().method() !== "POST") return route.continue();
    const accepted = await route.fetch();
    expect(accepted.status()).toBe(202);
    await route.abort("failed");
  });
  await input.fill(draft);
  await sendAfterReply(page, zh).click();
  await chat.releaseGate();
  await expect(page.getByText(zh ? /没有收到发送确认/ : /No send confirmation/)).toBeVisible();
  await expect(page.locator(`[data-followup-to-run="${run.id}"]`)).toHaveCount(1);
  await expect(input).toHaveValue(draft);
  const history = await read<Thread>(request, `/v1/threads/${run.thread_id}`);
  expect(history.runs).toHaveLength(2);
  const followup = history.runs.find(item => item.id !== run.id)!;
  const readReply = () => read<Run>(request, `/v1/runs/${followup.id}`);
  await expect.poll(async () => output(await readReply()), { timeout: 15_000 }).toContain("I reviewed");
  await chat.releaseGate();
  await expect.poll(async () => (await readReply()).status).toBe("completed");
  await expect(page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true })).toBeEnabled();
  expect(submitted).toHaveLength(1);
  await expect(cancelAutoSend(page, zh)).toHaveCount(0);
});

test.describe("concurrent thread updates", () => {
  for (const afterReply of [false, true]) {
    const title = "a competing run wins the race and the rejected follow-up remains a draft";
    test(afterReply ? `send after reply: ${title}` : title, async ({ page, request, chat }) => {
      const { run, input, zh } = chat;
      const path = `/v1/threads/${run.thread_id}/runs`;
      const draft = "Show me only the latest change.";
      const competingMessage = "Summarize the records from the other tab.";
      const submitted = trackSubmissions(page);
      let resume!: () => void;
      const held = new Promise<void>(resolve => { resume = resolve; });
      await page.route(`**${path}`, async route => {
        if (route.request().method() === "POST") await held;
        await route.continue();
      });
      const outgoing = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith(path));
      await input.fill(draft);
      if (afterReply) {
        await sendAfterReply(page, zh).click();
        await chat.releaseGate();
      } else {
        await stopAndSend(page, zh).click();
      }
      let competing: Run;
      const rejected = page.waitForResponse(createdRun);
      try {
        const payload = (await outgoing).postDataJSON();
        expect(payload.followup_to_run_id).toBe(run.id);
        if (afterReply) expect(payload.followup_delivery).toBe("after_reply");
        expect((await read<Run>(request, `/v1/runs/${run.id}`)).status).toBe(afterReply ? "completed" : "cancelled");
        const accepted = await request.post(api + path, { headers, data: { input: competingMessage } });
        expect(accepted.status()).toBe(202);
        competing = await accepted.json();
      } finally {
        resume();
      }
      expect((await rejected).status()).toBe(409);
      const winner = page.locator(`[data-run-id="${competing.id}"] .user-message`);
      await expect(winner).toContainText(competingMessage);
      await expect(input).toHaveValue(draft);
      const history = await read<Thread>(request, `/v1/threads/${run.thread_id}`);
      expect(history.runs.map(item => item.id).sort()).toEqual([run.id, competing.id].sort());
      const users = history.messages.filter(message => message.role === "user");
      expect(users).toHaveLength(2);
      const parts = users.flatMap(message => message.parts);
      expect(parts.filter(part => part.type === "followup")).toEqual([]);
      expect(parts).not.toContainEqual({ type: "text", text: draft });
      expect(parts).toContainEqual({ type: "text", text: competingMessage });
      await expect.poll(async () => output(await read<Run>(request, `/v1/runs/${competing.id}`)), { timeout: 15_000 }).toContain("I reviewed");
      await chat.releaseGate();
      await expect.poll(async () => (await read<Run>(request, `/v1/runs/${competing.id}`)).status).toBe("completed");
      await expect(page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true })).toBeEnabled();
      await expect(input).toHaveValue(draft);
      expect(submitted).toHaveLength(1);
    });
  }
});

test("returning to a delivered draft before acknowledgement cannot submit it twice", async ({ page, request, chat }) => {
  const { run, input, zh } = chat;
  const other = await prepareOtherThread(page, request, chat);
  const draft = zh ? "请帮我看看这份开放安排。阅读室周五下午两点开放。"
    : "Please review the reading room schedule. The reading room opens at 2 pm on Friday.";
  let acknowledge!: () => void;
  const delayed = new Promise<void>(resolve => { acknowledge = resolve; });
  let accepted!: (id: string) => void;
  const sent = new Promise<string>(resolve => { accepted = resolve; });
  const submitted = trackSubmissions(page);
  const send = page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true });
  await page.route(`**/v1/threads/${run.thread_id}/runs`, async route => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    accepted((await response.json()).id);
    await delayed;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await input.fill(draft);
    await sendAfterReply(page, zh).click();
    await chat.releaseGate();
    const nextId = await sent;
    await expect.poll(async () => (await read<Run>(request, `/v1/runs/${nextId}`)).status).toBe("completed");
    await selectThread(page, other.id, zh);
    await expect(input).toHaveValue("");
    await input.fill(draft);
    await expect(send).toBeEnabled();
    await selectThread(page, run.thread_id, zh);
    await expect(page.locator(`[data-run-id="${nextId}"] [data-followup-to-run]`)).toBeVisible();
    await expect(input).toHaveValue(draft);
    await expect(send).toBeDisabled({ timeout: 1500 });
    await input.press("Enter");
    await input.fill(draft + " …");
    await expect(send).toBeEnabled();
  } finally { acknowledge(); }
  await expect(input).toHaveValue(draft + " …");
  await selectThread(page, other.id, zh);
  await expect(input).toHaveValue(draft);
  expect(submitted).toHaveLength(1);
  expect((await read<Thread>(request, `/v1/threads/${run.thread_id}`)).runs).toHaveLength(2);
});
