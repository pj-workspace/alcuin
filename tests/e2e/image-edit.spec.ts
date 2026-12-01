import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Locator } from "@playwright/test";
import type { AttachmentResource, Run, Thread, ThreadDetail } from "@alcuin/contracts";

const api = "http://localhost:8100/v1";
const workspace = { "X-Alcuin-Workspace": "ws_demo" };
const fixture = "apps/api/tests/fixtures/";

async function expectWidth(container: Locator, width: number) {
  await expect.poll(() => container.locator("img:visible").evaluateAll(images =>
    images.map(image => (image as HTMLImageElement).naturalWidth))).toContain(width);
}

test("edit a sent image, compare the result and trace the manually sent edit to its original", async ({ page, request }, info) => {
  test.setTimeout(75_000);
  const zh = info.project.name === "mobile";
  const prompt = zh ? "把这只蓝色陶杯的照片改为黑白。" : "Make the blue cup photograph black and white.";
  const title = zh ? "编辑这张图" : "Edit this image";
  const preview = zh ? "预览 " : "Preview ";
  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "dark" : "light");
  }, zh);
  await page.emulateMedia({ colorScheme: zh ? "dark" : "light", reducedMotion: zh ? "reduce" : "no-preference" });
  await page.setExtraHTTPHeaders({ "X-E2E-Image-Provider": "fixture" });
  const created = await request.post(api + "/threads", {
    headers: workspace, data: { agent_id: "agt_operations", title: "Monochrome cup " + randomUUID(), context: {} },
  });
  expect(created.status()).toBe(201);
  const thread = await created.json() as Thread;
  const threadUrl = api + "/threads/" + thread.id;
  const edits: string[] = [];
  let sends = 0;
  page.on("request", req => {
    if (req.method() !== "POST") return;
    if (req.url().endsWith("/image-edits")) edits.push(req.url());
    if (req.url() === threadUrl + "/runs") sends++;
  });
  await page.goto("/studio?thread=" + thread.id);
  await expect(page.locator("html")).toHaveAttribute("data-theme", zh ? "dark" : "light");
  const composer = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  async function send(text: string, attachmentId: string) {
    await composer.fill(text);
    const sending = page.waitForResponse(res => res.url() === threadUrl + "/runs" && res.request().method() === "POST");
    await page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true }).click();
    const sent = await sending;
    expect(sent.status()).toBe(202);
    expect(sent.request().postDataJSON()).toMatchObject({ input: text, attachment_ids: [attachmentId] });
    const run = await sent.json() as Run;
    await expect.poll(async () => (await (await request.get(api + "/runs/" + run.id, { headers: workspace })).json()).status).toBe("completed");
  }
  const uploading = page.waitForResponse(res => res.url() === api + "/attachments" && res.request().method() === "POST");
  await page.locator('.composer input[type="file"][multiple]').setInputFiles(fixture + "blue-cup.jpg");
  const uploaded = await uploading;
  expect(uploaded.ok()).toBeTruthy();
  const original = await uploaded.json() as AttachmentResource;
  await send(zh ? "这是原图。" : "Here is the original.", original.id);
  const draft = zh ? "请看看黑白效果。" : "Review the monochrome edit.";
  await composer.fill(draft);
  const openEditor = async () => {
    await page.getByRole("button", { name: preview + original.name, exact: true }).click();
    await page.getByRole("dialog", { name: original.name, exact: true }).getByRole("button", { name: title, exact: true }).click();
  };
  await openEditor();
  const dialog = page.getByRole("dialog", { name: title, exact: true });
  const generate = dialog.getByRole("button", { name: zh ? "生成修改图" : "Generate edit", exact: true });
  await expect(generate).toBeDisabled();
  await dialog.getByRole("textbox", { name: zh ? "修改要求" : "Requested change" }).fill(prompt);
  const screenshot = (name: string) => page.screenshot({ path: info.outputPath(name), scale: "css", animations: "disabled" });
  await screenshot("edit-description.png");
  expect(edits).toEqual([]);
  const url = threadUrl + "/attachments/" + original.id + "/image-edits";
  const editing = page.waitForResponse(res => res.url() === url && res.request().method() === "POST");
  await generate.click();
  const edited = await editing;
  expect(edited.request().postDataJSON()).toEqual({ prompt });
  expect(edited.status()).toBe(201);
  const { attachment } = await edited.json() as { attachment: AttachmentResource };
  expect(attachment.generation).toMatchObject({ prompt, source: { thread_id: thread.id, attachment_id: original.id, name: original.name } });
  const toggle = (name: string) => dialog.getByRole("group").getByRole("button", { name, exact: true });
  await toggle(zh ? "原图" : "Original").click();
  await expect(toggle(zh ? "原图" : "Original")).toHaveAttribute("aria-pressed", "true");
  await expectWidth(dialog, 1024);
  await screenshot("edit-original.png");
  await toggle(zh ? "修改后" : "Edited").click();
  await expect(toggle(zh ? "修改后" : "Edited")).toHaveAttribute("aria-pressed", "true");
  await expectWidth(dialog, 320);
  const compareButton = toggle(zh ? "修改后" : "Edited");
  await expect(compareButton).toBeInViewport({ ratio: 1 });
  const toggleBox = await compareButton.boundingBox();
  const footerBox = await dialog.locator("footer").boundingBox();
  expect(toggleBox!.y + toggleBox!.height + 4).toBeLessThanOrEqual(footerBox!.y);
  await screenshot("edit-result.png");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  const originalPreview = page.getByRole("dialog", { name: original.name, exact: true });
  if (await originalPreview.isVisible()) await page.keyboard.press("Escape");
  await openEditor();
  await expectWidth(dialog, 320);
  const attach = dialog.getByRole("button", { name: zh ? "附加到草稿" : "Attach to draft" });
  await page.reload();
  await openEditor();
  await expectWidth(dialog, 320);
  const originalToggle = toggle(zh ? "原图" : "Original");
  const editedToggle = toggle(zh ? "修改后" : "Edited");
  await originalToggle.click();
  await expectWidth(dialog, 1024);
  await editedToggle.click();
  await expectWidth(dialog, 320);
  expect(edits).toEqual([url]);
  if (zh) {
    for (const action of [attach, originalToggle, editedToggle]) {
      const bounds = await action.boundingBox();
      expect(bounds?.height).toBeGreaterThanOrEqual(44);
      expect(bounds?.width).toBeGreaterThanOrEqual(44);
    }
  }
  await expect(attach).toBeInViewport();
  await attach.click();
  await expect(composer).toHaveValue(draft);
  await expect(page.getByRole("list", { name: zh ? "已添加文件" : "Attached files" })).toContainText(attachment.name);
  expect(sends).toBe(1);
  await send(draft, attachment.id);
  await page.reload();
  const detail = await (await request.get(threadUrl, { headers: workspace })).json() as ThreadDetail;
  const userMessages = detail.messages.filter(message => message.role === "user");
  expect(userMessages.map(message => message.parts.filter(part => part.type === "attachment").map(part => part.attachment_id)))
    .toEqual([[original.id], [attachment.id]]);
  const content = async (id: string) => {
    const response = await request.get(api + "/attachments/" + id + "/content", { headers: workspace });
    expect(response.ok()).toBeTruthy();
    return response.body();
  };
  expect(await content(original.id)).toEqual(await readFile(fixture + "blue-cup.jpg"));
  expect(await content(attachment.id)).toEqual(await readFile(fixture + "monochrome-cup.jpg"));
  await page.getByRole("button", { name: preview + attachment.name, exact: true }).click();
  const editedPreview = page.getByRole("dialog", { name: attachment.name, exact: true });
  await expectWidth(editedPreview, 320);
  await screenshot("edit-source.png");
  const originalUrl = api + "/attachments/" + original.id + "/content";
  const digest = createHash("sha256").update(await readFile(fixture + "blue-cup.jpg")).digest("hex");
  let mismatch = false;
  await page.route(originalUrl, async route => {
    if (route.request().method() === "GET" && mismatch) {
      return route.fulfill({ status: 412, headers: { "Access-Control-Allow-Origin": "*" }, json: { detail: "Original image digest mismatch" } });
    }
    await route.continue();
  });
  const viewOriginal = editedPreview.getByRole("button", { name: (zh ? "查看原图 · " : "View original · ") + original.name });
  const back = originalPreview.getByRole("button", { name: zh ? "返回修改后的图" : "Back to edited image" });
  for (const reject of [false, true, false]) {
    mismatch = reject;
    const reading = page.waitForResponse(res => res.url() === originalUrl && res.request().method() === "GET");
    await viewOriginal.click();
    const read = await reading;
    expect(await read.request().headerValue("X-Alcuin-Expected-SHA256")).toBe(digest);
    expect(read.status()).toBe(reject ? 412 : 200);
    if (reject) {
      await expect(originalPreview.getByRole("alert")).toContainText(zh ? "原图与修改时的记录不符" : /original.*(match|changed)/i);
      await expect(originalPreview.locator("img")).toHaveCount(0);
      await screenshot("edit-original-mismatch.png");
    } else {
      await expectWidth(originalPreview, 1024);
    }
    await back.click();
    await expectWidth(editedPreview, 320);
  }
  expect(edits).toEqual([url]);
  expect(sends).toBe(2);
});
