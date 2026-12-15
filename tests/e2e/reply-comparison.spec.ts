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
      const height = await dialog.evaluate((element: HTMLDialogElement) => element.offsetHeight);
      await activate(dialog.getByRole("tab", { name: originalName }));
      await expect(newPanel).toBeHidden();
      expect(await dialog.evaluate((element: HTMLDialogElement) => element.offsetHeight)).toBe(height);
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

test("selects one passage per long reply, keeping touch navigation separate from vertical reading", async ({ page, request, isMobile }, info) => {
  test.setTimeout(100_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const created = await request.post(api + "/threads", { headers, data: { agent_id: "agt_operations", title: "Working titles" } });
  const thread = await created.json();
  const runs = api + "/threads/" + thread.id + "/runs";
  async function answer(seed: string, revises?: string) {
    const response = await request.post(runs, { headers, data: {
      input: "For the working title, use the seed " + seed + ".", revises_run_id: revises,
    } });
    expect(response.status()).toBe(202);
    const run = await response.json();
    await expect.poll(async () => (await (await request.get(api + "/runs/" + run.id, { headers })).json()).status,
      { timeout: 25_000 }).toBe("completed");
    return run.id as string;
  }
  const first = await answer("AMBER" + "A".repeat(1250));
  const second = await answer("JADE" + "B".repeat(1250), first);
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  await page.goto("/studio?thread=" + thread.id);
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  await editor.fill("Compare the two names.");
  const compare = label("Compare replies", "对比回答");
  await page.getByRole("button", { name: compare, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: compare, exact: true });
  const pick = dialog.getByRole("button", { name: label("Select passages", "分别选取片段") });
  await expect(pick).toBeInViewport();
  await expect(dialog.getByRole("button", { name: label("Quote both replies", "引用两条回答") })).toHaveCount(0);
  if (isMobile) {
    const session = await page.context().newCDPSession(page);
    const current = dialog.getByRole("tab", { name: "新回答" });
    const prior = dialog.getByRole("tab", { name: "原回答" });
    const reading = dialog.locator('section[data-selected="true"] > [tabindex="0"]');
    const bounds = (await reading.boundingBox())!;
    const x = Math.round(bounds.x + bounds.width / 2), y = Math.round(bounds.y + bounds.height / 2);
    async function swipe(dx: number, dy: number, cancel = false) {
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let i = 1; i <= 6; i++) {
        await session.send("Input.dispatchTouchEvent", { type: "touchMove",
          touchPoints: [{ x: x + dx * i / 6, y: y + dy * i / 6 }] });
      }
      if (Math.abs(dx) > 80) {
        await expect.poll(() => dialog.locator("[data-dragging]").count()).toBe(1);
        expect(Math.abs((await reading.boundingBox())!.x - bounds.x)).toBeGreaterThan(50);
      }
      await session.send("Input.dispatchTouchEvent", { type: cancel ? "touchCancel" : "touchEnd", touchPoints: [] });
    }
    await expect(current).toHaveAttribute("aria-selected", "true");
    await swipe(24, 0);
    await expect(current).toHaveAttribute("aria-selected", "true");
    await swipe(120, 0, true);
    await expect(current).toHaveAttribute("aria-selected", "true");
    await swipe(5, -96);
    await expect.poll(() => reading.evaluate(el => el.scrollTop)).toBeGreaterThan(20);
    await expect(current).toHaveAttribute("aria-selected", "true");
    await swipe(120, 4);
    await expect(prior).toHaveAttribute("aria-selected", "true");
    await expect(dialog.getByRole("region", { name: "新回答" })).toBeHidden();
    expect(await reading.evaluate(el => el.scrollTop)).toBe(0);
    await swipe(-120, 3);
    await expect(current).toHaveAttribute("aria-selected", "true");
    await expect(dialog.getByRole("region", { name: "原回答" })).toBeHidden();
    expect(await reading.evaluate(el => el.scrollTop)).toBeGreaterThan(20);
    await session.detach();
  }
  const tray = page.locator("section[data-draft-key]");
  const field = page.getByRole("textbox", { name: label("Reply source", "回复原文") });
  async function choose(word: string) {
    await expect(field).toHaveValue(new RegExp(word));
    await field.evaluate((el: HTMLTextAreaElement, term) => {
      const from = el.value.indexOf(term);
      el.setSelectionRange(from, from);
    }, word);
    for (const _ of word) await field.press("Shift+ArrowRight");
    await expect(page.locator("dialog:modal").last().getByRole("status")).toContainText(word.length + " /");
  }
  await pick.click();
  await choose("AMBER");
  await page.getByRole("button", { name: label("Next", "下一步"), exact: true }).click();
  await choose("JADE");
  await page.getByRole("button", { name: label("Cancel", "取消"), exact: true }).click();
  await expect(field).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(tray).toHaveCount(0);
  await pick.click();
  await choose("AMBER");
  await page.getByRole("button", { name: label("Next", "下一步"), exact: true }).click();
  await choose("JADE");
  const verified: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url() === api + "/search/messages/preview") verified.push(req.postDataJSON().run_id);
  });
  await page.getByRole("button", { name: label("Quote both", "引用这两段"), exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(verified.sort()).toEqual([first, second].sort());
  await expect(tray.locator("blockquote")).toHaveText(["AMBER", "JADE"]);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue("Compare the two names.");
  await page.screenshot({ path: info.outputPath("quoted-passages.png"), scale: "css", animations: "disabled" });
});
