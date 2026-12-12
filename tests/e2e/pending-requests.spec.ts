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
  const approval = await prepare("approval", label("Incident review", "事件复核"), "Update this incident to monitoring");
  const question = await prepare("question", label("Report audience", "报告读者"), "Ask my audience before preparing a report");
  const origin = isMobile ? "new" : await createThread(request, headers, "Handover " + token);
  const mutations: string[] = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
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
  if (isMobile) await first.tap();
  else await first.press("Enter");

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
