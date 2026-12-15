import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { Task } from "../../packages/contracts/src/platform";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function waitingTask(request: APIRequestContext, page: Page, zh: boolean) {
  const goal = zh ? "准备读书会活动简报" : "Prepare the book club recap";
  const outline = zh ? "整理活动记录" : "Organize meeting notes";
  const final = zh ? "撰写对外简报" : "Write the public recap";
  const notes = zh ? "小林展示了手绘地图，分享书中的街角。阿禾记录了下次共读的两篇散文。"
    : "Lin shared a hand-drawn map of the neighborhood. Robin noted two essays for the next meeting.";
  const thread = await request.post(api + "/threads", { headers,
    data: { agent_id: "agt_operations", title: goal, context: {} },
  });
  expect(thread.ok()).toBe(true);
  const threadId = (await thread.json()).id;
  const initial = await request.post(`${api}/threads/${threadId}/tasks`, { headers,
    data: { goal, steps: [
      { title: zh ? "确认读者" : "Confirm the audience",
        description: zh ? "先问我报告给谁看" : "Ask my audience before drafting." },
      { title: outline, description: notes },
      { title: final, description: (zh ? "写一份简明的活动回顾。" : "Write a short recap. ") + notes },
    ] },
  });
  expect(initial.ok()).toBe(true);
  const task = await initial.json() as Task;
  const url = `${api}/tasks/${task.id}`;
  const read = async (): Promise<Task> => {
    const response = await request.get(url, { headers });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const start = await request.post(url + "/commands", { headers,
    data: { command: "start", expected_revision: task.revision, idempotency_key: "start" },
  });
  expect(start.ok()).toBe(true);
  await expect.poll(async () => (await read()).status, { timeout: 15_000 }).toBe("waiting_for_user");
  await page.addInitScript(zh => {
    localStorage.setItem("alcuin-locale", zh ? "zh" : "en");
    localStorage.setItem("alcuin-theme", zh ? "light" : "dark");
  }, zh);
  await page.goto(`/studio?thread=${threadId}`);
  const input = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
  const choose = page.getByRole("button", { name: zh ? "指定步骤" : "Choose step", exact: true });
  await expect(choose).toBeVisible();
  return { url, threadId, task, read, outline, final, input, choose };
}

test("a scheduled note survives refresh, withdrawal and restore and only reaches its requested step", async ({ page, request }, info) => {
  test.setTimeout(85_000);
  const zh = info.project.name === "mobile";
  const { read, task, threadId, final, input, choose } = await waitingTask(request, page, zh);
  const message = zh ? "公开简报只写活动亮点，不要出现参与者姓名。" : "Omit member names from the public recap.";
  const general = zh ? "按发言顺序整理笔记。" : "Keep the notes in speaking order.";
  const address = page.locator("[data-guidance-address]");
  const send = page.getByRole("button", { name: zh ? "补充给第 3 步" : "Send guidance to step 3", exact: true });
  const menu = page.getByRole("menu", { name: zh ? "补充给哪一步？" : "Where should this go?" });
  const destination = menu.getByRole("menuitemradio").filter({ hasText: final });
  const summary = page.locator("[data-guidance-summary]");
  const history = page.locator("[data-guidance-history]");
  const canvas = page.locator(".task-canvas");
  const scheduled = zh ? "已预约第 3 步" : "Scheduled for step 3";
  async function capture(name: string) {
    await page.screenshot({ path: info.outputPath(name + ".png"), animations: "disabled", scale: "css" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }

  await input.fill(message);
  await choose.click();
  await expect(menu).toBeInViewport({ ratio: 0.99 });
  const motion = await menu.evaluate(el => ({
    reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
    transition: getComputedStyle(el).transitionDuration,
  }));
  if (motion.reduced) expect(motion.transition).toBe("0s");
  else expect(motion.transition).toContain("0.18s");
  await expect(menu.getByRole("menuitemradio")).toHaveCount(3);
  await expect(menu.getByRole("menuitemradio").first()).toBeFocused();
  await page.keyboard.press("End");
  await expect(destination).toBeFocused();
  await capture("picker");
  const trigger = await choose.boundingBox();
  const panel = await menu.boundingBox();
  const gap = trigger!.y - panel!.y - panel!.height;
  expect(gap).toBeGreaterThanOrEqual(3);
  expect(gap).toBeLessThanOrEqual(10);
  await page.keyboard.press("Escape");
  await expect(choose).toBeFocused();
  await choose.click();
  await destination.click();
  await expect(address).toContainText(final);
  await expect(input).toBeFocused();
  await page.reload();
  await expect(input).toHaveValue(message);
  await expect(address).toContainText(final);
  await expect(send).toBeEnabled();
  await capture("draft");
  await send.click();
  await expect(input).toHaveValue("");
  await expect(address).toHaveCount(0);
  await expect(summary).toContainText(scheduled);
  expect((await read()).interventions?.[0]).toMatchObject({
    requested_step_id: task.plan.steps[2].id, target_step_id: null, status: "pending",
  });
  await choose.click();
  await expect(destination).toBeDisabled();
  await page.keyboard.press("Escape");
  await summary.click();
  await expect(history.locator("h3")).toBeFocused();
  const link = history.getByRole("button", { name: final, exact: true });
  await link.click();
  const note = canvas.locator("[data-guidance-id]");
  await expect(note).toBeFocused();
  await expect(note).toContainText(scheduled);
  await expect(note).toContainText(message);
  await capture("step");
  await note.getByRole("button", { name: zh ? "返回补充记录" : "Back to guidance" }).click();
  await expect(link).toBeFocused();
  await history.getByRole("button", { name: zh ? "撤回" : "Withdraw", exact: true }).click();
  await expect(history).toContainText(zh ? "已撤回 · 第 3 步" : "Withdrawn · Step 3");
  await history.getByRole("button", { name: zh ? "放回草稿" : "Add to draft" }).click();
  await expect(input).toHaveValue(message);
  await expect(address).toContainText(final);
  await send.click();
  await expect(input).toHaveValue("");
  await input.fill(general);
  await page.getByRole("button", { name: zh ? "引导当前任务" : "Guide current Task", exact: true }).click();
  await expect(input).toHaveValue("");
  await expect(summary).toContainText(zh ? "2 条等待处理" : "2 queued");
  await summary.click();
  await expect(history.getByRole("listitem")).toHaveCount(3);
  await capture("scheduled");
  await canvas.getByRole("button", { name: zh ? "回答步骤提问" : "Answer step question", exact: true }).click();
  await canvas.getByRole("button", { name: zh ? "跳过，由 AI 继续" : "Skip and let AI continue", exact: true }).click();
  await expect.poll(async () => (await read()).status, { timeout: 25_000 }).toBe("completed");
  const done = await read();
  expect(done.plan.steps).toHaveLength(3);
  const third = done.plan.steps[2];
  expect(done.interventions?.[1]).toMatchObject({ status: "applied", requested_step_id: third.id,
    target_step_id: third.id, target_attempt_id: third.attempts[0].id, target_run_id: third.attempts[0].run_id });
  expect(done.interventions?.[2]?.target_step_id).toBe(done.plan.steps[1].id);
  const response = await request.get(`${api}/threads/${threadId}/messages`, { headers });
  const instructions = (await response.json()).flatMap((m: { parts: Array<{ type: string; text: string }> }) =>
    m.parts.filter(p => p.type === "task_instruction").map(p => p.text));
  expect(instructions).toHaveLength(3);
  expect(instructions.map((text: string) => text.includes(message))).toEqual([false, false, true]);
  expect(instructions.map((text: string) => text.includes(general))).toEqual([false, true, false]);
  await page.reload();
  await summary.click();
  await expect(history).toContainText(zh ? "已交给第 3 步" : "Sent to step 3");
  await expect(history).toContainText(zh ? "已交给第 2 步" : "Sent to step 2");
  await capture("receipt");
  const links = history.getByRole("button", { name: zh ? "查看回复" : "View reply", exact: true });
  await expect(links).toHaveCount(2);
  await expect(history.getByRole("listitem").first().locator("[data-guidance-reply]")).toHaveCount(0);
  for (const [index, expected, step] of [[0, message, third], [1, general, done.plan.steps[1]]] as const) {
    await links.nth(index).click();
    const reply = canvas.locator(`[data-step-reply="${step.attempts[0].run_id}"]`);
    await expect(canvas.locator("[data-step-reply]")).toHaveCount(1);
    await expect(reply.locator("h3")).toHaveText(step.title);
    await expect(reply).toBeFocused();
    await expect(reply.locator(".task-result-notes p")).toHaveText(expected);
    await expect(reply.locator(".task-result-notes p")).toBeInViewport();
    const back = reply.getByRole("button", { name: zh ? "返回补充记录" : "Back to guidance", exact: true });
    await expect(back).toBeInViewport();
    const output = reply.locator(".markdown-artifact");
    await expect(output).toContainText(zh ? "手绘地图" : "hand-drawn map");
    if (index === 0) {
      await expect(output).not.toContainText(zh ? "小林" : "Lin");
      await expect(output).not.toContainText(zh ? "阿禾" : "Robin");
    } else {
      await expect(output.locator("ol li")).toHaveCount(2);
      await expect(output.locator("ol li").first()).toContainText(zh ? "小林" : "Lin");
      await expect(output.locator("ol li").last()).toContainText(zh ? "阿禾" : "Robin");
    }
    await capture("reply-" + step.ordinal);
    if (index === 0) await back.click();
    else await page.keyboard.press("Escape");
    await expect(links.nth(index)).toBeFocused();
    await expect(links.nth(index)).toBeInViewport();
  }
});

test("a step selected on the canvas cannot silently become a chat message when the task finishes", async ({ request, page }, info) => {
  test.setTimeout(60_000);
  const zh = info.project.name === "mobile";
  const { read, final, input } = await waitingTask(request, page, zh);
  const canvas = page.locator(".task-canvas");
  await page.locator(".task-inline-summary").click();
  await canvas.locator(".task-step-row button").filter({ hasText: final }).click();
  await canvas.getByRole("button", { name: zh ? "给这一步补充要求" : "Add guidance to this step" }).click();
  await expect(input).toBeFocused();
  const draft = zh ? "发布前让我确认。" : "Let me review before publishing.";
  await input.fill(draft);
  await page.locator(".task-inline-summary").click();
  await canvas.getByRole("button", { name: zh ? "跳过，由 AI 继续" : "Skip and let AI continue", exact: true }).click();
  await expect.poll(async () => (await read()).status, { timeout: 25_000 }).toBe("completed");
  if (zh) await page.locator("#mobile-conversation-tab").click();
  const address = page.locator("[data-guidance-address]");
  await expect(address).toContainText(zh ? "原步骤已无法接收" : "This step can’t take guidance");
  await page.reload();
  await expect(input).toHaveValue(draft);
  await expect(address).toHaveAttribute("data-invalid", "true");
  await expect(page.locator(".composer .send-button")).toBeDisabled();
  const sent: string[] = [];
  page.on("request", req => { if (req.method() === "POST" && /\/(commands|runs|tasks)$/.test(req.url())) sent.push(req.url()); });
  await input.press("Enter");
  await expect(input).toHaveValue(draft);
  await address.getByRole("button").click();
  await expect(input).toHaveValue(draft);
  await expect(page.locator(".composer .send-button")).toBeEnabled();
  expect(sent).toEqual([]);
  expect((await read()).interventions).toHaveLength(0);
});

test("another page reserving the same step leaves the draft blocked until I explicitly redirect it", async ({ request, page }, info) => {
  test.setTimeout(55_000);
  const zh = info.project.name === "mobile";
  const { url, read, task, outline, final, input, choose } = await waitingTask(request, page, zh);
  const draft = zh ? "按发言顺序整理笔记。" : "Keep the notes in speaking order.";
  const other = zh ? "公开简报只写活动亮点，不要出现参与者姓名。" : "Omit member names from the public recap.";
  await choose.click();
  await page.getByRole("menuitemradio").filter({ hasText: final }).click();
  await input.fill(draft);
  const response = await request.post(url + "/commands", { headers, data: {
    command: "steer", message: other, requested_step_id: task.plan.steps[2].id,
    expected_revision: (await read()).revision, idempotency_key: "other-page",
  } });
  expect(response.ok()).toBe(true);
  const address = page.locator("[data-guidance-address]");
  await expect(address).toHaveAttribute("data-invalid", "true");
  await expect(page.locator(".composer .send-button")).toBeDisabled();
  await input.press("Enter");
  await expect(input).toHaveValue(draft);
  await expect.poll(async () => (await read()).interventions?.length).toBe(1);
  await page.getByRole("button", { name: zh ? "重新选择" : "Choose again", exact: true }).click();
  await expect(page.getByRole("menuitemradio").filter({ hasText: final })).toBeDisabled();
  await page.getByRole("menuitemradio").filter({ hasText: outline }).click();
  await expect(address).toContainText(outline);
  await expect(input).toHaveValue(draft);
  await input.press("Enter");
  await expect(input).toHaveValue("");
  const snapshot = await read();
  expect(snapshot.interventions?.map(item => [item.message, item.requested_step_id])).toEqual([
    [other, task.plan.steps[2].id], [draft, task.plan.steps[1].id],
  ]);
  expect(snapshot.status).toBe("waiting_for_user");
  const cancel = await request.post(url + "/commands", { headers,
    data: { command: "cancel", expected_revision: snapshot.revision, idempotency_key: "cancel" },
  });
  expect(cancel.ok()).toBe(true);
  await expect.poll(async () => (await read()).interventions?.map(item => item.reason))
    .toEqual(["task_cancelled", "task_cancelled"]);
});
