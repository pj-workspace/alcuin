import { expect, test } from "@playwright/test";
import type { Task } from "../../packages/contracts/src/platform";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

test("reading an earlier reply preserves the pending approval draft and remains available after stopping", async ({ page, request }) => {
  test.setTimeout(75_000);
  const goal = "Review INC-104 and prepare a status change";
  const thread = await request.post(api + "/threads", {
    headers, data: { agent_id: "agt_operations", title: goal, context: {} },
  });
  expect(thread.ok()).toBe(true);
  const threadId: string = (await thread.json()).id;
  const created = await request.post(`${api}/threads/${threadId}/tasks`, {
    headers, data: { goal, steps: [
      { title: "Check the incident", description: "Review the latest metrics for INC-104." },
      { title: "Update the incident", description: "Update INC-104 to monitoring." },
    ] },
  });
  expect(created.ok()).toBe(true);
  const task = await created.json() as Task;
  const taskUrl = `${api}/tasks/${task.id}`;
  async function readTask(): Promise<Task> {
    const response = await request.get(taskUrl, { headers, maxRetries: 1 });
    expect(response.ok()).toBe(true);
    return response.json();
  }
  const started = await request.post(taskUrl + "/commands", {
    headers, data: { command: "start", expected_revision: task.revision, idempotency_key: "start" },
  });
  expect(started.ok()).toBe(true);
  await expect.poll(async () => (await readTask()).status, { timeout: 25_000 }).toBe("waiting_for_approval");
  const pending = await readTask();
  const [previous, current] = pending.plan.steps;
  expect(previous.status).toBe("completed");
  expect(pending.current_step_id).toBe(current.id);
  expect(pending.approvals).toEqual([expect.objectContaining({ step_id: current.id, state: "pending" })]);
  const [action] = pending.approvals!;
  const decisions: string[] = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (req.method() === "POST" && path.endsWith(`/approvals/${action.id}`)) decisions.push(path);
  });

  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto(`/studio?thread=${threadId}`);
  await page.locator(".task-inline-summary:visible").click();
  const canvas = page.locator(`.task-canvas[data-task-id="${task.id}"]`);
  const detail = canvas.locator(`.task-step-detail[data-task-step-id="${current.id}"]`);
  const card = detail.locator(`.action-confirmation[data-approval-id="${action.id}"]`);
  const note = "Check the latest latency before deciding.";
  await card.getByRole("button", { name: "Add a reason", exact: true }).click();
  await card.getByRole("textbox").fill(note);
  await detail.locator("[data-review-previous]").click();
  const reader = canvas.locator("[data-step-reader]");
  const reply = reader.locator(".markdown-artifact");
  const answer = "Checkout latency is recovering";
  await expect(reply).toContainText(answer);
  await expect(reader.locator("[data-reply-quote-trigger]")).toHaveCount(0);
  await expect(canvas.locator(".action-confirmation-form:visible")).toHaveCount(0);
  await reader.locator("[data-return-to-step]").click();
  await expect(reader).toBeHidden();
  await expect(card.getByRole("textbox")).toHaveValue(note);
  await expect(card.getByRole("button", { name: "Allow once", exact: true })).toBeEnabled();
  const returned = await readTask();
  expect(returned.status).toBe("waiting_for_approval");
  expect(returned.approvals).toEqual(pending.approvals);
  expect(decisions).toEqual([]);

  await canvas.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(canvas).toHaveAttribute("data-task-status", "cancelled", { timeout: 15_000 });
  const stopped = await readTask();
  expect(stopped.status).toBe("cancelled");
  expect(stopped.approvals).toEqual([expect.objectContaining({ id: action.id, state: "unavailable", decision: null })]);
  await canvas.getByRole("tab", { name: "Result", exact: true }).click();
  const review = canvas.locator(`[data-review-step="${previous.id}"]`);
  await expect(review).toBeVisible();
  await expect(canvas).not.toContainText("The final result will appear when the task completes.");
  await expect(canvas.locator(".task-result[data-completed]")).toHaveCount(0);
  await review.click();
  await expect(reply).toContainText(answer);
  await expect(canvas.locator(".action-confirmation-form:visible")).toHaveCount(0);
  expect(decisions).toEqual([]);
});
