import { expect, test } from "@playwright/test";

test("Quote sources keeps the question editable and repeated passages readable across a retry", async ({ page, request }, info) => {
  const zh = info.project.name === "mobile";
  const api = "http://localhost:8100/v1";
  const headers = { "X-Alcuin-Workspace": "ws_demo" };
  const response = await request.post(api + "/threads", { headers, data: {
    agent_id: "agt_operations", title: "Archive opening hours", context: {},
  } });
  expect(response.status()).toBe(201);
  const thread = await response.json();
  const runs: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url() === api + "/threads/" + thread.id + "/runs") runs.push(req.postDataJSON().input);
  });
  await page.addInitScript((language) => localStorage.setItem("alcuin-locale", language), zh ? "zh" : "en");
  await page.goto(`/studio?thread=${thread.id}`);
  await expect(page.getByRole("textbox", { name: /^(Message input|消息输入)$/ })).toBeVisible();
  const draft = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  const question = (zh ? "档案馆什么时候开放？" : "When does the archive open?") + " [quote-location-fixture]";
  await draft.fill(question);
  const shortcut = page.getByRole("button", { name: zh ? "引用原文" : "Quote sources", exact: true });
  await expect(shortcut).toHaveCount(0);
  await page.getByRole("button", { name: zh ? "添加内容与工具" : "Add content and tools", exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: zh ? "添加文件" : "Attach files", exact: true }).click();
  const repeated = "A second copy is available.";
  const file = { name: "archive-notes.txt", mimeType: "text/plain", buffer: Buffer.from(`First shelf. ${repeated}\nThe archive opens on Friday.\nSecond shelf. ${repeated}`) };
  await (await chooser).setFiles(file);
  await expect(shortcut).toBeEnabled();
  await shortcut.click();
  await expect(draft).toBeFocused();
  const suggested = await draft.inputValue();
  expect(suggested.startsWith(question + "\n\n")).toBe(true);
  expect(suggested).toContain(zh ? "引用块" : "blockquote");
  await shortcut.click();
  await expect(draft).toHaveValue(suggested);
  const amended = suggested + (zh ? "\n用中文回答。" : "\nKeep it brief.");
  await draft.fill(amended);
  expect(runs).toEqual([]);
  await page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true }).click();
  const trigger = page.getByRole("button", { name: zh ? "在附件中查找" : "Find in attachment", exact: true }).nth(2);
  await trigger.click();
  expect(runs).toEqual([amended]);
  const dialog = page.getByRole("dialog", { name: file.name, exact: true });
  const next = dialog.getByRole("button", { name: zh ? "下一个匹配" : "Next match" });
  await expect(dialog.locator("mark")).toHaveText(repeated);
  const first = await dialog.locator("pre").innerHTML();
  let release!: () => void;
  const waitForFailure = new Promise<void>((done) => { release = done; });
  await page.route("**/passages", async (route) => {
    await waitForFailure;
    await route.fulfill({ status: 503, body: "" });
  }, { times: 1 });
  try {
    await next.click();
    await expect(dialog.getByText(zh ? "正在加载第 2 处…" : "Loading match 2…", { exact: true })).toBeVisible();
    await expect(dialog.locator('[aria-busy="true"] mark')).toHaveText(repeated);
    await expect(next).toBeFocused();
    expect(await dialog.locator("pre").innerHTML()).toBe(first);
  } finally {
    release();
  }
  await expect(dialog.getByRole("alert")).toContainText(zh ? "仍显示第 1 处" : "Showing match 1");
  expect(await dialog.locator("pre").innerHTML()).toBe(first);
  await dialog.getByRole("button", { name: zh ? "重新查找" : "Retry lookup" }).click();
  await expect(dialog.getByText(zh ? "第 2 处，共 2 处" : "2 of 2", { exact: true })).toBeVisible();
  expect(await dialog.locator("pre").innerHTML()).not.toBe(first);
  await expect(next).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});
