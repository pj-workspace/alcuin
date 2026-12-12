import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { Task } from "../../packages/contracts/src/platform";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function openVisit(request: APIRequestContext, page: Page, zh: boolean, guidance?: string) {
  const goal = zh ? "安排周六市档案馆之行" : "Organize Saturday’s visit to the City Archives";
  const confirm = zh ? "确认通知对象" : "Confirm who to notify";
  const thread = await request.post(api + "/threads", {
    headers, data: { agent_id: "agt_operations", title: goal, context: {} },
  });
  expect(thread.ok()).toBe(true);
  const threadId: string = (await thread.json()).id;
  const created = await request.post(`${api}/threads/${threadId}/tasks`, {
    headers, data: { goal, steps: [
      { title: guidance ? confirm : zh ? "整理随身清单" : "Make a packing list" },
      { title: zh ? "核对开放时间" : "Check visiting hours",
        description: zh ? "从官网核实周六的开放时间。" : "Check Saturday’s opening time on the archive website." },
      { title: confirm },
    ] },
  });
  expect(created.ok()).toBe(true);
  const task = await created.json() as Task;
  const url = `${api}/tasks/${task.id}`;
  async function read(): Promise<Task> {
    const response = await request.get(url, { headers });
    expect(response.ok()).toBe(true);
    return response.json();
  }
  const start = await request.post(url + "/commands", {
    headers, data: { command: "start", expected_revision: task.revision, idempotency_key: "start" },
  });
  expect(start.ok()).toBe(true);
  await expect.poll(async () => (await read()).status, { timeout: 30_000 }).toBe("waiting_for_user");
  if (guidance) {
    // Ask twice so a past answer and the current question share a title but not a run.
    const early = await read();
    const input = early.clarifications?.find(item => item.status === "pending");
    if (!input || input.step_id !== early.plan.steps[0].id) throw new Error("Expected an initial question");
    const queued = await request.post(url + "/commands", { headers, data: {
      command: "steer", message: guidance, requested_step_id: early.plan.steps[1].id,
      expected_revision: early.revision, idempotency_key: "check-hours",
    } });
    expect(queued.ok()).toBe(true);
    const answered = await request.post(`${api}/runs/${input.run_id}/inputs/${input.id}`, {
      headers, data: { answer: zh ? "报名成员" : "Registered members" },
    });
    expect(answered.ok()).toBe(true);
    await expect.poll(async () => (await read()).clarifications?.find(item => item.status === "pending")?.step_id,
      { timeout: 25_000 }).toBe(early.plan.steps[2].id);
  }
  const waiting = await read();
  const [packing, hours, current] = waiting.plan.steps;
  const question = waiting.clarifications?.find(item => item.status === "pending");
  if (!question || question.step_id !== current.id) throw new Error("Expected the itinerary question in step three");
  expect([packing.status, hours.status]).toEqual(["completed", "completed"]);
  expect(hours.evidence.some(item => item.kind === "citation")).toBe(true);

  const replies: string[] = [];
  const decisions: string[] = [];
  const replyPath = (runId: string) => `/v1/threads/${threadId}/runs/${runId}/reply`;
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (req.method() === "GET" && path.endsWith("/reply")) replies.push(path);
    if (req.method() === "POST" && /\/(inputs\/[^/]+|approvals\/[^/]+|commands|runs)$/.test(path)) decisions.push(path);
  });
  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "dark" : "light");
  }, zh);
  if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/studio?thread=${threadId}`);
  await page.locator(".task-inline-summary:visible").click();
  const canvas = page.locator(`.task-canvas[data-task-id="${task.id}"]`);
  const card = canvas.locator(`[data-task-input-id="${question.id}"]`);
  await expect(card).toContainText(question.question);
  await expect(canvas.locator(".task-step-row.selected")).toHaveAttribute("data-step-status", "waiting_for_user");
  const previous = canvas.locator("[data-review-previous]");
  const reader = canvas.locator("[data-step-reader]");
  const back = reader.locator("[data-return-to-step]");
  const result = canvas.getByRole("tab", { name: zh ? "结果" : "Result", exact: true });
  const first = canvas.locator(`[data-review-step="${packing.id}"]`);
  return { read, waiting, question, replies, decisions, canvas, card, previous, reader, back, first, result,
    hoursPath: replyPath(hours.attempts[0].run_id!), packingPath: replyPath(packing.attempts[0].run_id!) };
}

test("checks a previous reply’s source and other steps without sending the itinerary draft", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const zh = info.project.name === "mobile";
  const { read, waiting, question, replies, decisions, canvas, card, previous, reader, back, first, result,
    hoursPath, packingPath } = await openVisit(request, page, zh);
  const draft = zh ? "通知报名成员，提醒大家九点五十分在南门集合。" :
    "Notify registered members and ask them to meet at the south gate at 9:50.";
  await card.getByRole("button", { name: zh ? "补充说明" : "Add details" }).click();
  const editor = card.getByRole("textbox");
  await editor.fill(draft);
  expect(replies).toEqual([]);
  await expect(previous).toBeInViewport();
  if (zh) await previous.tap();
  else await previous.press("Enter");
  const time = reader.locator(".markdown-artifact strong");
  await expect(time).toHaveText(zh ? "上午十点" : "10 am");
  expect(replies).toEqual([hoursPath]);
  await expect(back).toBeInViewport();
  await expect(card).toBeHidden();
  const marker = reader.locator(".citation-inline");
  await marker.click();
  const preview = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
  await expect(preview).toContainText(zh ? "这一步的引用位置" : "Cited in this step");
  await expect(preview).toContainText("The City Archives reading room opens at 10 am on Saturdays.");
  await page.screenshot({ path: info.outputPath("visiting-hours.png"), scale: "css", animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(marker).toBeFocused();
  await back.click();
  await expect(previous).toBeFocused();
  await expect(previous).toBeInViewport();
  await expect(editor).toHaveValue(draft);

  await result.click();
  await expect(first).toBeVisible();
  expect(replies).toEqual([hoursPath]);
  await first.click();
  await expect(reader.locator(".markdown-artifact li")).toHaveText(
    zh ? ["老街地图", "铅笔和笔记本"] : ["Old street map", "Pencil and notebook"]);
  expect(replies).toContain(packingPath);
  await expect(reader.locator(".citation-inline")).toHaveCount(0);
  await reader.locator("[data-review-next]").click();
  await expect(time).toHaveText(zh ? "上午十点" : "10 am");
  await back.click();
  await expect(first).toBeFocused();
  await expect(result).toHaveAttribute("aria-selected", "true");
  await canvas.getByRole("tab", { name: zh ? /计划/ : /Plan/ }).click();
  await expect(editor).toHaveValue(draft);
  await expect(canvas).toHaveAttribute("data-task-status", "waiting_for_user");
  expect((await read()).clarifications).toEqual(waiting.clarifications);
  expect(decisions).toEqual([]);

  await card.getByRole("button", { name: zh ? "回答并继续" : "Answer and continue", exact: true }).click();
  await expect.poll(async () => (await read()).status, { timeout: 25_000 }).toBe("completed");
  expect(decisions).toEqual([`/v1/runs/${question.run_id}/inputs/${question.id}`]);
  expect((await read()).clarifications).toEqual([
    expect.objectContaining({ id: question.id, status: "answered", answer: draft }),
  ]);
});

test("reads a delivered instruction’s reply while a later question still needs an answer", async ({ page, request }, info) => {
  test.setTimeout(75_000);
  const zh = info.project.name === "mobile";
  const note = zh ? "请核对周六阅览室的开放时间。" : "Check the reading room hours for Saturday.";
  const { canvas, card, replies, decisions, hoursPath, read, waiting } = await openVisit(request, page, zh, note);
  await canvas.getByRole("tab", { name: zh ? /证据/ : /Evidence/ }).click();
  const link = canvas.locator("[data-guidance-reply]");
  await link.click();
  const original = canvas.locator("[data-guidance-reader]");
  await expect(original.locator(".task-result-notes p")).toHaveText(note);
  await expect(original.locator(".markdown-artifact strong")).toHaveText(zh ? "上午十点" : "10 am");
  expect(replies).toEqual([hoursPath]);
  await page.keyboard.press("Escape");
  await expect(link).toBeFocused();
  await canvas.getByRole("button", { name: zh ? "回答步骤提问" : "Answer step question", exact: true }).click();
  await expect(card).toBeVisible();
  expect((await read()).clarifications).toEqual(waiting.clarifications);
  expect(decisions).toEqual([]);
});

test("rejects a reply from the wrong run and retries without confirming a suggested answer", async ({ page, request }, info) => {
  test.setTimeout(85_000);
  const zh = info.project.name === "mobile";
  const { read, waiting, card, previous, reader, back, replies, decisions, hoursPath, packingPath,
    canvas, first, result } = await openVisit(request, page, zh);
  const choice = card.getByRole("radio", { name: zh ? "报名成员" : "Registered members", exact: true });
  await choice.check();
  await expect(choice).toBeChecked();
  // Replace just the first read with a real reply belonging to a different run in this thread.
  await page.route("**" + hoursPath, async route => {
    const response = await route.fetch({ url: new URL(packingPath, route.request().url()).href });
    expect(response.ok()).toBe(true);
    await route.fulfill({ response });
  }, { times: 1 });
  await previous.click();
  const retry = reader.getByRole("button", { name: zh ? "重试加载全文" : "Retry full reply" });
  await expect(retry).toBeVisible();
  await expect(reader).not.toContainText(zh ? "老街地图" : "Old street map");
  await retry.click();
  await expect(retry).toBeHidden();
  await expect(reader.locator(".markdown-artifact strong")).toHaveText(zh ? "上午十点" : "10 am");
  expect(replies).toEqual([hoursPath, hoursPath]);
  await back.click();
  await expect(choice).toBeChecked();
  expect(decisions).toEqual([]);
  const pending = await read();
  expect(pending.clarifications).toEqual(waiting.clarifications);

  const cancel = await request.post(`${api}/tasks/${pending.id}/commands`, {
    headers, data: { command: "cancel", expected_revision: pending.revision, idempotency_key: "cancel" },
  });
  expect(cancel.ok()).toBe(true);
  await expect(canvas).toHaveAttribute("data-task-status", "cancelled", { timeout: 15_000 });
  await result.click();
  await first.click();
  await expect(reader.locator(".markdown-artifact li")).toHaveCount(2);
  await back.click();
  await expect(first).toBeFocused();
  await expect(card).toBeHidden();
  expect(decisions).toEqual([]);
  await page.reload();
  await page.getByRole("button", { name: zh ? "查看已完成的步骤" : "View completed steps", exact: true }).click();
  await expect(result).toHaveAttribute("aria-selected", "true");
  await expect(canvas.locator("[data-step-results] > h3")).toBeFocused();
  await expect(first).toBeVisible();
});

test("a completed reply becomes readable from the live stream while a later step is still running", async ({ page, request }) => {
  test.setTimeout(60_000);
  const gate = crypto.randomUUID();
  const goal = "Organize Saturday’s visit to the City Archives";
  const thread = await request.post(api + "/threads", {
    headers, data: { agent_id: "agt_operations", title: goal, context: {} },
  });
  expect(thread.ok()).toBe(true);
  const threadId: string = (await thread.json()).id;
  const created = await request.post(`${api}/threads/${threadId}/tasks`, {
    headers, data: { goal, steps: [
      { title: "Make a packing list" },
      { title: "Check visiting hours", description: `Check Saturday’s hours. [continuation-gate:${gate}]` },
    ] },
  });
  expect(created.ok()).toBe(true);
  const task = await created.json() as Task;
  const url = `${api}/tasks/${task.id}`;
  const [first] = task.plan.steps;
  const canvas = page.locator(`.task-canvas[data-task-id="${task.id}"]`);
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto(`/studio?thread=${threadId}`);
  await page.locator(".task-inline-summary:visible").click();
  await canvas.getByRole("tab", { name: "Result", exact: true }).click();
  await expect(canvas.locator("[data-review-step]")).toHaveCount(0);
  let refreshes = 0;
  page.on("request", req => { if (req.url() === url && req.method() === "GET") refreshes++; });
  const trigger = canvas.locator(`[data-review-step="${first.id}"]`);
  const reader = canvas.locator("[data-step-reader]");
  try {
    // Start outside the page so only the event stream can supply the completed attempt.
    const start = await request.post(url + "/commands", {
      headers, data: { command: "start", expected_revision: task.revision, idempotency_key: "start" },
    });
    expect(start.ok()).toBe(true);
    await expect(trigger).toBeVisible({ timeout: 15_000 });
    await trigger.click();
    await expect(reader.locator(".markdown-artifact li")).toHaveText(["Old street map", "Pencil and notebook"]);
    await expect(canvas).toHaveAttribute("data-task-status", "running");
    expect(refreshes).toBe(0);
  } finally {
    await request.post(`http://localhost:9412/_test/provider-gates/${gate}/release`);
  }
  await expect(canvas).toHaveAttribute("data-task-status", "completed", { timeout: 15_000 });
  await expect(reader.locator(".markdown-artifact li")).toHaveText(["Old street map", "Pencil and notebook"]);
  await expect(reader).not.toContainText("10 am");
  await page.keyboard.press("Escape");
  await expect(reader).toBeHidden();
  await expect(canvas.locator(".task-result > header h3")).toBeFocused();
  await expect(canvas.locator(".task-result")).toContainText("10 am");
});
