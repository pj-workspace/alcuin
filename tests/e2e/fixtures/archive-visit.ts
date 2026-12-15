import { expect, type APIRequestContext, type Page } from "@playwright/test";
import type { Task } from "../../../packages/contracts/src/platform";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

export async function openVisit(request: APIRequestContext, page: Page, zh: boolean, guidance?: string) {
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
