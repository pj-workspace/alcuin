import { expect, test } from "@playwright/test";
import type { ExecutionEvent, ThreadDetail } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

test("follow-up remembers the corrected target and reveals the original decision without leaving the reply", async ({
  page, request, isMobile,
}, info) => {
  test.setTimeout(80_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "dark" : "light");
  }, isMobile);
  await page.goto("/studio?thread=new");
  const input = page.getByRole("textbox", { name: label("Message input", "消息输入"), exact: true });
  const send = async (prompt: string) => {
    await input.fill(prompt);
    await input.press("Enter");
  };
  const first = label("Update ticket INC-104 to monitoring.", "把工单 INC-104 更新为监控中。");
  const change = label("Update INC-105 instead.", "请改为更新 INC-105。");
  const reason = label("The number was incorrect", "工单号填错了");
  await send(first);
  const cards = page.locator(".action-confirmation[data-approval-id]");
  const original = cards.first();
  await original.getByRole("button", { name: label("Add a reason", "添加原因") }).click({ timeout: 20_000 });
  await original.getByRole("textbox").fill(reason);
  await original.getByRole("button", { name: label("Request changes", "要求调整") }).click();
  await original.getByRole("textbox", { name: label("What should change?", "你想怎么调整？") }).fill(change);
  await original.getByRole("button", { name: label("Decline and send", "拒绝并发送") }).click();
  await cards.nth(1).getByRole("button", { name: label("Allow once", "仅允许这一次") }).click();
  const turns = page.locator(".conversation-turn");
  await expect(turns.first()).toContainText("I updated INC-105", { timeout: 15_000 });
  const buttonName = label("1 earlier change included", "本轮带入了 1 条调整");
  await expect(turns.first().getByRole("button", { name: buttonName })).toHaveCount(0);
  const question = label("Which ticket did I mean?", "我刚才改成了哪张工单？");
  const answer = label("You meant INC-105.", "你改成了 INC-105。");
  await send(question);
  const reply = turns.nth(1);
  await expect(reply).toBeVisible();
  const priorNotice = page.getByText(label("Your permission was recorded", "已记录你的授权"), { exact: true });
  expect(await priorNotice.isVisible()).toBe(false);
  await expect(reply).toContainText(answer, { timeout: 15_000 });
  await expect(reply).not.toContainText("INC-104");
  const toggle = reply.getByRole("button", { name: buttonName, exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(reply.getByText(change, { exact: true })).toBeHidden();
  const runId = await reply.getAttribute("data-run-id");
  const sourceId = await turns.first().getAttribute("data-run-id");
  const approvalId = await original.getAttribute("data-approval-id");
  const getEvents = async (id: string | null): Promise<ExecutionEvent[]> => {
    const response = await request.get(api + "/runs/" + id, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json()).events;
  };
  const events = await getEvents(runId);
  const decision = (await getEvents(sourceId)).find(e => e.type === "approval.decided" && e.payload.approval_id === approvalId);
  expect(decision?.payload.correction).toBe(change);
  const pointer = { run_id: sourceId, approval_id: approvalId, event_id: decision!.id };
  const assembled = events.find(e => e.type === "context.assembled")!;
  expect(assembled.payload.approval_corrections).toEqual([pointer]);
  expect(JSON.stringify(assembled)).not.toContain(change);
  expect(JSON.stringify(assembled)).not.toContain(reason);
  expect(events.some(e => e.type === "tool.requested" || e.type === "approval.required")).toBe(false);

  const draft = label("Keep this draft", "等我再核实一下");
  await input.fill(draft);
  await toggle.click();
  const quote = reply.getByText(change, { exact: true });
  await expect(quote).toBeInViewport();
  await expect(reply).not.toContainText(reason);
  const history = reply.getByRole("button", { name: label("Action history", "操作记录") });
  const shot = (name: string) => page.screenshot({ path: info.outputPath(name + ".png"), scale: "css", animations: "disabled" });
  await shot("adjustments");
  await history.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAttribute("data-approval-review", approvalId!);
  for (const text of [change, reason, first]) await expect(dialog).toContainText(text);
  await expect(dialog.locator("[data-stage=outcome]")).toHaveCount(0);
  await shot("original");
  await page.keyboard.press("Escape");
  await expect(history).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(input).toHaveValue(draft);

  // A later run means the second reply must restore from the compact thread view.
  await send(question);
  await expect(turns.nth(2)).toContainText(answer, { timeout: 15_000 });
  const threadId = new URL(page.url()).searchParams.get("thread");
  const view = await request.get(api + "/threads/" + threadId, { headers });
  const detail: ThreadDetail = await view.json();
  expect(detail.correction_context_events?.find(e => e.run_id === runId)).toEqual({
    ...assembled, payload: { approval_corrections: [pointer] },
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect(turns).toHaveCount(3);
  await toggle.press("Enter");
  await expect(quote).toBeVisible();
  await history.click();
  await expect(dialog).toHaveAttribute("data-approval-review", approvalId!);
  await page.keyboard.press("Escape");
  await expect(history).toBeFocused();
  await expect(cards).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
