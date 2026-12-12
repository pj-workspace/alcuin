import { expect, test, type Page, type TestInfo } from "@playwright/test";
import type { Task } from "../../packages/contracts/src/platform";

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(name + ".png");
  // Capture the settled interface after the transient panel entrance.
  await page.locator(".task-canvas").evaluate(async element => {
    await Promise.allSettled(element.getAnimations({ subtree: true })
      .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
      .map(animation => animation.finished));
  });
  await page.screenshot({ path, scale: "css", animations: "disabled" });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

test("a clarification resumes its original Task step and leaves one durable source", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const zh = testInfo.project.name === "mobile";
  const firstTitle = zh ? "确认读者" : "Identify the reader";
  const goal = zh ? "准备交接简报" : "Prepare a handover brief";
  const prompt = zh ? "这份报告主要写给谁看？" : "Who will read the report?";
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  // Fix only the proposed wording. Every Task, Run, input and evidence record uses the real API.
  await page.route("**/v1/threads/*/task-plan-proposals", route => route.fulfill({ json: {
    goal, model: "deepseek-v4-flash-vision-exp", reasoning_effort: "medium", steps: [
      { title: firstTitle, description: zh ? "先问我报告给谁看" : "Ask my audience before drafting." },
      { title: zh ? "撰写简报" : "Draft the brief", description: zh ? "撰写摘要。" : "Write a short summary." },
    ],
  } }));
  await page.goto("/studio?thread=new");
  await page.getByRole("button", { name: zh ? "添加内容与工具" : "Add content and tools" }).click();
  await page.getByRole("button", { name: zh ? "先做计划" : "Plan first", exact: true }).click();
  await page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true }).fill(goal);
  await page.getByRole("button", { name: zh ? "生成任务计划" : "Generate task plan", exact: true }).click();
  const created = page.waitForResponse(response =>
    response.request().method() === "POST" && /\/v1\/threads\/[^/]+\/tasks$/.test(response.url()));
  await page.getByRole("button", { name: zh ? "确认并执行" : "Confirm & run", exact: true }).click();
  const response = await created;
  expect(response.ok()).toBe(true);
  const task = await response.json() as Task;
  const [first, second] = task.plan.steps;
  const readTask = async (): Promise<Task> => {
    const detail = await page.request.get(new URL(`/v1/tasks/${task.id}`, response.url()).href, {
      headers: { "X-Alcuin-Workspace": task.workspace_id },
    });
    expect(detail.ok()).toBe(true);
    return detail.json();
  };
  await expect.poll(async () => (await readTask()).status).toBe("waiting_for_user");
  const waiting = await readTask();
  expect(waiting.current_step_id).toBe(first.id);
  expect(waiting.plan.steps[1].attempts).toHaveLength(0);
  expect(waiting.clarifications).toHaveLength(1);
  const input = waiting.clarifications?.[0];
  if (!input) throw new Error("Waiting step has no clarification");
  expect(input).toMatchObject({
    step_id: first.id, question: prompt, status: "pending",
    attempt_id: waiting.plan.steps[0].attempts[0].id, run_id: waiting.plan.steps[0].attempts[0].run_id,
  });

  const canvas = page.locator(".task-canvas");
  const card = canvas.getByRole("region", { name: zh ? "需要你补充一点信息" : "A question for you", exact: true });
  await expect(card).toContainText(prompt);
  const addDetails = card.getByRole("button", { name: zh ? "补充说明" : "Add details" });
  await expect(addDetails).toBeVisible();
  await expect(card.getByRole("textbox")).toHaveCount(0);
  await canvas.getByRole("tab", { name: zh ? /证据/ : /Evidence/ }).click();
  await canvas.getByRole("button", { name: zh ? "回答步骤提问" : "Answer step question", exact: true }).click();
  await expect(card.locator(".agent-question-prompt")).toBeFocused();
  await expect(addDetails).toBeInViewport();
  if (zh) await expect(card.getByRole("button", { name: "回答并继续", exact: true })).toBeInViewport({ ratio: 0.95 });
  await expect(canvas.getByRole("heading", { name: goal, exact: true })).toBeInViewport();
  await expect(canvas.locator(".task-question-step")).toHaveText(`${zh ? "第 1 步" : "Step 1"} · ${firstTitle}`);
  if (!zh) {
    await expect(page.locator(".task-conversation-start")).toContainText(goal);
    await expect(page.getByRole("heading", { name: /What would you like to do|今天想做点什么/ })).toHaveCount(0);
  }
  await capture(page, testInfo, "pending-task-clarification");
  const answer = "Management. Include ownership.";
  if (!zh) {
    await addDetails.click();
    await card.getByRole("textbox").fill(answer);
  }
  const submitted = page.waitForResponse(res => res.request().method() === "POST"
    && new URL(res.url()).pathname === `/v1/runs/${input.run_id}/inputs/${input.id}`);
  await card.getByRole("button", { name: zh ? "跳过，由 AI 继续" : "Answer and continue", exact: true }).click();
  expect((await submitted).ok()).toBe(true);
  await expect.poll(async () => (await readTask()).status, { timeout: 25_000 }).toBe("completed");
  await page.reload();
  if (zh) {
    await page.locator("#mobile-canvas-tab").click();
  } else {
    const openCanvas = page.getByRole("button", { name: "Open canvas", exact: true });
    await expect(openCanvas).toBeVisible();
    await openCanvas.click();
  }
  await expect(page.locator("#canvas-tab-task")).toBeVisible();
  await page.locator("#canvas-tab-task").click();
  const done = await readTask();
  expect(done.clarifications).toHaveLength(1);
  expect(done.clarifications?.[0]).toMatchObject({ id: input.id, status: zh ? "skipped" : "answered" });
  if (!zh) expect(done.clarifications?.[0]?.answer).toBe(answer);
  expect(done.plan.steps.map(step => [step.id, step.status, step.attempts.length])).toEqual([
    [first.id, "completed", 1], [second.id, "completed", 1],
  ]);
  expect(done.plan.steps[0].attempts[0]).toMatchObject({ id: input.attempt_id, run_id: input.run_id });
  expect(done.plan.steps[0].evidence.filter(item => item.resource_id === input.id)).toHaveLength(1);
  await expect(card).toHaveCount(0);
  await canvas.getByRole("tab", { name: zh ? /证据/ : /Evidence/ }).click();
  const source = canvas.locator(`[data-resource-id="${input.id}"]`);
  await expect(source).toHaveCount(1);
  await expect(source).toBeVisible();
  await capture(page, testInfo, "completed-task-evidence");
  await canvas.getByRole("tab", { name: zh ? "结果" : "Result", exact: true }).click();
  const history = canvas.locator("[data-result-decisions]");
  await history.getByRole("button", { name: zh ? /问答记录/ : /Your questions and answers/ }).click();
  const entry = history.locator(`[data-result-input="${input.id}"]`);
  await expect(entry).toContainText(prompt);
  await expect(entry).toContainText(zh ? "已跳过提问" : answer);
  if (zh) await expect(entry.locator("p")).toHaveCount(1);
  await canvas.getByRole("tab", { name: zh ? /证据/ : /Evidence/ }).click();
  // The most recently created Task would normally win thread hydration.
  const newer = await page.request.post(response.url(), {
    headers: { "X-Alcuin-Workspace": task.workspace_id },
    data: { goal: "A separate follow-up task", steps: [{ title: "Review outstanding items" }] },
  });
  expect(newer.ok()).toBe(true);
  expect((await newer.json()).id).not.toBe(task.id);
  await page.goto("/runs");
  const workRecord = page.locator(`.activity-record[data-run-id="${input.run_id}"]`);
  await expect(workRecord).toContainText(firstTitle);
  await workRecord.click();
  const link = page.locator(".activity-timeline").getByRole("link", {
    name: zh ? "查看跳过的问题" : "View my answer", exact: true,
  });
  const href = new URL((await link.getAttribute("href"))!, page.url());
  expect(href.searchParams.get("thread")).toBe(task.thread_id);
  expect(href.searchParams.get("run")).toBe(input.run_id);
  expect(href.searchParams.get("question")).toBe(input.id);
  expect(href.searchParams.get("task")).toBe(task.id);
  if (zh) await link.tap();
  else await link.press("Enter");
  await expect(canvas.getByRole("heading", { name: goal, exact: true })).toBeVisible();
  const receipt = canvas.locator(`.agent-question[data-question-id="${input.id}"]`);
  await expect(receipt.getByRole("heading")).toBeFocused();
  await expect(receipt.getByRole("heading")).toBeInViewport();
  await expect(receipt).toHaveAttribute("data-state", zh ? "skipped" : "answered");
  await expect(receipt).toContainText(prompt);
  if (!zh) await expect(receipt.locator("blockquote")).toHaveText(answer);
  await expect(receipt.getByRole("textbox")).toHaveCount(0);
  await capture(page, testInfo, "work-record-task-receipt");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("a work record retains its answer after the original plan is replaced", async ({ page, request }) => {
  test.setTimeout(60_000);
  const api = "http://localhost:8100/v1";
  const headers = { "X-Alcuin-Workspace": "ws_demo" };
  const threadResponse = await request.post(`${api}/threads`, {
    headers, data: { agent_id: "agt_operations", title: "Plan history", context: {} },
  });
  expect(threadResponse.ok()).toBe(true);
  const thread = await threadResponse.json();
  const created = await request.post(`${api}/threads/${thread.id}/tasks`, {
    headers, data: { goal: "Prepare an incident handover", steps: [
      { title: "Identify the original reader", description: "Ask my audience before drafting." },
      { title: "Update the incident", description: "Update the current incident status." },
    ] },
  });
  expect(created.ok()).toBe(true);
  const initial = await created.json() as Task;
  const url = `${api}/tasks/${initial.id}`;
  async function read(): Promise<Task> {
    const result = await request.get(url, { headers });
    expect(result.ok()).toBe(true);
    return result.json();
  }
  async function command(task: Task, name: "pause" | "start") {
    const result = await request.post(url + "/commands", { headers, data: {
      command: name, idempotency_key: name, expected_revision: task.revision,
    } });
    expect(result.ok()).toBe(true);
  }
  await command(initial, "start");
  await expect.poll(async () => (await read()).status).toBe("waiting_for_user");
  const input = (await read()).clarifications?.[0];
  if (!input) throw new Error("Missing original input");
  const answer = "Only incident owners should read this.";
  const answered = await request.post(`${api}/runs/${input.run_id}/inputs/${input.id}`, { headers, data: { answer } });
  expect(answered.ok()).toBe(true);
  await expect.poll(async () => (await read()).status, { timeout: 20_000 }).toBe("waiting_for_approval");
  await command(await read(), "pause");
  await expect.poll(async () => (await read()).status).toBe("paused");
  const revised = await request.patch(url + "/plan", { headers, data: {
    expected_revision: (await read()).revision, steps: [{ title: "A replacement step" }],
  } });
  expect(revised.ok()).toBe(true);
  const revisedTask = await read();
  expect(revisedTask.plan.steps.map(item => item.id)).not.toContain(input.step_id);
  expect(revisedTask.clarifications).toEqual(expect.arrayContaining([expect.objectContaining({ id: input.id, answer })]));

  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/runs");
  await page.locator(`.activity-record[data-run-id="${input.run_id}"]`).click();
  await page.getByRole("link", { name: "View my answer", exact: true }).click();
  const receipt = page.locator(`.task-canvas .agent-question[data-question-id="${input.id}"]`);
  await expect(receipt.getByRole("heading")).toBeFocused();
  await expect(receipt.getByRole("heading")).toBeInViewport();
  await expect(receipt.locator("blockquote")).toHaveText(answer);
  await expect(receipt.getByRole("textbox")).toHaveCount(0);
});
