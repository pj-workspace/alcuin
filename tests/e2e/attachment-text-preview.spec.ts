import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test("large Markdown retries a bounded UTF-8 preview and downloads the full original on demand", async ({ page, request }, info) => {
  const zh = info.project.name === "mobile";
  const api = "http://localhost:8100/v1";
  const headers = { "X-Alcuin-Workspace": "ws_demo" };
  const response = await request.post(api + "/threads", {
    headers, data: { agent_id: "agt_operations", title: "Bounded Markdown preview", context: {} },
  });
  expect(response.status()).toBe(201);
  const thread = await response.json();
  await page.addInitScript((locale) => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  const reads: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "GET" && /^\/v1\/attachments\/[^/]+\/content$/.test(new URL(req.url()).pathname)) reads.push(req.url());
  });
  await page.goto(`/studio?thread=${thread.id}`);
  await expect(page.getByRole("textbox", { name: /^(Message input|消息输入)$/ })).toBeVisible();
  const limit = 64 * 1024;
  const heading = "# 资料\n**literal Markdown** <em>literal HTML</em>\n";
  // The final byte of the preview is the first byte of the three-byte character 界.
  const complete = heading + "x".repeat(limit - Buffer.byteLength(heading) - 1);
  const original = Buffer.from(complete + "界\n仅在完整下载中可见。\n");
  const name = "资料记录.md";
  await page.getByRole("button", { name: zh ? "添加内容与工具" : "Add content and tools", exact: true }).click();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: zh ? "添加文件" : "Attach files", exact: true }).click(),
  ]);
  const upload = page.waitForResponse((res) => res.url() === api + "/attachments" && res.request().method() === "POST");
  await chooser.setFiles({ name, mimeType: "text/markdown", buffer: original });
  const uploaded = await upload;
  expect(uploaded.status()).toBe(201);
  const attachment = await uploaded.json();
  const fullURL = `${api}/attachments/${attachment.id}/content`;
  const previewURL = fullURL + "?preview=true";
  let failFirst = true;
  await page.route((url) => url.href === previewURL, (route) => {
    if (route.request().method() === "GET" && failFirst) {
      failFirst = false;
      return route.abort("failed");
    }
    return route.continue();
  });
  const trigger = page.getByRole("button", { name: (zh ? "预览 " : "Preview ") + name, exact: true });
  await expect(trigger).toBeEnabled();
  const card = page.getByRole("listitem").filter({ has: trigger });
  const filename = card.getByText(name, { exact: true });
  await expect(filename).toBeVisible();
  await expect(card.locator("small")).toContainText(zh ? "就绪" : "Ready");
  const quote = page.getByRole("button", { name: zh ? "引用原文" : "Quote sources", exact: true });
  await expect(quote).toBeVisible();
  for (const control of [filename, quote]) {
    expect(await control.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  if (zh) {
    const remove = card.getByRole("button", { name: "移除 " + name, exact: true });
    for (const control of [trigger, remove, quote]) {
      await expect.poll(async () => {
        const box = await control.boundingBox();
        return box ? Math.min(box.width, box.height) : 0;
      }).toBeGreaterThanOrEqual(44);
    }
  }
  expect(reads).toEqual([]);
  await trigger.click();
  const dialog = page.getByRole("dialog", { name, exact: true });
  await expect(dialog.getByRole("alert")).toBeVisible();
  expect(reads).toEqual([previewURL]);

  const retry = page.waitForResponse((res) => res.url() === previewURL && res.request().method() === "GET");
  await dialog.getByRole("button", { name: (zh ? "重试 " : "Retry ") + name, exact: true }).click();
  const bounded = await retry;
  expect(bounded.status()).toBe(200);
  expect(bounded.headers()["x-alcuin-preview-truncated"]).toBe("true");
  const bytes = await bounded.body();
  expect(bytes.byteLength).toBeLessThanOrEqual(limit);
  expect(bytes.equals(original.subarray(0, bytes.length))).toBe(true);
  const pre = dialog.locator("pre");
  await expect(pre).toBeVisible();
  expect(await pre.textContent()).toBe(complete);
  await expect(pre.locator("em, strong, h1")).toHaveCount(0);
  await expect(dialog).toContainText(zh ? "预览仅显示前 64 KiB" : "Showing the first 64 KiB");
  expect(reads).toEqual([previewURL, previewURL]);

  const [download, full] = await Promise.all([
    page.waitForEvent("download"),
    page.waitForResponse((res) => res.url() === fullURL && res.request().method() === "GET"),
    dialog.getByRole("button", { name: (zh ? "下载 " : "Download ") + name, exact: true }).click(),
  ]);
  expect(full.status()).toBe(200);
  expect(download.suggestedFilename()).toBe(name);
  const downloaded = info.outputPath(name);
  await download.saveAs(downloaded);
  expect((await readFile(downloaded)).equals(original)).toBe(true);
  expect(reads).toEqual([previewURL, previewURL, fullURL]);
});

test("attaching the first file keeps the new chat writing area in place", async ({ page, isMobile }) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.setViewportSize({ width: isMobile ? 390 : 1280, height: 820 });
  await page.goto("/");
  const input = page.getByRole("textbox", { name: "Message input" });
  await expect(input).toBeVisible();
  const before = (await input.boundingBox())!;
  await page.getByRole("button", { name: "Add content and tools" }).click();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"), page.getByRole("button", { name: "Attach files", exact: true }).click(),
  ]);
  await chooser.setFiles({ name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("Review the interview notes.") });
  const remove = page.getByRole("button", { name: "Remove notes.md", exact: true });
  await expect(page.getByRole("button", { name: "Quote sources", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Conversation starters" })).toBeHidden();
  const after = (await input.boundingBox())!;
  expect(Math.abs(after.y - before.y)).toBeLessThan(110);
  expect(Math.abs(after.width - before.width)).toBeLessThan(2);
  await remove.click();
  await expect(page.getByRole("group", { name: "Conversation starters" })).toBeVisible();
  await expect(page).toHaveURL(/thread=new$/);
});
