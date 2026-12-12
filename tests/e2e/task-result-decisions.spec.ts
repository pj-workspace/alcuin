import { expect, test } from "@playwright/test";
import type { Task } from "../../packages/contracts/src/platform";

test("reviews saved answers and decisions and returns from the matching step replies without resubmitting", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const zh = info.project.name === "mobile";
  const api = "http://localhost:8100/v1";
  const headers = { "X-Alcuin-Workspace": "ws_demo" };
  const goal = zh ? "准备事件交接报告" : "Prepare an incident handover";
  const answer = zh ? "仅限值班负责人。" : "Duty leads only.";
  const changes = [
    { title: zh ? "更新首次处理记录" : "Update the triage record",
      decision: "approved", note: zh ? "已核实处理记录。" : "Triage verified." },
    { title: zh ? "更新复核记录" : "Update the review record",
      decision: "denied", note: zh ? "等待负责人确认。" : "Wait for the owner." },
  ] as const;
  async function post(path: string, data: unknown) {
    const response = await request.post(api + path, { headers, data });
    expect(response.ok()).toBe(true);
    return response.json();
  }
  const thread = await post("/threads", { agent_id: "agt_operations", title: goal, context: {} });
  const task: Task = await post(`/threads/${thread.id}/tasks`, {
    goal, steps: [
      { title: zh ? "确认读者" : "Identify the reader",
        description: zh ? "先问我报告给谁看" : "Ask my audience before drafting." },
      ...changes.map(({ title }) => ({ title, description: zh ? "将事件状态更新为监控中。" : "Update the incident to monitoring." })),
    ],
  });
  async function read(): Promise<Task> {
    const response = await request.get(`${api}/tasks/${task.id}`, { headers });
    expect(response.ok()).toBe(true);
    return response.json();
  }
  await post(`/tasks/${task.id}/commands`, {
    command: "start", expected_revision: task.revision, idempotency_key: "start",
  });
  await expect.poll(async () => (await read()).status, { timeout: 15_000 }).toBe("waiting_for_user");
  const input = (await read()).clarifications?.[0];
  if (!input) throw new Error("Missing question for the first step");
  expect(input.step_id).toBe(task.plan.steps[0].id);
  await post(`/runs/${input.run_id}/inputs/${input.id}`, { answer });
  for (const [index, { decision, note }] of changes.entries()) {
    const step = task.plan.steps[index + 1];
    const approval = async () => (await read()).approvals?.find(item => item.step_id === step.id);
    await expect.poll(async () => (await approval())?.state, { timeout: 20_000 }).toBe("pending");
    const action = await approval();
    if (!action) throw new Error("Missing approval for " + step.title);
    await post(`/runs/${action.run_id}/approvals/${action.id}`, { decision, note });
  }
  await expect.poll(async () => (await read()).status, { timeout: 25_000 }).toBe("completed");
  const done = await read();
  expect(done.clarifications?.[0]).toMatchObject({ id: input.id, status: "answered", answer });
  expect(done.approvals).toHaveLength(2);

  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "light" : "dark");
  }, zh);
  if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/studio?thread=${thread.id}`);
  const open = page.getByRole("button", { name: zh ? "查看任务结果" : "View task result", exact: true });
  const mutations: string[] = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (path.startsWith("/v1/") && !["GET", "HEAD", "OPTIONS"].includes(req.method())) {
      mutations.push(req.method() + " " + path);
    }
  });
  if (zh) await open.tap();
  else await open.press("Enter");
  const canvas = page.locator(`.task-canvas[data-task-id="${task.id}"]:visible`);
  const summary = canvas.locator("[data-result-decisions]");
  const disclosure = summary.getByRole("button", { name: zh ? /我的回答与决定/ : /Your answers and decisions/ });
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await expect(summary.getByText(answer)).toHaveCount(0);
  await disclosure.click();
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  const row = (index: number) => summary.locator(`[data-decision-step="${done.plan.steps[index].id}"]`);
  await expect(summary.locator("[data-decision-step]")).toHaveCount(3);
  const question = row(0).locator(`[data-result-input="${input.id}"]`);
  await expect(question).toBeVisible();
  await expect(question).toContainText(input.question);
  await expect(question).toContainText(answer);
  for (const [index, { decision, note }] of changes.entries()) {
    const action = done.approvals?.find(item => item.step_id === done.plan.steps[index + 1].id);
    if (!action) throw new Error("Missing saved decision");
    expect(action).toMatchObject({ decision, note, state: decision === "approved" ? "succeeded" : "denied" });
    const receipt = row(index + 1).locator(`[data-result-approval="${action.id}"]`);
    await expect(receipt).toBeVisible();
    await expect(receipt).toHaveAttribute("data-decision", decision);
    await expect(receipt).toContainText(note);
    await expect(receipt.locator('[data-outcome="succeeded"]')).toHaveCount(decision === "approved" ? 1 : 0);
    await expect(receipt.locator("dl")).toBeHidden();
  }
  await canvas.evaluate(async element => {
    await document.fonts.ready;
    await Promise.allSettled(element.getAnimations({ subtree: true })
      .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
      .map(animation => animation.finished));
  });
  expect(await summary.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const path = info.outputPath("task-result-decisions.png");
  await page.screenshot({ path, fullPage: true, animations: "disabled", scale: "css" });
  await info.attach("task-result-decisions", { path, contentType: "image/png" });

  const scope = row(1).getByRole("button", { name: zh ? /操作详情/ : /Action details/ });
  await scope.click();
  await expect(row(1).locator("dl")).toContainText("INC-104");
  await expect(row(1).locator("dl")).toContainText("monitoring");
  await expect(row(1).locator("dl")).toBeVisible();
  await expect(row(2).locator("dl")).toBeHidden();
  await expect(summary.getByRole("textbox")).toHaveCount(0);
  for (const index of [0, 2]) {
    const runId = done.plan.steps[index].attempts[0].run_id;
    expect(runId).toBeTruthy();
    const jump = row(index).locator("[data-view-step-reply]");
    await jump.scrollIntoViewIfNeeded();
    const startY = (await jump.boundingBox())!.y;
    if (zh) await jump.tap();
    else await jump.press("Enter");
    const reply = canvas.locator(`[data-step-reply="${runId}"]`);
    await expect(reply).toBeFocused();
    const back = reply.locator("[data-back-to-decision]");
    await expect(back).toBeInViewport({ ratio: 0.95 });
    if (zh) await back.tap();
    else if (index === 0) await reply.press("Escape");
    else await back.press("Enter");
    await expect(jump).toBeFocused();
    await expect(jump).toBeInViewport();
    await expect.poll(async () => Math.abs((await jump.boundingBox())!.y - startY)).toBeLessThan(2);
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await expect(scope).toHaveAttribute("aria-expanded", "true");
  }
  await row(2).locator("[data-view-step-reply]").press("Escape");
  await expect(disclosure).toBeFocused();
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  await expect(summary.getByRole("button")).toHaveCount(1);
  expect(mutations).toEqual([]);

  // A draft excerpt reopens just its own step, even when other steps also have decisions.
  const reply = canvas.locator(`[data-step-reply="${input.run_id}"]`);
  await reply.locator("[data-reply-quote-trigger]").click();
  const picker = page.getByRole("dialog", { name: zh ? "引用回复片段" : "Quote a reply" });
  await picker.getByRole("button", { name: zh ? "添加引用" : "Add quote", exact: true }).click();
  const draft = page.locator("section[data-draft-key]");
  await draft.locator("summary").click();
  await draft.getByRole("button", { name: zh ? "查看这一步" : "View step", exact: true }).click();
  const reader = page.locator("[data-task-quote-reader]");
  const records = reader.locator("[data-result-decisions]");
  await records.getByRole("button", { name: zh ? /问答记录/ : /Your questions and answers/ }).click();
  await expect(records.locator("[data-decision-step]")).toHaveCount(1);
  await expect(records.locator(`[data-result-input="${input.id}"]`)).toContainText(answer);
  await expect(records.locator("[data-result-approval]")).toHaveCount(0);
  await reader.getByRole("button", { name: zh ? "返回引用" : "Back to quote", exact: true }).click();
  await expect(draft.locator("blockquote")).toBeVisible();
  expect((await read()).revision).toBe(done.revision);
});
