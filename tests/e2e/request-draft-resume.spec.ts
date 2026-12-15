import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { PendingRequestItem } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";

test("resume either unsent approval field from preview and return to the original message", async ({ page, request, isMobile }, info) => {
  test.setTimeout(90_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const headers = { "x-alcuin-workspace": `ws_pending_requests_${info.project.name}` };
  const token = randomUUID().slice(0, 8);
  async function createThread(title: string) {
    const result = await request.post(api + "/threads", { headers, data: { title } });
    expect(result.ok()).toBe(true);
    return (await result.json()).id as string;
  }
  const origin = await createThread(label("Shift handover", "交接安排"));
  const thread = await createThread(label("Incident review", "事件复核"));
  const input = label("Update ticket INC-104 to monitoring.", "把工单 INC-104 更新为监控中。");
  const created = await request.post(`${api}/threads/${thread}/runs`, { headers, data: { input } });
  expect(created.ok()).toBe(true);
  const run = await created.json();
  let approvalId: string | undefined;
  await expect.poll(async () => {
    const index = await request.get(api + "/pending-requests", { headers });
    expect(index.ok()).toBe(true);
    const items: PendingRequestItem[] = (await index.json()).items;
    approvalId = items.find(item => item.run_id === run.id && item.kind === "approval")?.request_id;
    return approvalId;
  }, { timeout: 15_000 }).toBeTruthy();

  try {
    await page.route(api + "/**", route => route.continue({ headers: { ...route.request().headers(), ...headers } }));
    await page.addInitScript(mobile => {
      localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
      localStorage.setItem("alcuin-theme", mobile ? "light" : "dark");
    }, isMobile);
    const writes: string[] = [];
    page.on("request", req => {
      const path = new URL(req.url()).pathname;
      if (req.method() === "POST" && /\/(inputs|approvals)\/|\/(commands|runs|tasks|threads)$/.test(path)) writes.push(path);
    });
    await page.goto("/studio?thread=" + thread);
    const card = page.locator(`.action-confirmation[data-approval-id="${approvalId}"]`);
    const reason = card.getByRole("textbox", { name: label("Reason (optional)", "原因（可选）") });
    const edit = card.getByRole("textbox", { name: label("What should change?", "你想怎么调整？") });
    const addReason = card.getByRole("button", { name: label("Add a reason", "添加原因") });
    const requestChanges = card.getByRole("button", { name: label("Request changes", "要求调整") });
    const note = label("Incorrect ticket number ", "工单编号有误 ") + token;
    const change = label("Update INC-105 instead ", "请改为更新 INC-105 ") + token;
    await addReason.click();
    await reason.fill(note);
    await requestChanges.click();
    await edit.fill(change);

    const sidebar = page.locator("#workbench-sidebar");
    async function openSidebar() {
      const toggle = page.locator("header").getByRole("button", { name: /Toggle sidebar|切换侧栏/ });
      if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
      await expect(sidebar).toBeVisible();
    }
    await openSidebar();
    await sidebar.locator(`[data-thread-id="${origin}"] .thread-row`).click();
    await expect(page).toHaveURL(url => url.searchParams.get("thread") === origin);
    const composer = page.getByRole("textbox", { name: label("Message input", "消息输入"), exact: true });
    const draft = label("Prepare tomorrow’s handover ", "准备明天的交接 ") + token;
    await composer.fill(draft);

    const row = sidebar.locator(`a[href*="run=${run.id}"][href*="approval=${approvalId}"]`).locator("..");
    const dialog = page.getByRole("dialog", { name: label("Request preview", "待办预览") });
    const resumeReason = dialog.getByRole("link", { name: label("Resume reason", "继续写原因"), exact: true });
    const resumeEdit = dialog.getByRole("link", { name: label("Resume edit", "继续写修改要求"), exact: true });
    async function preview(viaRow = false) {
      await openSidebar();
      const group = sidebar.getByRole("button", { name: /Waiting for you|等你回应/ });
      if (await group.getAttribute("aria-expanded") === "false") await group.click();
      await expect(row).toContainText(label("2 drafts", "2 份草稿"));
      if (viaRow) await row.getByRole("link").click();
      else await row.getByRole("button", { name: /Preview action|预览操作/ }).click();
      await expect(dialog.locator("blockquote")).toHaveText(input);
      await expect(resumeReason).toBeVisible();
      await expect(resumeEdit).toBeVisible();
      await expect(resumeReason).toHaveAccessibleDescription(/decision record|随决定留档/);
      await expect(resumeEdit).toHaveAccessibleDescription(/declines the action|拒绝原操作/);
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      for (const value of [note, change, draft]) await expect(dialog).not.toContainText(value);
    }
    await preview();
    await page.screenshot({ path: info.outputPath("resume-choices.png"), scale: "css", animations: "disabled" });
    await resumeEdit.click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(url => url.searchParams.get("thread") === thread
      && url.searchParams.get("run") === run.id && url.searchParams.get("approval") === approvalId);
    await expect(edit).toBeFocused();
    await expect(edit).toBeInViewport();
    await expect(edit).toHaveValue(change);
    const destination = page.url();

    await preview(true);
    await resumeReason.click();
    await expect(dialog).toHaveCount(0);
    await expect(reason).toBeFocused();
    await expect(reason).toBeInViewport();
    await expect(reason).toHaveValue(note);
    await expect(page).toHaveURL(destination);
    await reason.fill("");
    await openSidebar();
    await expect(row).toContainText(label("Resume edit", "继续写修改要求"));
    await row.getByRole("button", { name: /Preview action|预览操作/ }).click();
    await expect(resumeReason).toHaveCount(0);
    await expect(dialog).toContainText(label("Sending declines", "发送后会拒绝"));
    await expect(dialog).not.toContainText(change);
    await expect(resumeEdit).toBeInViewport();
    await resumeEdit.click();
    await expect(edit).toBeFocused();
    await expect(edit).toHaveValue(change);
    await edit.press("Escape");
    await reason.fill(note);
    await page.locator("[data-return-to-chat]:visible").click();
    await expect(page).toHaveURL(url => url.searchParams.get("thread") === origin);
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(draft);

    await preview();
    await resumeEdit.click();
    await expect(edit).toHaveValue(change);
    await expect(page).toHaveURL(destination);
    await page.reload();
    await expect(card.locator(".action-confirmation-heading strong")).toBeFocused();
    await expect(edit).toHaveCount(0);
    await addReason.click();
    await expect(reason).toHaveValue("");
    await requestChanges.click();
    await expect(edit).toHaveValue("");
    expect(writes).toEqual([]);
    const snapshot = await request.get(`${api}/runs/${run.id}`, { headers });
    expect(snapshot.ok()).toBe(true);
    const { status, events } = await snapshot.json();
    expect(status).toBe("waiting_for_approval");
    expect(events).not.toContainEqual(expect.objectContaining({ type: "approval.decided" }));
  } finally {
    const cleanup = await request.post(`${api}/runs/${run.id}/approvals/${approvalId}`, {
      headers, data: { decision: "denied" },
    });
    expect(cleanup.ok()).toBe(true);
  }
});
