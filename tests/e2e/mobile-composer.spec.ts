import { expect, test } from "@playwright/test";

test("mobile composer keeps text readable and sends the selected model and effort", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "Mobile interaction acceptance");
  test.setTimeout(60_000);
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=new");
  const input = page.getByRole("textbox", { name: "Message input", exact: true });
  const settings = page.getByRole("button", { name: /^Model and reasoning effort · / });
  const add = page.getByRole("button", { name: "Add content and tools", exact: true });
  const send = page.locator(".send-button");
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(settings).toBeInViewport();
    await input.tap();
    await input.fill("Find the current record");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("Find the current record");
    expect(await input.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    const boxes = await Promise.all([add, input, settings, send].map(item => item.boundingBox()));
    expect(boxes.every(box => box && box.height >= 44 && box.width >= 44 && box.x >= 0 && box.x + box.width <= width)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(send).toBeEnabled();
  }
  await settings.tap();
  const panel = page.getByRole("dialog", { name: "Model and reasoning effort", exact: true });
  const chooseModel = panel.getByRole("button", { name: /^Select model · / });
  await expect(chooseModel).toBeFocused();
  await chooseModel.tap();
  await panel.getByRole("option", { name: /DeepSeek Pro/ }).tap();
  const slider = panel.getByRole("slider", { name: "Reasoning effort" });
  await slider.press("Home");
  const max = Number(await slider.getAttribute("max"));
  for (let i = 0; i < max && await slider.getAttribute("aria-valuetext") !== "High"; i++) {
    await slider.press("ArrowRight");
  }
  await expect(slider).toHaveAttribute("aria-valuetext", "High");
  await testInfo.attach("mobile-composer-settings", { body: await page.screenshot(), contentType: "image/png" });
  await slider.press("Escape");
  await expect(panel).toBeHidden();
  await expect(settings).toBeFocused();
  await expect(settings).toHaveAccessibleName(/DeepSeek Pro · High$/);
  const accepted = page.waitForResponse(response => response.request().method() === "POST" && /\/threads\/[^/]+\/runs$/.test(response.url()));
  await send.tap();
  const response = await accepted;
  expect(response.status()).toBe(202);
  expect(response.request().postDataJSON()).toMatchObject({ model_override: "deepseek-v4-pro", reasoning_effort: "high" });
  await expect(page.locator(".assistant-output")).toContainText("I reviewed the current record", { timeout: 15_000 });
  await testInfo.attach("mobile-composer-compact", { body: await page.screenshot(), contentType: "image/png" });
});

test("mobile model controls stay within the viewport and close on outside touch in Chinese dark mode", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "Mobile interaction acceptance");
  await page.addInitScript(() => { localStorage.setItem("alcuin-locale", "zh"); localStorage.setItem("alcuin-theme", "dark"); });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/studio?thread=new");
  const settings = page.getByRole("button", { name: /^模型与推理强度 · / });
  const panel = page.getByRole("dialog", { name: "模型与推理强度", exact: true });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 568 });
    await settings.tap();
    await expect(panel).toBeInViewport({ ratio: 1 });
    await panel.getByRole("button", { name: /^选择模型 · / }).tap();
    await expect(panel.getByRole("listbox", { name: "选择模型" })).toBeVisible();
    await page.locator(".studio-layout").getByText("Alcuin", { exact: true }).tap();
    await expect(panel).toBeHidden();
    await expect(settings).toHaveAttribute("aria-expanded", "false");
  }
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("composer tools disclose their choices and IME confirmation keeps the unsent draft", async ({ page, isMobile }) => {
  const locale = isMobile ? "zh" : "en";
  await page.addInitScript(value => localStorage.setItem("alcuin-locale", value), locale);
  const writes: string[] = [];
  await page.route("**/v1/threads**", route => {
    if (route.request().method() === "POST") {
      writes.push(route.request().url());
      return route.abort();
    }
    return route.continue();
  });
  await page.goto("/studio?thread=new");
  const composer = page.locator(".studio-composer");
  const input = composer.getByRole("textbox", { name: isMobile ? "消息输入" : "Message input" });
  const send = composer.locator(".send-button");
  await expect(send).toBeDisabled();
  const add = composer.getByRole("button", { name: isMobile ? "添加内容与工具" : "Add content and tools" });
  const label = add.locator(".composer-tool-label");
  await expect(label).toBeHidden();
  await add.click();
  const actions = composer.getByRole("group", { name: isMobile ? "添加内容与工具" : "Add content and tools" });
  await expect(actions).toBeInViewport({ ratio: 1 });
  await expect(actions.getByRole("button").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();
  const settings = composer.getByRole("button", { name: isMobile ? /^模型与推理强度 · / : /^Model and reasoning effort · / });
  await settings.click();
  const panel = composer.getByRole("dialog", { name: isMobile ? "模型与推理强度" : "Model and reasoning effort" });
  await expect(panel).toBeInViewport({ ratio: 1 });
  await expect(panel.getByRole("button", { name: isMobile ? /^选择模型 · / : /^Select model · / })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(settings).toBeFocused();
  await input.fill("输入法草稿");
  await expect(send).toBeEnabled();
  // Safari can report the final IME Enter as non-composing with legacy keyCode 229.
  for (const commit of [{ isComposing: true, keyCode: 13 }, { isComposing: false, keyCode: 229 }]) {
    await input.dispatchEvent("keydown", { key: "Enter", ...commit });
    await expect(input).toHaveValue("输入法草稿");
  }
  await input.fill("");
  await expect(send).toBeDisabled();
  expect(writes).toEqual([]);
});

test("adding a plan keeps the draft and offers an immediate return to chat", async ({ page, isMobile }) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "zh"));
  if (isMobile) await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  const input = page.getByRole("textbox", { name: "消息输入" });
  const add = page.getByRole("button", { name: "添加内容与工具" });
  await input.fill("比较两份方案");
  await expect(page.getByRole("button", { name: "先做计划" })).toBeHidden();
  await add.press("Enter");
  const attach = page.getByRole("button", { name: "添加文件", exact: true });
  await expect(attach).toBeFocused();
  await attach.press("Escape");
  await expect(add).toBeFocused();
  await add.click();
  await page.getByRole("button", { name: "先做计划" }).click();
  const exit = page.getByRole("button", { name: "退出计划模式" });
  await expect(exit).toBeInViewport();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("比较两份方案");
  await expect(page.getByRole("button", { name: "生成任务计划", exact: true })).toBeEnabled();
  await exit.click();
  await expect(page.getByRole("button", { name: "发送消息", exact: true })).toBeEnabled();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("比较两份方案");
  await expect(page).toHaveURL(/thread=new$/);
});

test("expand a long message, edit paragraphs and return to the same draft and selection", async ({ page, isMobile }, info) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "zh"));
  if (isMobile) await page.setViewportSize({ width: 320, height: 620 });
  await page.goto("/");
  const input = page.getByRole("textbox", { name: "消息输入", exact: true });
  const expand = page.getByRole("button", { name: "展开输入框" });
  await input.fill("短消息");
  await expect(expand).toHaveCount(0);
  const paragraphs = ["请帮我整理采访提纲。", "先了解受访者的工作。", "再聊一个具体例子。", "记录可以核实的出处。", "最后留时间补充。"].join("\n");
  await input.fill(paragraphs);
  await expect(expand).toBeInViewport();
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 3));
  await expand.click();
  const dialog = page.getByRole("dialog", { name: "编辑消息" });
  const editor = dialog.getByRole("textbox", { name: "消息草稿" });
  await expect(editor).toBeFocused();
  expect(await editor.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 3]);
  await editor.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length, el.value.length));
  await editor.press("Enter");
  await page.keyboard.insertText("请标明来源。");
  await expect(editor).toHaveValue(paragraphs + "\n请标明来源。");
  await expect(page).toHaveURL(/thread=new$/);
  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 360 });
    const panel = (await dialog.boundingBox())!;
    await expect.poll(async () => (await dialog.boundingBox())!.height).toBeLessThanOrEqual(344);
    expect(panel.width).toBeLessThanOrEqual(320);
    await expect(dialog.getByRole("button", { name: "回到对话" })).toBeInViewport();
    await page.setViewportSize({ width: 320, height: 620 });
  }
  await info.attach("long-message-editor", { body: await page.screenshot(), contentType: "image/png" });
  await editor.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 5, "backward"));
  if (isMobile) await dialog.getByRole("button", { name: "回到对话" }).click();
  else await editor.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(paragraphs + "\n请标明来源。");
  expect(await input.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection])).toEqual([2, 5, "backward"]);
  await page.reload();
  await expect(input).toHaveValue(paragraphs + "\n请标明来源。");
});
