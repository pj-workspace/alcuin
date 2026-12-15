import { expect, test } from "@playwright/test";
import type { Task } from "../../packages/contracts/src/platform";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

test("each step authorizes its own write and restores its decision from the work record", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const zh = info.project.name === "mobile";
  const goal = zh ? "处理两项事件变更" : "Review two incident changes";
  const titles = zh ? ["更新首次处理记录", "更新复核记录"] : ["Update incident after triage", "Update incident after review"];
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  const thread = await request.post(api + "/threads", { headers, data: { agent_id: "agt_operations", title: goal, context: {} } });
  expect(thread.ok()).toBe(true);
  const threadId: string = (await thread.json()).id;
  const created = await request.post(api + "/threads/" + threadId + "/tasks", {
    headers, data: { goal, steps: titles.map(title => ({ title, description: zh ? "将事件状态更新为监控中。" : "Update the incident to monitoring." })) },
  });
  expect(created.ok()).toBe(true);
  const task = await created.json() as Task;
  const taskUrl = api + "/tasks/" + task.id;
  const started = await request.post(taskUrl + "/commands", { headers, data: {
    command: "start", expected_revision: task.revision, idempotency_key: "start",
  } });
  expect(started.ok()).toBe(true);
  async function readTask(): Promise<Task> {
    const response = await request.get(taskUrl, { headers, maxRetries: 1 });
    expect(response.ok()).toBe(true);
    return response.json();
  }
  async function capture(name: string) {
    const path = info.outputPath(name + ".png");
    await page.screenshot({ path, scale: "css", animations: "disabled" });
    await info.attach(name, { path, contentType: "image/png" });
  }
  const canvas = page.locator(".task-canvas");
  const decided = [];
  for (const [index, decision] of (["approved", "denied"] as const).entries()) {
    const step = task.plan.steps[index];
    await expect.poll(async () => (await readTask()).approvals?.find(item => item.step_id === step.id)?.state, { timeout: 25_000 }).toBe("pending");
    const pending = await readTask();
    const action = pending.approvals!.find(item => item.step_id === step.id)!;
    expect(pending.current_step_id).toBe(step.id);
    expect(pending.plan.steps[index].attempts).toHaveLength(1);
    expect(action.run_id).toBe(pending.plan.steps[index].attempts[0].run_id);
    decided.push(action);
    const card = canvas.locator(`.action-confirmation[data-approval-id="${action.id}"]`);
    if (index === 0) {
      await page.goto("/studio?thread=" + threadId);
      const summary = page.locator(".task-inline-summary:visible");
      await expect(summary).toContainText(titles[index]);
      await summary.click();
      await expect(card).toBeVisible();
      await page.reload();
      await summary.click();
      await canvas.getByRole("tab", { name: zh ? /证据/ : /Evidence/ }).click();
      await canvas.getByRole("button", { name: zh ? "查看待审核操作" : "Review action", exact: true }).press("Enter");
    } else {
      await page.goto("/runs");
      const record = page.locator(`.activity-record[data-run-id="${action.run_id}"]`);
      await expect(record).toContainText(titles[index]);
      await record.click();
      const link = page.locator(`.activity-requests a[href*="approval=${action.id}"]`);
      const href = new URL((await link.getAttribute("href"))!, page.url());
      expect(href.pathname).toBe("/studio");
      expect(Object.fromEntries(href.searchParams)).toMatchObject({ thread: threadId, run: action.run_id, approval: action.id, task: task.id });
      await link.press("Enter");
      await expect(card.getByRole("status")).toBeFocused();
      await page.reload();
    }
    await expect(card.getByRole("status")).toBeFocused();
    await expect(card.getByRole("status")).toBeInViewport();
    await expect(card.locator(".action-fields")).toContainText("INC-104");
    await expect(card.locator(".action-fields")).toContainText("monitoring");
    await expect(page.locator(".action-confirmation-form:visible")).toHaveCount(1);
    const allow = card.getByRole("button", { name: zh ? "仅允许这一次" : "Allow once", exact: true });
    const deny = card.getByRole("button", { name: zh ? "不允许" : "Do not allow", exact: true });
    if (index === 0) {
      await expect(allow).toBeInViewport({ ratio: 0.95 });
      await expect(deny).toBeInViewport({ ratio: 0.95 });
      await expect(canvas.getByRole("heading", { name: goal, exact: true })).toBeInViewport();
      await expect(card.locator(".action-fields dd").first()).toBeInViewport();
      await capture("task-pending-write");
    }
    const review = card.getByRole("button", { name: zh ? "核对请求" : "Review request" });
    await review.click();
    const sheet = page.getByRole("dialog", { name: zh ? "核对请求" : "Review request" });
    await expect(sheet).toContainText(goal);
    await expect(sheet).toContainText(titles[index]);
    await expect(sheet).not.toContainText(titles[1 - index]);
    await expect(sheet).toContainText(zh ? "工单编号" : "Ticket ID");
    await expect(sheet.locator("[data-stage=request] time")).toHaveAttribute("datetime", action.requested_at!);
    await expect(sheet.locator("[data-stage=decision]")).toHaveCount(0);
    await sheet.getByRole("button", { name: zh ? "返回确认" : "Back to confirmation" }).click();
    await expect(review).toBeFocused();
    const note = decision === "approved"
      ? (zh ? "已核实首次处理记录。" : "Triage verified.")
      : (zh ? "请等待事件负责人确认。" : "Wait for the incident owner.");
    await card.getByRole("button", { name: zh ? "添加原因" : "Add a reason", exact: true }).click();
    await card.getByRole("textbox").fill(note);
    if (index === 0) {
      await canvas.getByRole("tab", { name: zh ? /证据/ : /Evidence/ }).click();
      await canvas.getByRole("button", { name: zh ? "查看待审核操作" : "Review action", exact: true }).press("Enter");
      await expect(card.getByRole("textbox")).toHaveValue(note);
    }
    await card.getByRole("button", { name: zh ? "收起原因" : "Hide reason", exact: true }).click();
    await expect(card.getByRole("button", { name: zh ? "编辑原因" : "Edit reason", exact: true })).toHaveAttribute("aria-expanded", "false");
    await expect(card.getByRole("textbox")).toBeHidden();
    const submit = decision === "approved" ? allow : deny;
    await submit.scrollIntoViewIfNeeded();
    await expect(submit).toBeInViewport();
    const result = page.waitForResponse(r => r.request().method() === "POST"
      && new URL(r.url()).pathname === `/v1/runs/${action.run_id}/approvals/${action.id}`);
    await submit.press("Enter");
    expect((await result).ok()).toBe(true);
    const expectedState = decision === "approved" ? "succeeded" : "denied";
    await expect.poll(async () => (await readTask()).approvals?.find(item => item.id === action.id)?.state).toBe(expectedState);
    const saved = (await readTask()).approvals!.find(item => item.id === action.id);
    expect(saved).toMatchObject({ decision, note, step_id: step.id, run_id: action.run_id });
    if (index === 0) {
      await expect.poll(async () => (await readTask()).approvals?.some(item => item.step_id === task.plan.steps[1].id && item.state === "pending")).toBe(true);
      const originalStep = canvas.locator(".task-step-row button").filter({ hasText: titles[0] });
      await originalStep.click();
      await expect(card).toHaveAttribute("data-state", "succeeded");
      await expect(card.locator("blockquote")).toContainText(note);
      await expect(card.getByRole("textbox")).toHaveCount(0);
      await expect(originalStep).toBeFocused();
      await expect(canvas.locator(".action-confirmation-form")).toHaveCount(0);
    }
    const run = await request.get(api + "/runs/" + action.run_id, { headers });
    expect(run.ok()).toBe(true);
    const events = (await run.json()).events as Array<{ type: string; payload: Record<string, unknown> }>;
    const writes = events.filter(event => event.type === "tool.completed" && event.payload.tool === "ops.update_ticket");
    expect(writes).toHaveLength(1);
    expect(writes[0].payload.status).toBe(expectedState);
    if (index === 0) expect(writes[0].payload.result).toMatchObject({ ticket_id: "INC-104", updated: true });
    else expect(writes[0].payload.result).toBeUndefined();
  }
  expect(decided[0].id).not.toBe(decided[1].id);
  await expect.poll(async () => (await readTask()).status, { timeout: 25_000 }).toBe("completed");
  const done = await readTask();
  expect(done.approvals).toHaveLength(2);
  const newer = await request.post(api + "/threads/" + threadId + "/tasks", {
    headers, data: { goal: zh ? "准备交接摘要" : "Prepare the handover", steps: [{ title: zh ? "汇总记录" : "Summarize the records" }] },
  });
  expect(newer.ok()).toBe(true);
  const followUp = await newer.json() as Task;
  expect(followUp.thread_id).toBe(threadId);
  expect(followUp.id).not.toBe(task.id);
  for (const [index, action] of decided.entries()) {
    await page.goto("/runs");
    await page.locator(`.activity-record[data-run-id="${action.run_id}"]`).click();
    const link = page.locator(`.activity-timeline a[href*="approval=${action.id}"]`).first();
    const href = new URL((await link.getAttribute("href"))!, page.url());
    expect(Object.fromEntries(href.searchParams)).toMatchObject({ thread: threadId, task: task.id, run: action.run_id, approval: action.id });
    await link.press("Enter");
    await expect(canvas.getByRole("heading", { name: goal, exact: true })).toBeVisible();
    await expect(canvas.locator(".task-step-row.selected")).toContainText(titles[index]);
    const receipt = canvas.locator(`.action-confirmation[data-approval-id="${action.id}"]`);
    await expect(receipt.getByRole("status")).toBeFocused();
    await expect(receipt.getByRole("status")).toBeInViewport();
    await expect(receipt).toHaveAttribute("data-state", index === 0 ? "succeeded" : "denied");
    await expect(receipt.locator("blockquote")).toContainText(done.approvals!.find(item => item.id === action.id)!.note!);
    await expect(receipt.getByRole("textbox")).toHaveCount(0);
    const history = receipt.getByRole("button", { name: zh ? "操作记录" : "Action history" });
    await history.click();
    const recordSheet = page.getByRole("dialog", { name: zh ? "操作记录" : "Action history" });
    const item = done.approvals!.find(candidate => candidate.id === action.id)!;
    await expect(recordSheet).toContainText(goal);
    await expect(recordSheet).toContainText(titles[index]);
    await expect(recordSheet.locator("[data-stage=decision] time")).toHaveAttribute("datetime", item.decided_at!);
    if (index === 0) {
      await expect(recordSheet.locator("[data-outcome=succeeded] time")).toHaveAttribute("datetime", item.completed_at!);
    } else {
      await expect(recordSheet.locator("[data-stage=outcome]")).toHaveCount(0);
      expect(item.completed_at).toBeNull();
    }
    await page.screenshot({ path: info.outputPath("task-history-" + index + ".png"), scale: "css", animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(history).toBeFocused();
    if (index === 1) await capture("task-declined-write");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});
