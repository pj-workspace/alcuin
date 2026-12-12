import { expect, test } from "@playwright/test";
import type { ExecutionEvent } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

test("two requests for changes lead to one verified outcome that can be checked from a later answer", async ({
  page, request, isMobile,
}, info) => {
  test.setTimeout(90_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const shot = (name: string) => page.screenshot({ path: info.outputPath(name + ".png"), scale: "css", animations: "disabled" });
  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "dark" : "light");
  }, isMobile);
  const decisions: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().includes("/approvals/")) decisions.push(req.url());
  });
  await page.goto("/studio?thread=new");
  const input = page.getByRole("textbox", { name: label("Message input", "消息输入"), exact: true });
  const send = async (text: string) => {
    await input.fill(text);
    await input.press("Enter");
  };
  const original = label("Update INC-104 to monitoring.", "将工单 INC-104 更新为监控中。");
  await send(original);
  const cards = page.locator(".action-confirmation[data-approval-id]");
  const turns = page.locator(".conversation-turn");
  const changes = [
    label("Update INC-105 instead.", "改为更新 INC-105。"),
    label("Update INC-106 instead. Keep the same status.", "请更新 INC-106，目标状态不变。"),
  ];
  for (const [i, change] of changes.entries()) {
    const card = cards.nth(i);
    await expect(card).toHaveAttribute("data-state", "pending", { timeout: 20_000 });
    await card.getByRole("button", { name: label("Request changes", "要求调整") }).click();
    await card.getByRole("textbox").fill(change);
    await card.getByRole("button", { name: label("Decline and send", "拒绝并发送") }).click();
  }

  const last = cards.nth(2);
  await expect(last).toHaveAttribute("data-state", "pending", { timeout: 15_000 });
  const ids = await cards.evaluateAll(items => items.map(item => item.getAttribute("data-approval-id")));
  const runId = await turns.first().getAttribute("data-run-id");
  const dialog = page.getByRole("dialog");
  const tabs = dialog.getByRole("tab");
  const panel = dialog.getByRole("tabpanel");
  const openReview = last.getByRole("button", { name: label("Review request", "核对请求") });
  await openReview.click();
  await expect(tabs).toHaveCount(3);
  await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true");
  await expect(tabs.nth(2)).toContainText(label("Pending", "待确认"));
  await expect(panel).toContainText(changes[1]);
  await expect(panel).not.toContainText(changes[0]);
  await expect(panel.locator("[data-change=changed] bdi")).toHaveText(["INC-105", "INC-106"]);
  await tabs.nth(2).press("Home");
  await expect(tabs.first()).toBeFocused();
  await expect(dialog).toHaveAttribute("data-approval-review", ids[0]!);
  await expect(panel).toContainText(changes[0]);
  await expect(panel).not.toContainText(changes[1]);
  await expect(dialog.getByRole("button", { name: label("Allow once", "仅允许这一次") })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(openReview).toBeFocused();
  expect(decisions).toHaveLength(2);
  await last.getByRole("button", { name: label("Allow once", "仅允许这一次") }).click();
  await expect(turns.first()).toContainText("I updated INC-106", { timeout: 15_000 });
  await expect(last).toHaveAttribute("data-state", "succeeded");
  const run = await request.get(api + "/runs/" + runId, { headers });
  const events: ExecutionEvent[] = (await run.json()).events;
  const receipts = events.filter(e => e.type === "tool.completed");
  expect(receipts.map(e => [e.payload.approval_id, e.payload.status])).toEqual([
    [ids[0], "denied"], [ids[1], "denied"], [ids[2], "succeeded"],
  ]);
  expect(receipts[2].payload.result.ticket_id).toBe("INC-106");
  const question = label("Did the revised proposal run?", "调整后的提议执行了吗？");
  await send(question);
  const reply = turns.nth(1);
  await expect(reply).toContainText(label("The last revised proposal completed.", "最后一次调整后的提议已执行。"), { timeout: 15_000 });
  await page.reload();
  const draft = label("Keep this draft", "下次再看工单状态");
  await input.fill(draft);
  await reply.getByRole("button", { name: label("2 earlier changes included", "本轮带入了 2 条调整") }).click();
  await expect(reply.locator("[data-proposal-state]")).toHaveText([label("Declined", "已拒绝"), label("Completed", "已执行")]);
  const openFirst = reply.getByRole("button", { name: label("Action history", "操作记录") }).first();
  await shot("changes");
  const openLatest = reply.getByRole("button", { name: label("Change 2 Completed", "第 2 次调整 已执行") });
  await openLatest.click();
  await expect(dialog).toHaveAttribute("data-approval-review", ids[2]!);
  await expect(panel.locator("[data-change=changed]")).toBeInViewport();
  await expect(panel.locator("[data-outcome=succeeded]")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(openLatest).toBeFocused();
  await openFirst.click();
  await expect(dialog).toHaveAttribute("data-approval-review", ids[0]!);
  await expect(tabs.locator("[data-proposal-state]")).toHaveText([
    label("Declined", "已拒绝"), label("Declined", "已拒绝"), label("Completed", "已执行"),
  ]);
  await expect(panel.locator("[data-stage=outcome]")).toHaveCount(0);
  await tabs.first().press("ArrowRight");
  await expect(tabs.nth(1)).toBeFocused();
  await expect(dialog).toHaveAttribute("data-approval-review", ids[1]!);
  await expect(panel.locator("[data-change=changed] bdi")).toHaveText(["INC-104", "INC-105"]);
  await expect(panel.locator("[data-stage=outcome]")).toHaveCount(0);
  await shot("intermediate");
  await tabs.nth(1).press("End");
  await expect(tabs.last()).toBeFocused();
  await expect(dialog).toHaveAttribute("data-approval-review", ids[2]!);
  await expect(panel.locator("[data-change=changed] bdi")).toHaveText(["INC-105", "INC-106"]);
  await expect(panel.locator("[data-outcome=succeeded] time")).toHaveAttribute("datetime", receipts[2].timestamp);
  await expect(panel.locator("code").first()).toBeHidden();
  await expect(panel.getByText(original, { exact: true })).toBeVisible();
  await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= innerHeight)).toBe(true);
  await shot("executed");
  await panel.getByText(label("Tool information", "工具信息"), { exact: true }).click();
  await expect(panel.getByText("ticket_id", { exact: true })).toBeVisible();
  await expect(panel.getByText("ops.update_ticket", { exact: true })).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await tabs.first().click();
  await expect(panel.locator("code").first()).toBeHidden();
  expect(await panel.evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  expect(await panel.evaluate(el => el.scrollTop)).toBe(0);
  await page.keyboard.press("Escape");
  await expect(openFirst).toBeFocused();
  await expect(input).toHaveValue(draft);
  expect(decisions).toHaveLength(3);
});
