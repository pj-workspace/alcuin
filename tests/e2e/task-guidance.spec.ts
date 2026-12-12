import { expect, test } from "@playwright/test";
import type { Task } from "../../packages/contracts/src/platform";

test("guidance can be withdrawn before dispatch and traced to the step that used it", async ({ page, request }, info) => {
  test.setTimeout(75_000);
  const zh = info.project.name === "mobile";
  const api = "http://localhost:8100/v1";
  const headers = { "X-Alcuin-Workspace": "ws_demo" };
  const goal = zh ? "准备项目交接简报" : "Prepare a project handover";
  const title = zh ? "起草交接简报" : "Draft the handover";
  const threadResponse = await request.post(`${api}/threads`, {
    headers, data: { agent_id: "agt_operations", title: goal, context: {} },
  });
  expect(threadResponse.ok()).toBe(true);
  const thread = await threadResponse.json();
  const created = await request.post(`${api}/threads/${thread.id}/tasks`, {
    headers, data: { goal, steps: [
      { title: zh ? "确认读者" : "Confirm the audience",
        description: zh ? "先问我报告给谁看" : "Ask my audience before drafting." },
      { title, description: zh ? "总结项目进度。" : "Summarize progress." },
    ] },
  });
  expect(created.ok()).toBe(true);
  const initial = await created.json() as Task;
  const url = `${api}/tasks/${initial.id}`;
  async function read(): Promise<Task> {
    const response = await request.get(url, { headers });
    expect(response.ok()).toBe(true);
    return response.json();
  }
  const started = await request.post(url + "/commands", { headers, data: {
    command: "start", idempotency_key: "start", expected_revision: initial.revision,
  } });
  expect(started.ok()).toBe(true);
  await expect.poll(async () => (await read()).status, { timeout: 15_000 }).toBe("waiting_for_user");
  const waiting = await read();
  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "light" : "dark");
  }, zh);
  if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/studio?thread=${thread.id}`);
  const input = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
  const summary = page.locator("[data-guidance-summary]");
  const panel = page.locator("[data-guidance-history]");
  const canvas = page.locator(".task-canvas");
  const first = zh ? "附上全部会议记录。" : "Include the full meeting notes.";
  const second = zh ? "请控制在一页内，列出负责人和下一步行动。" : "Keep it to one page with owners and next steps.";
  async function send(text: string) {
    await input.fill(text);
    await page.getByRole("button", { name: zh ? "引导当前任务" : "Guide current Task", exact: true }).click();
    await expect(input).toHaveValue("");
    await expect(input).toBeVisible();
  }
  await send(first);
  await expect(summary).toContainText(zh ? "1 条等待处理" : "1 queued");
  await send(second);
  await expect(summary).toContainText(zh ? "2 条等待处理" : "2 queued");
  const draft = zh ? "只给内部团队。" : "Internal readers only.";
  await input.fill(draft);
  await expect(summary).toBeInViewport({ ratio: 0.98 });
  expect(await summary.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("composer.png"), animations: "disabled", scale: "css" });
  await summary.click();
  await expect(panel.locator("h3")).toBeFocused();
  const rows = panel.getByRole("listitem");
  await expect(rows).toHaveCount(2);
  if (zh) {
    expect(await rows.first().evaluate(element => getComputedStyle(element).animationName)).toBe("none");
  }
  const undo = zh ? "撤回" : "Withdraw";
  if (zh) expect((await rows.first().getByRole("button").boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await rows.filter({ hasText: first }).getByRole("button", { name: undo, exact: true }).click();
  await expect(rows.first()).toContainText(zh ? "已撤回" : "Withdrawn");
  await expect(panel.getByRole("button", { name: undo, exact: true })).toHaveCount(1);
  const revised = await read();
  expect(revised.interventions?.map(item => item.status)).toEqual(["rejected", "pending"]);
  expect(revised.interventions?.[0].reason).toBe("withdrawn");
  expect(revised.clarifications).toEqual(waiting.clarifications);
  expect(revised.plan.steps[0].attempts).toEqual(waiting.plan.steps[0].attempts);
  await page.screenshot({ path: info.outputPath("queued.png"), animations: "disabled", scale: "css" });
  const restore = panel.getByRole("button", { name: zh ? "放回草稿" : "Add to draft", exact: true });
  await restore.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(draft + "\n\n" + first);
  await summary.click();
  await restore.click();
  await expect(input).toHaveValue(draft + "\n\n" + first);
  expect((await read()).revision).toBe(revised.revision);
  await input.fill("");
  await page.reload();
  await expect(summary).toContainText(zh ? "1 条等待处理" : "1 queued");
  await summary.click();
  await expect(rows.first()).toContainText(zh ? "已撤回" : "Withdrawn");
  await canvas.getByRole("button", { name: zh ? "回答步骤提问" : "Answer step question", exact: true }).click();
  await canvas.getByRole("button", { name: zh ? "跳过，由 AI 继续" : "Skip and let AI continue", exact: true }).click();
  await expect.poll(async () => (await read()).status, { timeout: 20_000 }).toBe("completed");
  const done = await read();
  const step = done.plan.steps[1];
  const attempt = step.attempts[0];
  expect(attempt.run_id).toBeTruthy();
  expect(done.interventions?.[1]).toMatchObject({
    status: "applied", target_step_id: step.id, target_attempt_id: attempt.id, target_run_id: attempt.run_id,
  });
  const messages = await request.get(`${api}/threads/${thread.id}/messages`, { headers });
  expect(messages.ok()).toBe(true);
  const instructions = (await messages.json()).flatMap((message: { parts: Array<{ type: string; text: string }> }) =>
    message.parts.filter(part => part.type === "task_instruction").map(part => part.text));
  expect(instructions).toHaveLength(2);
  expect(instructions[0]).not.toContain(second);
  expect(instructions.join(" ")).not.toContain(first);
  expect(instructions[1]).toContain(second);
  await canvas.getByRole("tab", { name: zh ? /证据/ : /Evidence/ }).click();
  const delivered = zh ? "已交给第 2 步" : "Sent to step 2";
  await expect(rows.last()).toContainText(delivered);
  // Returning to chat after resolving a restored question must unlock new messages.
  if (zh) await page.locator("#mobile-conversation-tab").click();
  await expect(page.locator("#studio-pending-request, .composer .stop-button")).toHaveCount(0);
  await input.fill(zh ? "继续聊聊" : "Continue the conversation");
  await expect(page.locator(".composer .send-button")).toBeEnabled();
  await input.fill("");
  await page.reload();
  await expect(summary).toContainText(delivered);
  await summary.click();
  await expect(rows).toHaveCount(2);
  await expect(panel.getByRole("button", { name: undo, exact: true })).toHaveCount(0);
  await expect(restore).toHaveCount(0);
  await expect(panel).toBeInViewport();
  await page.screenshot({ path: info.outputPath("history.png"), animations: "disabled", scale: "css" });
  await panel.getByRole("button", { name: title, exact: true }).click();
  const note = canvas.locator(`[data-task-step-id="${step.id}"] [data-guidance-id]`);
  await expect(note).toContainText(second);
  await expect(note).toBeFocused();
  await expect(note).toBeInViewport({ ratio: 0.95 });
  await expect(canvas.locator(".task-step-detail")).not.toContainText(first);
  await page.screenshot({ path: info.outputPath("receipt.png"), animations: "disabled", scale: "css" });
  await canvas.getByRole("tab", { name: zh ? /结果/ : /Result/ }).click();
  const result = canvas.locator(`.task-result [data-step-reply="${attempt.run_id}"]`);
  const notes = result.getByRole("button", { name: zh ? /这一步收到的补充/ : /Guidance for this step/ });
  await expect(notes).toHaveAttribute("aria-expanded", "false");
  await notes.click();
  await expect(result.locator(".task-result-notes p")).toHaveText(second);
  await expect(result).not.toContainText(first);
  await expect(result.getByRole("button", { name: zh ? "引用追问" : "Quote and ask", exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("result-guidance.png"), animations: "disabled", scale: "css" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
