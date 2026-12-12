import { expect, test, type Locator } from "@playwright/test";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

test("compares the replies to an original and revised question", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const mobile = info.project.name === "mobile";
  const label = (en: string, zh: string) => mobile ? zh : en;
  const activate = (control: Locator) => mobile ? control.tap() : control.click();
  const question = "For the working title, use the seed AMBER.";
  const revision = "For the working title, use the seed JADE. Keep the title short enough for a book cover.";
  const draft = label("Ask about the final title.", "再问一下最终标题。");
  const thread = await request.post(api + "/threads", { headers, data: {
    agent_id: "agt_operations", title: label("Working titles", "备选标题"),
  } });
  expect(thread.ok()).toBe(true);
  const { id } = await thread.json();
  const runsUrl = api + "/threads/" + id + "/runs";
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  await page.goto("/studio?thread=" + id);
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  const send = page.getByRole("button", { name: label("Send message", "发送消息"), exact: true });
  async function sendQuestion(input: string) {
    await editor.fill(input);
    const receipt = page.waitForResponse(r => r.url() === runsUrl && r.request().method() === "POST");
    await activate(send);
    const accepted = await receipt;
    expect(accepted.status()).toBe(202);
    const run = await accepted.json();
    return page.locator(`.conversation-turn[data-run-id="${run.id}"]`);
  }
  const original = await sendQuestion(question);
  await expect(original.locator(".agent-turn")).toContainText("Lantern AMBER");
  await editor.fill(draft);
  await activate(original.getByRole("button", { name: label("Revise question", "改问"), exact: true }));
  await expect(editor).toHaveValue(question);
  const revised = await sendQuestion(revision);
  await expect(revised.locator(".agent-turn")).toContainText("Lantern JADE");
  await expect(editor).toHaveValue(draft);

  const compareName = label("Compare replies", "对比回答");
  const compare = revised.getByRole("button", { name: compareName, exact: true });
  const dialog = page.getByRole("dialog", { name: compareName, exact: true });
  const originalName = label("Original reply", "原回答");
  const revisedName = label("New reply", "新回答");
  const oldPanel = dialog.getByRole("region", { name: originalName, exact: true });
  const newPanel = dialog.getByRole("region", { name: revisedName, exact: true });

  async function checkComparison() {
    await activate(compare);
    await expect(dialog).toBeVisible();
    await expect(newPanel).toBeVisible();
    await expect(newPanel).toContainText(revision);
    await expect(newPanel).toContainText("Lantern JADE");
    await expect(newPanel).not.toContainText("Lantern AMBER");
    if (mobile) {
      await expect(oldPanel).toBeHidden();
      await expect(dialog.getByRole("tab", { name: revisedName })).toHaveAttribute("aria-selected", "true");
      const height = await dialog.evaluate(element => element.offsetHeight);
      await activate(dialog.getByRole("tab", { name: originalName }));
      await expect(newPanel).toBeHidden();
      expect(await dialog.evaluate(element => element.offsetHeight)).toBe(height);
    } else {
      await expect(oldPanel).toBeVisible();
      const left = await oldPanel.boundingBox();
      const right = await newPanel.boundingBox();
      expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x + 1);
      expect(Math.abs(left!.y - right!.y)).toBeLessThan(2);
    }
    await expect(oldPanel).toContainText(question);
    await expect(oldPanel).toContainText("Lantern AMBER");
    await expect(oldPanel).not.toContainText("Lantern JADE");
  }

  await checkComparison();
  await page.screenshot({ path: info.outputPath("reply-comparison.png"), animations: "disabled", scale: "css" });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(compare).toBeFocused();
  await expect(editor).toHaveValue(draft);
  await page.reload();
  if (mobile) await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const receiptUrl = api + "/runs/" + await original.getAttribute("data-run-id");
  // A dev-mode remount can cancel the first fetch. Keep the mismatch until the user retries.
  await page.route(receiptUrl, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), workspace_id: "ws_elsewhere" } });
  });
  await checkComparison();
  const retry = oldPanel.getByRole("button", { name: label("Retry loading model", "重试读取模型") });
  await expect(retry).toBeVisible();
  await expect(oldPanel).not.toContainText("DeepSeek Vision Flash");
  await page.unroute(receiptUrl);
  await activate(retry);
  await expect(oldPanel).toContainText("DeepSeek Vision Flash");
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(dialog).toHaveCSS("animation-name", "none");
  await activate(oldPanel.getByRole("button", { name: label("Quote reply", "引用回复") }));
  const picker = page.getByRole("dialog", { name: label("Quote a reply", "引用回复片段") });
  await activate(picker.getByRole("button", { name: label("Add quote", "添加引用") }));
  await expect(dialog).toBeHidden();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(draft);
  await expect(page.locator("section[data-draft-key]")).toContainText("Lantern AMBER");
  await expect(page.locator("section[data-draft-key]")).not.toContainText("Lantern JADE");
});
