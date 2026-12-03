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
      const details = receipt.getByRole("button", { name: "ops.update_ticket", exact: true });
      await expect(details).toHaveAttribute("aria-expanded", "false");
      await details.press("Enter");
      await expect(receipt.locator(".action-fields")).toContainText(original);
    }
    await openSidebar(page);
    await expect(link).toHaveCount(0);
    await page.reload();
    await expect(receipt).toContainText(note);
    if (question) await expect(receipt).toContainText(original);
    await openSidebar(page);
    await otherThread.click();
    await expect(page).toHaveURL(url => url.searchParams.get("thread") === threadB);
    await expect(composer).toHaveValue(draft);
    expect(mutations).toEqual([`/v1/runs/${run.id}/${question ? "inputs" : "approvals"}/${requestId}`]);
  });
}
