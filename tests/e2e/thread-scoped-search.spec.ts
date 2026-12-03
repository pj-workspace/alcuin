import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import type { Run, Thread } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function conversation(request: APIRequestContext, title: string, input: string) {
  const created = await request.post(api + "/threads", { headers, data: { title, agent_id: "agt_operations" } });
  expect(created.ok()).toBe(true);
  const thread: Thread = await created.json();
  return { thread, run: await addTurn(request, thread, input) };
}

async function addTurn(request: APIRequestContext, thread: Thread, input: string) {
  const accepted = await request.post(api + "/threads/" + thread.id + "/runs", { headers, data: { input } });
  expect(accepted.status()).toBe(202);
  const run: Run = await accepted.json();
  await expect.poll(async () => {
    const response = await request.get(api + "/runs/" + run.id, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json() as Run).status;
  }, { timeout: 25_000 }).toBe("completed");
  return run;
}

test("find a message in this conversation, broaden the search and return to its results", async ({ page, request, isMobile }) => {
  test.setTimeout(90_000);
  const keyword = (isMobile ? "交接单" : "handover-") + randomUUID().slice(0, 8);
  const currentInput = isMobile ? "请核对早班" + keyword : "Review the morning " + keyword;
  const otherInput = isMobile ? "请查看晚班" + keyword : "Read the evening " + keyword;
  const current = await conversation(request, isMobile ? "早班" : "Morning shift", currentInput);
  const other = await conversation(request, isMobile ? "晚班" : "Evening shift", otherInput);
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), isMobile ? "zh" : "en");
  await page.goto("/studio?thread=" + current.thread.id);
  const activate = (control: Locator) => isMobile ? control.tap() : control.click();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const composer = page.getByRole("textbox", { name: isMobile ? "消息输入" : "Message input", exact: true });
  const draft = isMobile ? "明早和同事核对。" : "Check this with the morning team.";
  await composer.fill(draft);

  const findInChat = button(isMobile ? "对话内查找" : "Find in chat");
  if (isMobile) {
    await expect(findInChat.getByText("对话内查找", { exact: true })).toBeVisible();
    expect((await findInChat.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const workspaceSearch = page.locator(".topbar").getByRole("button", { name: "搜索或跳转", exact: true });
    await workspaceSearch.tap();
    const workspaceDialog = page.getByRole("dialog", { name: "搜索工作区", exact: true });
    await expect(workspaceDialog.getByRole("combobox")).toBeFocused();
    await workspaceDialog.getByRole("button", { name: "关闭", exact: true }).tap();
    await expect(workspaceSearch).toBeFocused();
  }
  await activate(findInChat);
  const dialog = page.getByRole("dialog");
  const back = button(isMobile ? "返回搜索结果" : "Back to search results");
  const query = dialog.getByRole("combobox");
  const local = dialog.getByRole("button", { name: isMobile ? "此对话" : "This conversation", exact: true });
  const global = dialog.getByRole("button", { name: isMobile ? "整个工作区" : "Entire workspace", exact: true });
  const localLabel = isMobile ? "搜索此对话" : "Search this conversation";
  const globalLabel = isMobile ? "搜索工作区" : "Search workspace";
  const currentHit = dialog.getByRole("option").filter({ hasText: currentInput });
  const otherHit = dialog.getByRole("option").filter({ hasText: otherInput });
  await expect(query).toBeFocused();
  await expect(local).toHaveAttribute("aria-pressed", "true");
  await expect(dialog).toHaveAccessibleName(localLabel);
  await expect(query).toHaveAccessibleName(localLabel);
  await query.fill(keyword);
  await expect(currentHit).toBeVisible();
  await expect(otherHit).toHaveCount(0);

  await activate(global);
  await expect(dialog).toHaveAccessibleName(globalLabel);
  await expect(query).toHaveAccessibleName(globalLabel);
  await expect(global).toHaveAttribute("aria-pressed", "true");
  await expect(query).toHaveValue(keyword);
  await expect(currentHit).toBeVisible();
  await expect(otherHit).toBeVisible();

  await activate(otherHit);
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === other.thread.id &&
    url.searchParams.get("run") === other.run.id && url.searchParams.get("speaker") === "user");
  await expect(composer).toHaveValue("");
  await activate(back);
  await expect(query).toBeFocused();
  await expect(query).toHaveValue(keyword);
  await expect(global).toHaveAttribute("aria-pressed", "true");
  await expect(otherHit).toHaveAttribute("aria-selected", "true");
  await activate(local);
  await expect(currentHit).toBeVisible();
  await expect(otherHit).toHaveCount(0);
  await activate(currentHit);
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === current.thread.id &&
    url.searchParams.get("run") === current.run.id && url.searchParams.get("speaker") === "user");
  const message = page.locator(`.conversation-turn[data-run-id="${current.run.id}"] .user-turn`);
  await expect(message).toBeFocused();
  await expect(message).toBeInViewport();
  await expect(message).toContainText(currentInput);

  await activate(back);
  await expect(query).toBeFocused();
  await expect(query).toHaveValue(keyword);
  await expect(local).toHaveAttribute("aria-pressed", "true");
  await expect(currentHit).toHaveAttribute("aria-selected", "true");
  await expect(otherHit).toHaveCount(0);
  if (isMobile) await activate(dialog.getByRole("button", { name: "关闭", exact: true }));
  else await query.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(composer).toHaveValue(draft);
});

test("returning from a distant match restores the original reading position and search launcher", async ({ page, request, isMobile }, testInfo) => {
  test.setTimeout(120_000);
  const keyword = isMobile ? "交接时间" : "handover time";
  const targetText = isMobile ? "请问夜班的交接时间是几点？" : "What is the handover time for the evening shift?";
  const { thread, run: target } = await conversation(request, isMobile ? "值班安排" : "Shift planning", targetText);
  const details = isMobile ? "请查看值班名单，哪些事项还需要跟进？" : "Review the shift roster and identify the items that still need follow-up.";
  const followups: Run[] = [];
  for (let i = 1; i <= 5; i++) {
    const paragraphs = Array.from({ length: 6 }, (_, j) => i + "." + (j + 1) + " " + details);
    followups.push(await addTurn(request, thread, paragraphs.join("\n\n")));
  }
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), isMobile ? "zh" : "en");
  await page.goto("/studio?thread=" + thread.id);
  const timeline = page.locator(".conversation-scroll");
  const turn = (run: Run) => timeline.locator(`.conversation-turn[data-run-id="${run.id}"]`);
  const anchor = turn(followups[2]);
  const destination = turn(target).locator(".user-turn");
  await expect(turn(followups[4])).toBeAttached();
  // Put this turn just inside the visible history, away from both scroll limits.
  await anchor.evaluate(element => {
    const history = element.closest(".conversation-scroll")!;
    history.scrollTop += element.getBoundingClientRect().top - history.getBoundingClientRect().top - 40;
  });
  const offset = () => anchor.evaluate(element => element.getBoundingClientRect().top -
    element.closest(".conversation-scroll")!.getBoundingClientRect().top);
  await expect.poll(offset).toBeCloseTo(40, 0);
  await expect(destination).not.toBeInViewport();
  const original = await offset();
  const launcher = page.getByRole("button", { name: isMobile ? "对话内查找" : "Find in chat", exact: true });
  const activate = (control: Locator) => isMobile ? control.tap() : control.click();
  if (isMobile) await launcher.tap();
  else await launcher.press("Enter");
  const dialog = page.getByRole("dialog");
  const query = dialog.getByRole("combobox");
  const hit = dialog.getByRole("option").filter({ hasText: targetText });
  await query.fill(keyword);
  await activate(hit);
  await expect(destination).toBeFocused();
  await expect(destination).toBeInViewport();
  await expect.poll(async () => Math.abs(await offset() - original)).toBeGreaterThan(200);
  await activate(page.getByRole("button", { name: isMobile ? "返回搜索结果" : "Back to search results", exact: true }));
  await expect(query).toBeFocused();
  await expect(query).toHaveValue(keyword);
  await expect(hit).toHaveAttribute("aria-selected", "true");
  const path = testInfo.outputPath("restored-search-results.png");
  await page.screenshot({ path, scale: "css" });
  await testInfo.attach("Restored search results", { path, contentType: "image/png" });
  if (isMobile) await dialog.getByRole("button", { name: "关闭", exact: true }).tap();
  else await query.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(launcher).toBeFocused();
  await expect(anchor).toBeInViewport();
  await expect.poll(async () => Math.abs(await offset() - original)).toBeLessThanOrEqual(8);
});
