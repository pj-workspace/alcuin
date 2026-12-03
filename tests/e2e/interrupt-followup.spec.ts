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
});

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

test("switching threads before the cancellation response preserves each thread's own draft", async ({ page, request, chat }) => {
  const { run, input, zh } = chat;
  const otherResponse = await request.post(`${api}/v1/threads`, {
    headers, data: { agent_id: "agt_operations", title: `Other conversation ${randomUUID()}`, context: {} },
  });
  expect(otherResponse.status()).toBe(201);
  const other: { id: string } = await otherResponse.json();
  // Refresh the sidebar once so the destination exists before the interaction.
  await page.reload();
  await expect(page.locator(".assistant-output")).toContainText(chat.partial);
  const firstDraft = zh ? "为当前会话保留这个草稿。" : "Keep this draft for the current conversation.";
  const secondDraft = zh ? "另一条会话的笔记。" : "Notes for the other conversation.";
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const submitted: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(new URL(req.url()).pathname)) submitted.push(req.url());
  });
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

test.describe("concurrent thread updates", () => {
  test.skip(({ isMobile }) => isMobile, "Desktop multi-tab scenario");

  test("a competing run wins the race and the rejected follow-up remains a draft", async ({ page, request, chat }) => {
    const { run, input } = chat;
    const path = `/v1/threads/${run.thread_id}/runs`;
    const draft = "Show me only the latest change.";
    const competingMessage = "Summarize the records from the other tab.";
    let resume!: () => void;
    const held = new Promise<void>(resolve => { resume = resolve; });
    await page.route(`**${path}`, async route => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    });
    const outgoing = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith(path));
    await input.fill(draft);
    await stopAndSend(page, false).click();
    let competing: Run;
    const rejected = page.waitForResponse(createdRun);
    try {
      expect((await outgoing).postDataJSON().followup_to_run_id).toBe(run.id);
      expect((await read<Run>(request, `/v1/runs/${run.id}`)).status).toBe("cancelled");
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
    await expect(input).toHaveValue(draft);
  });
});
