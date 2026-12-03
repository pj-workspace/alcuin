import { expect, test } from "@playwright/test";

const api = "http://localhost:8100/v1";
const imageName = "draft-pixel.png";
const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOIaNwAAAK+AYpCeP1jAAAAAElFTkSuQmCC";

for (const textOnly of [false, true]) {
  test(textOnly ? "a text-only catalog explains how to resolve an attached image" : "the composer recovers an image draft by switching to a compatible model", async ({ page, request, isMobile }, info) => {
    const headers = { "x-alcuin-workspace": `ws_image_recovery_${info.project.name}_${textOnly ? "text" : "mixed"}` };
    await page.route(`${api}/**`, async route => {
      const scopedHeaders = { ...route.request().headers(), ...headers };
      if (textOnly && new URL(route.request().url()).pathname === "/v1/providers") {
        const response = await route.fetch({ headers: scopedHeaders });
        const catalog = await response.json();
        for (const provider of catalog) {
          provider.input_modalities = ["text"];
          for (const model of provider.models) model.input_modalities = ["text"];
        }
        return route.fulfill({ response, json: catalog });
      }
      return route.continue({ headers: scopedHeaders });
    });
    await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), isMobile ? "zh" : "en");
    await page.goto("/studio?thread=new");
    const input = page.getByRole("textbox", { name: isMobile ? "消息输入" : "Message input", exact: true });
    const panel = page.getByRole("dialog", { name: isMobile ? "模型与推理强度" : "Model and reasoning effort" });
    const modelChip = page.getByRole("button", { name: isMobile ? /^模型与推理强度 · / : /^Model and reasoning effort · / });
    await modelChip.click();
    await panel.getByRole("button", { name: isMobile ? /^选择模型 · / : /^Select model · / }).click();
    await panel.getByRole("option", { name: "DeepSeek Pro", exact: true }).click();
    await modelChip.click();
    await expect(panel).toBeHidden();
    const draft = "Describe the attached pixel.";
    await input.fill(draft);
    const uploading = page.waitForResponse(res => res.url() === api + "/attachments" && res.request().method() === "POST");
    await input.evaluate((el, { pixel, imageName }) => {
      const clipboardData = new DataTransfer();
      const bytes = Uint8Array.from(atob(pixel), character => character.charCodeAt(0));
      clipboardData.items.add(new File([bytes], imageName, { type: "image/png" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    }, { pixel, imageName });
    const uploaded = await uploading;
    expect(uploaded.ok()).toBe(true);
    const attachment = await uploaded.json();
    const attached = page.getByRole("list", { name: isMobile ? "已添加文件" : "Attached files" });
    await expect(attached).toContainText(imageName);
    const send = page.locator(".send-button");
    await expect(send).toBeDisabled();
    const dispatched: string[] = [];
    page.on("request", req => { if (req.method() === "POST" && /\/runs$/.test(req.url())) dispatched.push(req.url()); });
    await input.press("Enter");
    const recover = page.getByRole("button", { name: isMobile ? "选择读图模型" : "Choose an image model", exact: true });
    if (textOnly) {
      await expect(recover).toHaveCount(0);
      await expect(page.locator(".composer")).toContainText(isMobile ? /移除.*图片/ : /remove .*image/i);
      await expect(input).toHaveValue(draft);
      expect(dispatched).toEqual([]);
      return;
    }
    await recover.click();
    const list = panel.getByRole("listbox");
    await expect(list.getByRole("option", { name: "DeepSeek Pro", exact: true })).toBeDisabled();
    await expect(list.getByRole("option", { name: "DeepSeek Pro", exact: true })).toHaveAccessibleDescription(isMobile ? "仅支持文本" : "Text only");
    await expect(list.getByRole("option", { name: "DeepSeek Flash", exact: true })).toBeDisabled();
    await expect(list.getByRole("option", { name: isMobile ? /^默认/ : /^Default/ })).toBeEnabled();
    await list.getByRole("option", { name: "DeepSeek Vision Flash", exact: true }).click();
    await modelChip.click();
    await expect(panel).toBeHidden();
    await expect(recover).toHaveCount(0);
    await expect(input).toHaveValue(draft);
    await expect(attached).toContainText(imageName);
    await expect(send).toBeEnabled();
    expect(dispatched).toEqual([]);
    const sending = page.waitForResponse(res => /\/threads\/[^/]+\/runs$/.test(res.url()) && res.request().method() === "POST");
    await send.click();
    const response = await sending;
    expect(response.status()).toBe(202);
    expect(response.request().postDataJSON()).toMatchObject({ input: draft, attachment_ids: [attachment.id] });
    const run = await response.json();
    await expect.poll(async () => {
      const snapshot = await request.get(`${api}/runs/${run.id}`, { headers });
      return (await snapshot.json()).events.find((event: { type: string }) => event.type === "run.started")?.payload;
    }).toMatchObject({ provider: "deepseek", model: "deepseek-v4-flash-vision-exp" });
    const thread = await request.get(`${api}/threads/${run.thread_id}`, { headers });
    expect((await thread.json()).messages).toContainEqual(expect.objectContaining({
      role: "user", parts: expect.arrayContaining([expect.objectContaining({ type: "attachment", attachment_id: attachment.id })]),
    }));
  });
}
