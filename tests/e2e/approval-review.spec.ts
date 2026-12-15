import { expect, test } from "@playwright/test";
import type { ExecutionEvent } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

test("reviewing a request is read-only and its receipt stays tied to the original message", async ({ page, request, isMobile }, info) => {
  test.setTimeout(60_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "dark" : "light");
  }, isMobile);
  await page.emulateMedia({ reducedMotion: isMobile ? "reduce" : "no-preference" });
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: label("Message input", "消息输入"), exact: true });
  const input = label("Update incident INC-104 to monitoring. Leave the other tickets alone.", "把工单 INC-104 更新为监控中。其他工单保持不变。");
  await composer.fill(input);
  await composer.press("Enter");
  const card = page.locator(".action-confirmation[data-approval-id]");
  await expect(card).toHaveAttribute("data-state", "pending", { timeout: 15_000 });
  const approvalId = await card.getAttribute("data-approval-id");
  const runId = await page.locator(".conversation-turn").last().getAttribute("data-run-id");
  const decisions: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().includes("/approvals/")) decisions.push(req.url());
  });
  await expect(card.locator(".action-confirmation-title")).toHaveText(label("Update ticket", "更新工单"));
  await expect(card.locator(".action-fields dt")).toContainText([label("Ticket ID", "工单编号"), label("New status", "目标状态")]);
  const shot = (name: string) => page.screenshot({ path: info.outputPath(name + ".png"), scale: "css", animations: "disabled" });
  await shot("pending");
  const review = card.getByRole("button", { name: label("Review request", "核对请求") });
  const dialog = page.getByRole("dialog");
  const title = label("Review request", "核对请求");
  const note = label("Checked with the shift lead.", "已与值班负责人核对。");
  await card.getByRole("button", { name: label("Add a reason", "添加原因") }).click();
  await card.getByRole("textbox").fill(note);
  await review.press("Enter");
  await expect(dialog).toHaveAccessibleName(title);
  await expect(dialog).toContainText(input);
  await expect(dialog).toContainText("ops.update_ticket");
  await expect(dialog).toContainText("ticket_id");
  await expect(dialog).toContainText("INC-104");
  await expect(dialog).not.toContainText(note);
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  await expect(dialog.locator("[data-stage]")).toHaveCount(1);
  await expect(dialog.locator("[data-stage=request] time")).toBeVisible();
  await expect(dialog.getByRole("button", { name: label("Back to confirmation", "返回确认") })).toBeInViewport();
  await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= window.innerHeight)).toBe(true);
  if (isMobile) expect(await dialog.evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  else expect(await dialog.evaluate(el => getComputedStyle(el).animationName)).not.toBe("none");
  await shot("review");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(review).toBeFocused();
  await expect(card.getByRole("textbox")).toHaveValue(note);
  expect(decisions).toEqual([]);

  const decision = label("Allow once", "仅允许这一次");
  await card.getByRole("button", { name: decision, exact: true }).click();
  await expect(card).toHaveAttribute("data-state", "succeeded", { timeout: 15_000 });
  const send = page.getByRole("button", { name: label("Send message", "发送消息"), exact: true });
  const later = label("Find the current record", "帮我查看最新记录");
  await composer.fill(later);
  await expect(send).toBeEnabled();
  await send.click();
  await expect(page.locator(".conversation-turn")).toHaveCount(2);
  await expect(page.locator(".conversation-turn").last()).toContainText("I reviewed the current record", { timeout: 15_000 });
  await page.reload();
  const history = card.getByRole("button", { name: label("Action history", "操作记录") });
  await history.click();
  await expect(dialog).toHaveAttribute("data-approval-review", approvalId!);
  await expect(dialog).toContainText(input);
  await expect(dialog).not.toContainText(later);
  await expect(dialog).toContainText(note);
  await expect(dialog.locator("[data-outcome=succeeded]")).toBeVisible();
  const response = await request.get(api + "/runs/" + runId, { headers });
  expect(response.ok()).toBe(true);
  const events: ExecutionEvent[] = (await response.json()).events;
  for (const [stage, type] of [["request", "approval.required"], ["decision", "approval.decided"], ["outcome", "tool.completed"]]) {
    const event = events.find(item => item.type === type && item.payload.approval_id === approvalId);
    expect(event).toBeTruthy();
    await expect(dialog.locator(`[data-stage=${stage}] time`)).toHaveAttribute("datetime", event!.payload.decided_at ?? event!.timestamp);
  }
  await shot("history");
  await dialog.getByRole("button", { name: label("Back", "返回"), exact: true }).click();
  await expect(history).toBeFocused();
  expect(decisions).toEqual([api + "/runs/" + runId + "/approvals/" + approvalId]);
});

test("a long request stays readable even when an old action lacks a public preview", async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "zh"));
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: "消息输入", exact: true });
  const input = ["把工单 INC-104 更新为监控中。", ...Array.from({ length: 8 }, (_, i) =>
    `参考记录 ${i + 1}，仅供核对项目进展，不涉及其他工单的变更。`), "请务必保留原始记录。"].join("\n");
  await composer.fill(input);
  await composer.press("Enter");
  const card = page.locator(".action-confirmation[data-approval-id]");
  await expect(card).toHaveAttribute("data-state", "pending", { timeout: 15_000 });
  const id = await card.getAttribute("data-approval-id");
  await page.route(/\/v1\/(threads|runs)\/[^/?]+(\?.*)?$/, async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch({ maxRetries: 1 });
    const body = await response.json();
    const events: ExecutionEvent[] = body.approval_events ?? body.events ?? [];
    for (const event of events) {
      if (event.type !== "approval.required" || event.payload.approval_id !== id) continue;
      delete event.payload.display_arguments;
      delete event.payload.arguments_partial;
      delete event.payload.approval_labels;
      event.payload.arguments = { body: "PRIVATE_DONT_RENDER" };
    }
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  await card.getByRole("button", { name: "核对请求" }).click();
  const dialog = page.getByRole("dialog", { name: "核对请求" });
  await expect(dialog).toContainText("部分操作内容无法显示");
  await expect(page.locator("body")).not.toContainText("PRIVATE_DONT_RENDER");
  const expand = dialog.getByRole("button", { name: "查看全文" });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expand.click();
  await expect(dialog.locator("[data-clamped=false]")).toHaveText(input);
  const back = dialog.getByRole("button", { name: "返回确认" });
  await expect(back).toBeInViewport();
  await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole("button", { name: "收起" }).click();
  await expect(expand).toBeInViewport();
  await back.click();
  await expect(card).toHaveAttribute("data-state", "pending");
  await card.getByRole("button", { name: "不允许", exact: true }).click();
  await expect(card).toHaveAttribute("data-state", "denied");
});
