import type { ProviderStatus } from "@alcuin/sdk";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { AttachmentResource, BootstrapPayload, Run, Thread, ThreadDetail } from "@alcuin/contracts";

const prompt = "A blue ceramic cup on a sunlit table";
const model = "gpt-image-2.6-flare";
const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" };
const attachment = {
  id: "att_e2e_generated", workspace_id: "ws_demo", kind: "image", name: "generated-cup.jpg",
  media_type: "image/jpeg", status: "ready", created_at: "2026-09-08T12:00:00Z",
  expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), generation: { provider: "openai", model, prompt },
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "wait" });
});

const api = "http://localhost:8100/v1";
const workspace = { "X-Alcuin-Workspace": "ws_demo" };

async function openPanel(page: Page, zh: boolean) {
  const title = zh ? "生成图片" : "Generate an image";
  await page.getByRole("button", { name: zh ? "添加内容与工具" : "Add content and tools" }).click();
  await page.getByRole("button", { name: title, exact: true }).click();
  return page.getByRole("dialog", { name: title, exact: true });
}

test("an explicit generation survives hiding and refresh, then binds to the manually sent message", async ({ page, request }, info) => {
  test.setTimeout(75_000);
  const zh = info.project.name === "mobile";
  const original = zh ? "一只蓝色陶杯\n    木桌上的斜阳。" : "A blue ceramic cup\n    in afternoon sunlight.";
  const question = zh ? "请描述这只杯子的颜色。" : "Describe the color of this cup.";
  const thread = await request.post(api + "/threads", {
    headers: workspace, data: { agent_id: "agt_operations", title: "Cup study " + randomUUID(), context: {} },
  });
  expect(thread.status()).toBe(201);
  const { id } = await thread.json() as Thread;
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setExtraHTTPHeaders({ "X-E2E-Image-Provider": "fixture" });
  let submitted = 0;
  let generations = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  page.on("request", req => {
    if (req.method() === "POST" && req.url().endsWith("/runs")) submitted++;
  });
  await page.route(api + "/media/images", async route => {
    if (route.request().method() === "POST") {
      generations++;
      expect(route.request().postDataJSON()).toEqual({ prompt: original });
      await gate;
    }
    await route.continue();
  });
  await page.goto("/studio?thread=" + id);
  const composer = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  await composer.fill(question);
  let dialog = await openPanel(page, zh);
  const generate = dialog.getByRole("button", { name: zh ? "生成图片" : "Generate image", exact: true });
  await expect(generate).toBeDisabled();
  const input = dialog.getByRole("textbox");
  await input.fill(original);
  expect(generations).toBe(0);
  await page.screenshot({ path: info.outputPath("image-description.png"), scale: "css", animations: "disabled" });
  const saved = page.waitForResponse(res => res.url() === api + "/media/images" && res.request().method() === "POST");
  await generate.click();
  try {
    await expect.poll(() => generations).toBe(1);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(composer).toHaveValue(question);
    dialog = await openPanel(page, zh);
    await expect(dialog.getByRole("button", { name: /Generating image|正在生成图片/ })).toBeDisabled();
    if (zh) {
      expect(await dialog.evaluate(node => node.getAnimations({ subtree: true })
        .filter(animation => animation.effect?.getTiming().iterations === Infinity).length)).toBe(0);
    }
    await page.screenshot({ path: info.outputPath("image-waiting.png"), scale: "css", animations: "disabled" });
  } finally {
    release();
  }
  const response = await saved;
  expect(response.status()).toBe(201);
  const result = await response.json() as { attachment: AttachmentResource; model: string; prompt: string };
  expect(result.attachment.generation).toMatchObject({ model: result.model, prompt: original });
  await expect(dialog.getByRole("img", { name: /木桌上的斜阳|afternoon sunlight/ })).toBeVisible();
  const savedImages = await page.evaluate(() => Object.entries(sessionStorage)
    .filter(([key]) => key.startsWith("alcuin:generated-image:")).map(([, value]) => value));
  expect(savedImages).toEqual([result.attachment.id]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await expect(composer).toHaveValue(question);
  dialog = await openPanel(page, zh);
  const image = dialog.getByRole("img", { name: /木桌上的斜阳|afternoon sunlight/ });
  await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBe(1024);
  await expect(dialog.getByText(result.model, { exact: true })).toBeVisible();
  await expect(dialog.getByText(/木桌上的斜阳|afternoon sunlight/)).toHaveJSProperty("textContent", original);
  const attach = dialog.getByRole("button", { name: zh ? "附加到草稿" : "Attach to draft" });
  const download = dialog.getByRole("link", { name: zh ? "下载图片" : "Download image" });
  await expect(attach).toBeEnabled();
  if (zh) {
    for (const element of [image, download, attach]) await expect(element).toBeInViewport({ ratio: 0.99 });
    const thumbnail = (await image.boundingBox())!;
    const controls = (await attach.boundingBox())!;
    expect(thumbnail.width).toBeGreaterThan(120);
    expect(Math.abs(thumbnail.width - thumbnail.height)).toBeLessThan(2);
    expect(thumbnail.y + thumbnail.height).toBeLessThanOrEqual(controls.y);
  }
  await page.screenshot({ path: info.outputPath("image-result.png"), scale: "css", animations: "disabled" });
  await dialog.getByRole("button", { name: zh ? "调整描述" : "Edit description" }).click();
  const editor = dialog.getByRole("textbox", { name: zh ? "图片描述" : "Image description" });
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(original);
  await editor.fill(original + (zh ? " 加上一只勺子。" : " Add a spoon."));
  await dialog.getByRole("button", { name: zh ? "返回图片" : "Back to image" }).click();
  await expect(dialog.getByText(/木桌上的斜阳|afternoon sunlight/)).toHaveJSProperty("textContent", original);
  const downloading = page.waitForEvent("download");
  await download.click();
  const file = await downloading;
  expect(file.suggestedFilename()).toBe(result.attachment.name);
  expect(await file.failure()).toBeNull();
  expect(generations).toBe(1);
  await attach.click();
  await expect(dialog).toHaveCount(0);
  await expect(composer).toHaveValue(question);
  await expect(page.getByRole("list", { name: zh ? "已添加文件" : "Attached files" })).toContainText(result.attachment.name);
  expect(submitted).toBe(0);
  const sending = page.waitForResponse(res => res.url() === api + "/threads/" + id + "/runs" && res.request().method() === "POST");
  await page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true }).click();
  const sent = await sending;
  expect(sent.status()).toBe(202);
  expect(sent.request().postDataJSON()).toMatchObject({ input: question, attachment_ids: [result.attachment.id] });
  const run = await sent.json() as Run;
  await expect.poll(async () => (await (await request.get(api + "/runs/" + run.id, { headers: workspace })).json()).status, { timeout: 20_000 }).toBe("completed");
  const detail = await request.get(api + "/threads/" + id, { headers: workspace });
  const history = await detail.json() as ThreadDetail;
  const messages = history.messages.filter(message => message.role === "user");
  expect(messages).toHaveLength(1);
  expect(messages[0]!.parts).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "attachment", attachment_id: result.attachment.id }),
    expect.objectContaining({ type: "text", text: question }),
  ]));
  await page.reload();
  await page.getByRole("button", { name: (zh ? "预览 " : "Preview ") + result.attachment.name }).click();
  const preview = page.getByRole("dialog", { name: result.attachment.name });
  const source = preview.getByRole("region", { name: zh ? "AI 生成" : "AI-generated" });
  await expect(source).toContainText(result.model);
  await expect(source.getByRole("definition")).toHaveJSProperty("textContent", original);
  await page.screenshot({ path: info.outputPath("image-sent-source.png"), scale: "css", animations: "disabled" });
  expect(generations).toBe(1);
  expect(submitted).toBe(1);
});

test("Chinese dark mode keeps image actions within a 320px touch viewport", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "Narrow-screen touch acceptance");
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  await page.addInitScript(() => {
    localStorage.setItem("alcuin-theme", "dark");
    localStorage.setItem("alcuin-locale", "zh");
  });
  await page.setExtraHTTPHeaders({ "X-E2E-Image-Provider": "fixture" });
  await page.goto("/studio?thread=new");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await page.evaluate(() => window.innerWidth)).toBe(320);
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: no-preference)").matches)).toBe(true);
  const dialog = await openPanel(page, true);
  await expect(dialog).toHaveCSS("animation-name", "image-dialog-in");
  const description = "一只蓝色陶杯，摆在午后阳光照过的木桌上。";
  await dialog.getByRole("textbox", { name: "图片描述" }).fill(description);
  await dialog.getByRole("button", { name: "生成图片", exact: true }).click();
  const image = dialog.getByRole("img", { name: description, exact: true });
  const attach = dialog.getByRole("button", { name: "附加到草稿" });
  const download = dialog.getByRole("link", { name: "下载图片" });
  await expect(attach).toBeEnabled();
  await expect(image).toBeInViewport({ ratio: 1 });
  const boxes = [];
  for (const control of [dialog.getByRole("button", { name: "关闭图片生成器" }),
    dialog.getByRole("button", { name: "调整描述" }), download, attach]) {
    await expect(control).toBeInViewport({ ratio: 1 });
    const box = (await control.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    for (const other of boxes) {
      expect(box.x >= other.x + other.width || other.x >= box.x + box.width
        || box.y >= other.y + other.height || other.y >= box.y + box.height).toBeTruthy();
    }
    boxes.push(box);
  }
  await dialog.evaluate(async node => {
    await Promise.all(node.getAnimations({ subtree: true }).map(animation => animation.finished));
  });
  await page.screenshot({ path: info.outputPath("dark-narrow-result.png"), scale: "css", animations: "disabled" });
});

test("an unavailable image provider removes the creation entry", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  // Keep other provider capabilities available to exercise the menu with image creation disabled.
  await page.setExtraHTTPHeaders({ "X-E2E-Image-Provider": "fixture" });
  await page.route(api + "/providers", async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const providers = await response.json() as ProviderStatus[];
    await route.fulfill({ response, json: providers.map(provider => ({ ...provider, image_generation: false })) });
  });
  const providerRead = page.waitForResponse(res => res.url() === api + "/providers" && res.request().method() === "GET");
  await page.goto("/studio?thread=new");
  expect((await providerRead).status()).toBe(200);
  await expect(page.getByRole("textbox", { name: /^(Message input|消息输入)$/ })).toBeVisible();
  await page.getByRole("button", { name: "Add content and tools" }).click();
  await expect(page.getByRole("button", { name: "Generate an image", exact: true })).toHaveCount(0);
});

async function openGenerator(page: Page, supportsImages: boolean) {
  const modalities = supportsImages ? ["text", "image"] : ["text"];
  const chatModel = supportsImages ? "gpt-4.1-mini" : "text-test";
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.route("**/v1/bootstrap", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const data: BootstrapPayload = await response.json();
    for (const agent of data.agents) agent.definition.model = { ...agent.definition.model, provider: "openai-compatible", model: chatModel };
    await route.fulfill({ response, json: data });
  });
  await page.route("**/v1/providers", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ headers, status: 204 });
    await route.fulfill({ headers, json: [{
      id: "openai-compatible", configured: true, image_generation: true, base_url: "https://api.openai.com/v1",
      protocol: "chat_completions", default_model: chatModel, input_modalities: modalities,
      models: [{ id: chatModel, label: chatModel, tier: "standard", input_modalities: modalities, reasoning_efforts: ["none"] }],
    }] });
  });
  await page.goto("/studio?thread=new");
  return openPanel(page, false);
}

for (const supportsImages of [true, false]) {
  test(`generated image can be previewed and downloaded in a ${supportsImages ? "vision" : "text-only"} conversation`, async ({ page }) => {
    const jpeg = await readFile("apps/api/tests/fixtures/blue-cup.jpg");
    let releaseFirst!: () => void;
    const firstResponse = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let generations = 0;
    let contentRequests = 0;
    const unexpectedPosts: string[] = [];
    await page.route(/\/v1\/(runs|threads|attachments)(\/[^?]*)?(\?.*)?$/, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      unexpectedPosts.push(route.request().url());
      await route.abort();
    });
    await page.route("**/v1/media/images", async (route) => {
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      expect(route.request().method()).toBe("POST");
      expect(route.request().postDataJSON()).toEqual({ prompt });
      generations++;
      if (generations === 1) {
        await firstResponse;
        return route.fulfill({ status: 503, headers, json: { detail: "Unavailable" } });
      }
      await route.fulfill({ status: 201, headers, json: { model, prompt, attachment: { ...attachment, size_bytes: jpeg.length } } });
    });
    await page.route("**/v1/attachments/att_e2e_generated/content", async (route) => {
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      contentRequests++;
      if (contentRequests === 1) return route.fulfill({ status: 503, headers, body: "" });
      await route.fulfill({ headers, contentType: "image/jpeg", body: jpeg });
    });

    const dialog = await openGenerator(page, supportsImages);
    expect(generations).toBe(0);
    const generate = dialog.getByRole("button", { name: "Generate image", exact: true });
    await expect(generate).toBeDisabled();
    await dialog.getByRole("textbox", { name: "Image description" }).fill(prompt);
    await generate.click();
    try {
      await expect(dialog.getByRole("button", { name: "Generating image…" })).toBeDisabled();
    } finally {
      releaseFirst();
    }
    await expect(dialog.getByRole("alert")).toContainText("Image generation failed");
    expect(generations).toBe(1);
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(dialog.getByRole("alert")).toContainText("Your image was saved");
    await dialog.getByRole("button", { name: "Reload preview" }).click();
    const image = dialog.getByRole("img", { name: prompt });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((node) => (node as HTMLImageElement).naturalWidth)).toBe(1024);
    await expect(dialog.getByText(model, { exact: true })).toBeVisible();
    await expect(dialog.getByText(prompt, { exact: true })).toBeVisible();
    const downloadEvent = page.waitForEvent("download");
    await dialog.getByRole("link", { name: "Download image" }).click();
    expect((await downloadEvent).suggestedFilename()).toBe(attachment.name);
    const attach = dialog.getByRole("button", { name: "Attach to draft" });
    if (supportsImages) {
      await attach.click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("list", { name: "Attached files" })).toContainText(attachment.name);
    } else {
      await expect(attach).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("list", { name: "Attached files" })).toHaveCount(0);
    }
    expect(generations).toBe(2);
    expect(contentRequests).toBe(2);
    expect(unexpectedPosts).toEqual([]);
  });
}

test("reopened thread fetches image provenance only when its preview opens", async ({ page, request }) => {
  test.setTimeout(60_000);
  const api = "http://localhost:8100/v1";
  const workspace = { "X-Alcuin-Workspace": "ws_demo" };
  const original = "A blue ceramic cup\n    on a sunlit table.\nPreserve the glaze.";
  const threadResponse = await request.post(api + "/threads", {
    headers: workspace, data: { agent_id: "agt_operations", title: "Image provenance " + randomUUID(), context: {} },
  });
  expect(threadResponse.status()).toBe(201);
  const thread = await threadResponse.json() as Thread;
  const bytes = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 32;
    return canvas.toDataURL("image/png").split(",")[1]!;
  }), "base64");
  const images: AttachmentResource[] = [];
  for (const name of ["cup.png", "upload.png", "unavailable.png"]) {
    const response = await request.post(api + "/attachments", { headers: workspace, multipart: {
      file: { name, mimeType: "image/png", buffer: bytes }, upload_id: randomUUID(),
    } });
    expect(response.ok()).toBeTruthy();
    images.push(await response.json());
  }
  const runResponse = await request.post(api + "/threads/" + thread.id + "/runs", {
    headers: workspace, data: { input: "Describe the images", attachment_ids: images.map((image) => image.id) },
  });
  expect(runResponse.status()).toBe(202);
  const run = await runResponse.json() as Run;
  await expect.poll(async () => (await (await request.get(api + "/runs/" + run.id, { headers: workspace })).json()).status)
    .toBe("completed");

  // The browser reopens a persisted run and uses real image bytes. Only generated provenance and the failed read are simulated.
  const metadataReads: string[] = [];
  let sourceRecovered = false;
  for (const [index, image] of images.entries()) {
    await page.route(api + "/attachments/" + image.id, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      metadataReads.push(image.id);
      if (index === 2 && !sourceRecovered) return route.fulfill({ status: 503, headers, json: { detail: "Unavailable" } });
      if (index === 1) return route.continue();
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), generation: { provider: "openai", model, prompt: original } } });
    });
  }
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/studio?thread=" + thread.id);
  for (const image of images) await expect(page.getByRole("button", { name: "Preview " + image.name })).toBeEnabled();
  await page.reload();
  for (const image of images) await expect(page.getByRole("button", { name: "Preview " + image.name })).toBeEnabled();
  expect(metadataReads).toEqual([]);

  for (const [index, image] of images.entries()) {
    const response = page.waitForResponse((item) => item.url() === api + "/attachments/" + image.id && item.request().method() === "GET");
    await page.getByRole("button", { name: "Preview " + image.name }).click();
    expect((await response).status()).toBe(index === 2 ? 503 : 200);
    const preview = page.getByRole("dialog", { name: image.name });
    await expect(preview.getByRole("img", { name: image.name })).toBeVisible();
    const source = preview.getByRole("region", { name: "AI-generated" });
    if (index === 2) {
      await expect(preview.getByRole("alert")).toHaveText("Image source is temporarily unavailable");
      await expect(source).toHaveCount(0);
      sourceRecovered = true;
      const retry = page.waitForResponse(item => item.url() === api + "/attachments/" + image.id && item.request().method() === "GET");
      await preview.getByRole("button", { name: "Reload image source" }).click();
      expect((await retry).status()).toBe(200);
      await expect(preview.getByRole("alert")).toHaveCount(0);
    }
    if (index !== 1) {
      await expect(source).toContainText(model);
      await expect(source.getByText("Original prompt")).toBeVisible();
      const description = source.getByRole("definition");
      await expect(description).toHaveJSProperty("textContent", original);
      await expect(description).toHaveCSS("white-space", "pre-wrap");
    } else {
      await expect(preview.getByText("AI-generated", { exact: true })).toHaveCount(0);
      await expect(preview.getByText("Original prompt")).toHaveCount(0);
    }
    expect([...new Set(metadataReads)]).toEqual(images.slice(0, index + 1).map((item) => item.id));
    await preview.getByRole("button", { name: "Close preview" }).click();
    await expect(preview).toHaveCount(0);
  }
});
