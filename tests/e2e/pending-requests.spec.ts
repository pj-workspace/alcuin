import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const api = "http://localhost:8100/v1";
async function createThread(request: APIRequestContext, headers: Record<string, string>, title: string) {
  const result = await request.post(api + "/threads", { headers, data: { title } });
  expect(result.ok()).toBe(true);
  return (await result.json()).id as string;
}

async function openSidebar(page: Page) {
  const sidebar = page.locator("#workbench-sidebar");
  const toggle = page.locator("header").getByRole("button", { name: /Toggle sidebar|切换侧栏/ });
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await expect(sidebar).toBeVisible();
  return sidebar;
}

for (const kind of ["question", "approval"] as const) {
  test(`sidebar opens the exact pending ${kind} without deciding and preserves the other conversation draft`, async ({ page, request, isMobile }, info) => {
    test.setTimeout(90_000);
    const label = (en: string, zh: string) => isMobile ? zh : en;
    const question = kind === "question";
    const token = randomUUID().slice(0, 8);
    const headers = { "x-alcuin-workspace": `ws_pending_requests_${info.project.name}` };
    await page.route(api + "/**", route => route.continue({ headers: { ...route.request().headers(), ...headers } }));
    const threadB = await createThread(request, headers, "Draft " + token);
    await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
    await page.goto("/studio?thread=new");
    const composer = page.getByRole("textbox", { name: label("Message input", "消息输入"), exact: true });
    await composer.fill((question ? "Ask my audience before preparing a report " : "Update this incident to monitoring ") + token);
    const created = page.waitForResponse(response => response.request().method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(new URL(response.url()).pathname));
    await composer.press("Enter");
    const run = await (await created).json() as { id: string; thread_id: string };
    const card = page.getByRole("region", { name: question ? label("A question for you", "需要你补充一点信息") : label("Your confirmation is needed", "需要你确认"), exact: true });
    await expect(card).toBeVisible({ timeout: 15_000 });
    const requestId = await card.getAttribute(question ? "data-question-id" : "data-approval-id");
    expect(requestId).toBeTruthy();
    const original = question ? await card.locator(".agent-question-prompt").innerText() : "INC-104";
    const mutations: string[] = [];
    page.on("request", req => {
      const path = new URL(req.url()).pathname;
      if (req.method() === "POST" && (/\/threads\/[^/]+\/runs$/.test(path) || /\/runs\/[^/]+\/(inputs|approvals)\//.test(path))) mutations.push(path);
    });
    const sidebar = await openSidebar(page);
    const otherThread = sidebar.locator(`[data-thread-id="${threadB}"] .thread-row`);
    await otherThread.click();
    await expect(page).toHaveURL(url => url.searchParams.get("thread") === threadB);
    const draft = label("Confirm handover details tomorrow ", "明天核对交接细节 ") + token;
    await composer.fill(draft);
    await openSidebar(page);
    const group = sidebar.getByRole("button", { name: /Waiting for you|等你回应/ });
    await expect(group).toBeVisible();
    if (await group.getAttribute("aria-expanded") === "false") await group.click();
    const link = sidebar.locator(`a[href*="thread=${run.thread_id}"][href*="run=${run.id}"][href*="${kind}=${requestId}"]`);
    await expect(link).toBeVisible();
    await expect(link).toHaveAccessibleName(question ? /Answer a question|回答问题/ : /Review an action|查看待确认操作/);
    await info.attach("pending-sidebar", { body: await page.screenshot(), contentType: "image/png" });
    if (isMobile) await link.tap();
    else await link.press("Enter");
    await expect(page).toHaveURL(url => url.searchParams.get("thread") === run.thread_id && url.searchParams.get("run") === run.id && url.searchParams.get(kind) === requestId);
    await expect(card.locator(":focus")).toBeInViewport();
    await expect(card).toContainText(original);
    const before = await request.get(api + "/runs/" + run.id, { headers });
    expect(before.ok()).toBe(true);
    const snapshot = await before.json();
    expect(snapshot.status).toBe(question ? "waiting_for_input" : "waiting_for_approval");
    expect(snapshot.events).not.toContainEqual(expect.objectContaining({ type: question ? "input.answered" : "approval.decided" }));
    if (!question) expect(snapshot.events).not.toContainEqual(expect.objectContaining({ type: "tool.completed", payload: expect.objectContaining({ tool: "ops.update_ticket" }) }));
    expect(mutations).toEqual([]);
    await info.attach(`pending-${kind}`, { body: await card.screenshot({ animations: "disabled" }), contentType: "image/png" });

    let note = label("Engineering leads ", "工程负责人 ") + token;
    if (question && !isMobile) {
      const options = card.getByRole("radio");
      await options.first().focus();
      await options.first().press("ArrowRight");
      await expect(options.nth(1)).toBeChecked();
      note = await options.nth(1).inputValue();
      await expect(card.getByRole("textbox")).toHaveCount(0);
      expect(mutations).toEqual([]);
    } else {
      await card.getByRole("button", { name: question ? label("Add details", "补充说明") : label("Add a reason", "添加原因") }).click();
      await card.getByRole("textbox").fill(note);
    }
    const destination = page.url();
    await openSidebar(page);
    if (await group.getAttribute("aria-expanded") === "false") await group.click();
    await expect(link).toContainText(question ? label("Resume answer", "继续回答") : label("Resume reason", "继续写原因"));
    await expect(link).not.toContainText(note);
    if (isMobile) await link.tap();
    else await link.press("Enter");
    await expect(page).toHaveURL(destination);
    const editor = card.getByRole("textbox");
    await expect(editor).toBeFocused();
    await expect(editor).toBeInViewport();
    await expect(editor).toHaveValue(note);
    expect(await editor.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(note.length);
    expect(mutations).toEqual([]);
    await card.getByRole("button", { name: question ? label("Answer and continue", "回答并继续") : label("Do not allow", "不允许"), exact: true }).click();
    const receipt = page.getByRole("region", { name: question ? label("Your answer", "你的回答") : label("You declined this action", "你已拒绝这次操作"), exact: true });
    await expect(receipt).toContainText(note);
    if (!question) {
      const details = receipt.getByRole("button", { name: label("Action details", "操作内容"), exact: true });
      await expect(details).toHaveAttribute("aria-expanded", "false");
      await details.press("Enter");
      await expect(receipt.locator(".action-fields")).toContainText(original);
    }
    await openSidebar(page);
    await expect(link).toHaveCount(0);
    await page.reload();
    await expect(receipt).toContainText(note);
    const back = page.locator("[data-return-to-chat]");
    await expect(back).toBeVisible();
    if (question) {
      await expect(receipt).toContainText(original);
      await page.getByRole("button", { name: label("Stay in this chat", "留在当前对话") }).click();
      await expect(back).toHaveCount(0);
      await page.reload();
      await expect(receipt).toContainText(note);
      await expect(back).toHaveCount(0);
      await openSidebar(page);
      await otherThread.click();
    } else {
      await back.click();
      await expect(composer).toBeFocused();
    }
    await expect(page).toHaveURL(url => url.searchParams.get("thread") === threadB);
    await expect(composer).toHaveValue(draft);
    expect(mutations).toEqual([`/v1/runs/${run.id}/${question ? "inputs" : "approvals"}/${requestId}`]);
  });
}

test("visit two pending requests, recover an unsent reason and return to the selected draft", async ({ page, request, isMobile }, info) => {
  test.setTimeout(90_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const token = randomUUID().slice(0, 8);
  const headers = { "x-alcuin-workspace": `ws_pending_requests_${info.project.name}` };
  await page.route(api + "/**", route => route.continue({ headers: { ...route.request().headers(), ...headers } }));
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  if (!isMobile) await page.addInitScript(() => localStorage.setItem("alcuin-theme", "dark"));
  await page.emulateMedia({ reducedMotion: isMobile ? "reduce" : "no-preference" });

  type Pending = import("../../packages/contracts/src/index").PendingRequestItem;
  async function prepare(kind: Pending["kind"], title: string, input: string) {
    const thread = await createThread(request, headers, title + " " + token);
    const response = await request.post(`${api}/threads/${thread}/runs`, { headers, data: { input } });
    expect(response.ok()).toBe(true);
    const run = await response.json();
    let item: Pending | undefined;
    await expect.poll(async () => {
      const index = await request.get(api + "/pending-requests", { headers });
      expect(index.ok()).toBe(true);
      item = (await index.json()).items.find((entry: Pending) =>
        entry.thread_id === thread && entry.run_id === run.id && entry.kind === kind);
      return item?.request_id;
    }, { timeout: 15_000 }).toBeTruthy();
    return item!;
  }
  const approvalText = label("Update this incident to monitoring", "请把这起事件的工单更新为观察中");
  const approval = await prepare("approval", label("Incident review", "事件复核"), approvalText);
  const question = await prepare("question", label("Report audience", "报告读者"), "Ask my audience before preparing a report");
  const origin = isMobile ? "new" : await createThread(request, headers, "Handover " + token);
  const mutations: string[] = [];
  const previews: string[] = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (path.includes("/pending-requests/")) previews.push(path);
    if (req.method() === "POST" && /\/v1\/(threads(?:\/[^/]+\/(?:runs|tasks))?|runs\/[^/]+\/(?:inputs|approvals)\/[^/]+)$/.test(path)) {
      mutations.push(path);
    }
  });
  await page.goto("/studio?thread=" + origin);
  const composer = page.getByRole("textbox", { name: label("Message input", "消息输入"), exact: true });
  const draft = "明天 📋 核对交接细节 " + token;
  const start = draft.indexOf("核对");
  const end = start + "核对交接".length;
  await composer.fill(draft);
  await composer.evaluate((el: HTMLTextAreaElement, range) => el.setSelectionRange(range.start, range.end), { start, end });
  const sidebar = await openSidebar(page);
  const group = sidebar.getByRole("button", { name: /Waiting for you|等你回应/ });
  await expect(group).toBeVisible();
  if (await group.getAttribute("aria-expanded") === "false") await group.click();
  const first = sidebar.locator(`a[href*="approval=${approval.request_id}"]`);
  const preview = first.locator("..").getByRole("button", { name: /Preview action|预览操作/ });
  await expect(preview).toBeVisible();
  expect(previews).toEqual([]);
  const reader = page.getByRole("dialog", { name: label("Request preview", "待办预览") });
  const heading = reader.getByRole("heading");
  const approvalTitle = label("Update ticket", "更新工单");
  if (isMobile) await preview.tap();
  else await preview.press("Enter");
  await expect(heading).toHaveText(approvalTitle);
  await expect(reader.locator("blockquote")).toHaveText(approvalText);
  await expect(reader).not.toContainText("INC-104");
  expect(previews).toEqual([`/v1/runs/${approval.run_id}/pending-requests/${approval.request_id}`]);
  await page.screenshot({ path: info.outputPath("action-preview.png"), scale: "css", animations: "disabled" });
  if (isMobile) await reader.getByRole("button", { name: "下一条待办" }).tap();
  else await page.keyboard.press("ArrowRight");
  await expect(heading).toHaveText("Who will read the report?");
  await expect(reader.locator("blockquote")).toHaveText("Ask my audience before preparing a report");
  await expect(reader).not.toContainText(approvalText);
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === origin);
  await expect(composer).toHaveValue(draft);
  expect(mutations).toEqual([]);
  expect(await page.evaluate(query => [sessionStorage, localStorage].some(storage =>
    Object.values(storage).some(text => text.includes(query))), "Who will read the report?")).toBe(false);
  await page.screenshot({ path: info.outputPath("question-preview.png"), scale: "css", animations: "disabled" });
  if (isMobile) await reader.getByRole("button", { name: "关闭预览" }).tap();
  else await page.keyboard.press("Escape");
  await expect(reader).toHaveCount(0);
  await expect(preview).toBeFocused();
  await preview.click();
  await expect(heading).toHaveText(approvalTitle);
  await reader.getByRole("link", { name: label("Review action", "查看操作"), exact: true }).click();

  const trip = page.locator("[data-request-trip]:visible");
  const next = trip.locator("[data-next-request]:visible");
  const back = trip.locator("[data-return-to-chat]:visible");
  async function checkDestination(item: Pending) {
    await expect(page).toHaveURL(url => url.searchParams.get("thread") === item.thread_id
      && url.searchParams.get("run") === item.run_id && url.searchParams.get(item.kind) === item.request_id);
    await expect(back).toBeVisible();
    await expect.poll(() => trip.evaluate(el =>
      el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  }
  const action = page.locator(`.action-confirmation[data-approval-id="${approval.request_id}"]`);
  const ask = page.locator(`.agent-question[data-question-id="${question.request_id}"]`);
  await checkDestination(approval);
  await expect(action).toContainText("INC-104");
  const reason = "等待值班负责人复核 " + token;
  await action.getByRole("button", { name: label("Add a reason", "添加原因") }).click();
  await action.getByRole("textbox").fill(reason);
  expect(await page.evaluate(value => [sessionStorage, localStorage].some(storage =>
    Object.values(storage).some(entry => entry.includes(value))), reason)).toBe(false);
  expect(await page.evaluate(() => sessionStorage.getItem("alcuin:request-return:v1"))).not.toContain(draft);
  await next.click();
  await checkDestination(question);
  await expect(ask).toContainText("Who will read the report?");
  await expect(next).toBeInViewport();
  await info.attach("pending-request-trip", { body: await page.screenshot({
    path: info.outputPath("request-trip.png"), scale: "css", animations: "disabled",
  }), contentType: "image/png" });
  expect(mutations).toEqual([]);

  await ask.getByRole("radio", { name: "Management", exact: true }).check();
  await ask.getByRole("button", { name: label("Answer and continue", "回答并继续"), exact: true }).click();
  await expect(ask).toContainText("Management");
  await expect(ask.getByRole("radio")).toHaveCount(0);
  const answerPath = `/v1/runs/${question.run_id}/inputs/${question.request_id}`;
  expect(mutations).toEqual([answerPath]);
  await next.click();
  await checkDestination(approval);
  await expect(action.getByRole("textbox")).toBeVisible();
  await expect(action.getByRole("textbox")).toHaveValue(reason);
  await page.screenshot({ path: info.outputPath("restored-reason.png"), scale: "css", animations: "disabled" });
  await action.getByRole("textbox").fill("");
  await expect(action.getByRole("textbox")).toBeVisible();
  await action.getByRole("textbox").fill(reason);
  const decision = action.getByRole("button", { name: label("Do not allow", "不允许"), exact: true });
  if (isMobile) {
    await decision.click();
    await expect(action).toHaveAttribute("data-state", "denied");
    await expect(action).toContainText(reason);
    await expect(next).toHaveCount(0);
    await expect(page.getByText("已拒绝本次操作", { exact: true })).toBeVisible();
    await back.click();
  } else {
    // Leave while a decision is in flight. Its result must not take over the original conversation.
    const path = `${api}/runs/${approval.run_id}/approvals/${approval.request_id}`;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(path, async route => {
      if (route.request().method() === "POST") await held;
      await route.fallback();
    });
    const sent = page.waitForRequest(req => req.url() === path && req.method() === "POST");
    await decision.click();
    await sent;
    try {
      await back.click();
      await expect(composer).toHaveValue(draft);
      await expect(first).toBeVisible();
    } finally {
      release();
    }
    await expect(first).toHaveCount(0);
    await expect(page.getByText("This action was declined", { exact: true })).toHaveCount(0);
  }
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === origin);
  await expect(trip).toHaveCount(0);
  await expect(composer).toHaveValue(draft);
  await expect(composer).toBeFocused();
  expect(await page.getByText(label("This action was declined", "已拒绝本次操作"), { exact: true }).count()).toBe(0);
  await expect.poll(() => composer.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([start, end]);
  expect(mutations).toEqual([answerPath, `/v1/runs/${approval.run_id}/approvals/${approval.request_id}`]);
});

test("preview keeps the right task step through a late response, retry and a decision in another tab", async ({ page, request, isMobile }, info) => {
  test.setTimeout(90_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const headers = { "x-alcuin-workspace": `ws_pending_requests_${info.project.name}` };
  const goal = label("Prepare a handover brief for Friday", "准备周五的交接简报");
  const step = label("Identify the reader", "确认读者");
  const title = label("Weekly handover", "每周交接");
  const thread = await createThread(request, headers, title);
  const taskResponse = await request.post(`${api}/threads/${thread}/tasks`, { headers, data: { goal, steps: [
    { title: step, description: label("Ask my audience before drafting.", "先问我报告给谁看") },
    { title: label("Draft the brief", "撰写简报") },
  ] } });
  expect(taskResponse.ok()).toBe(true);
  const task = await taskResponse.json();
  const started = await request.post(`${api}/tasks/${task.id}/commands`, { headers, data: {
    command: "start", expected_revision: task.revision, idempotency_key: "start",
  } });
  expect(started.ok()).toBe(true);
  const requests = async () => (await (await request.get(api + "/pending-requests", { headers })).json()).items as
    import("../../packages/contracts/src/index").PendingRequestItem[];
  await expect.poll(async () => (await requests()).some(item => item.task_id === task.id)).toBe(true);
  const other = await createThread(request, headers, label("Incident review", "事件复核"));
  const approval = await request.post(`${api}/threads/${other}/runs`, { headers, data: {
    input: label("Update this incident to monitoring", "更新工单为观察中"),
  } });
  expect(approval.ok()).toBe(true);
  await expect.poll(async () => (await requests()).some(item => item.thread_id === other)).toBe(true);
  const entries = await requests();
  const input = entries.find(item => item.task_id === task.id)!;
  const action = entries.find(item => item.thread_id === other)!;
  const approvalUrl = `${api}/runs/${action.run_id}/pending-requests/${action.request_id}?kind=approval`;
  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "dark" : "light");
  }, isMobile);
  const writes: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && /\/(inputs|approvals)\/|\/commands$|\/runs$/.test(req.url())) writes.push(req.url());
  });
  await page.route(api + "/**", route => route.continue({ headers: { ...route.request().headers(), ...headers } }));
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: label("Message input", "消息输入"), exact: true });
  const draft = label("Prepare tomorrow’s agenda", "整理明天的会议议程");
  await composer.fill(draft);
  const sidebar = await openSidebar(page);
  await sidebar.getByRole("button", { name: /Waiting for you|等你回应/ }).click();
  const preview = sidebar.getByRole("button", { name: /Preview action|预览操作/ });
  const dialog = page.getByRole("dialog", { name: label("Request preview", "待办预览") });
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route(approvalUrl, async route => {
    const result = await route.fetch({ headers: { ...route.request().headers(), ...headers } });
    await wait;
    await route.fulfill({ response: result });
  }, { times: 1 });
  await page.route(`**/pending-requests/${input.request_id}?kind=question`, route => route.fulfill({ status: 503 }), { times: 1 });
  const pending = page.waitForRequest(approvalUrl);
  await preview.click();
  await pending;
  try {
    await dialog.getByRole("button", { name: label("Previous request", "上一条待办") }).click();
    await dialog.getByRole("button", { name: label("Retry", "重试") }).click();
    await expect(dialog.getByRole("heading")).toHaveText(label("Who will read the report?", "这份报告主要写给谁看？"));
  } finally { release(); }
  await expect(dialog).toContainText(step);
  await expect(dialog).toContainText(title);
  await expect(dialog.locator("blockquote")).toHaveText(goal);
  await expect(dialog).not.toContainText(/INC-104|human_ask|Ask my audience|先问我报告给谁看/);
  const visit = dialog.getByRole("link");
  await expect(visit).toHaveAttribute("href", new RegExp(`thread=${thread}&run=${input.run_id}&question=${input.request_id}&task=${task.id}$`));
  await expect(visit).toBeInViewport();
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("task-preview.png"), scale: "css", animations: "disabled" });

  // A separate client resolves the pending action after the sidebar index was read.
  const resolved = await request.post(`${api}/runs/${action.run_id}/approvals/${action.request_id}`, {
    headers, data: { decision: "denied" },
  });
  expect(resolved.ok()).toBe(true);
  await visit.press("ArrowRight");
  await expect(dialog).toContainText(label("no longer on the list", "已移出待办列表"));
  await expect(visit).toHaveCount(0);
  await expect(dialog).not.toContainText(goal);
  await expect(preview).toHaveCount(0);
  await expect(page).toHaveURL(/\/studio\?thread=new$/);
  await expect(composer).toHaveValue(draft);
  await dialog.getByRole("button", { name: label("Preview next request", "预览下一条") }).click();
  await expect(dialog).toContainText(step);
  await visit.click();
  const card = page.locator(`.task-canvas[data-task-id="${task.id}"] [data-question-id="${input.request_id}"]`);
  await expect(card.locator(".agent-question-prompt")).toBeInViewport();
  const answer = label("Team leads for the night shift", "周五夜班的各组负责人");
  const editor = card.getByRole("textbox");
  await card.getByRole("button", { name: label("Add details", "补充说明") }).click();
  await editor.fill(answer);
  const key = "alcuin:question:v1:" + JSON.stringify([headers["x-alcuin-workspace"], thread, input.run_id, input.request_id]);
  await expect.poll(() => page.evaluate(k => sessionStorage.getItem(k), key)).toMatch(/^e1\./);
  await page.getByRole("link", { name: /^(Back to draft|返回草稿)/ }).click();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(draft);
  await page.reload();
  await expect(composer).toHaveValue(draft);
  await openSidebar(page);
  await sidebar.getByRole("button", { name: /Waiting for you|等你回应/ }).click();
  const row = sidebar.locator(`a[href*="question=${input.request_id}"]`);
  const resume = label("Resume answer", "继续回答");
  await expect(row).toContainText(resume);
  await expect(row).not.toContainText(answer);
  await row.locator("..").getByRole("button", { name: /Preview question|预览问题/ }).click();
  await expect(dialog).toContainText(step);
  await expect(dialog).not.toContainText(answer);
  await expect(visit).toHaveAccessibleName(resume);
  await page.screenshot({ path: info.outputPath("task-answer-preview.png"), scale: "css", animations: "disabled" });
  await visit.click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(answer);
  await expect(editor).toBeInViewport();
  await editor.fill("");
  await openSidebar(page);
  await expect(row).toContainText(label("Answer a question", "回答问题"));
  expect(writes).toEqual([]);
  expect((await requests()).find(item => item.task_id === task.id)).toEqual(input);
});
