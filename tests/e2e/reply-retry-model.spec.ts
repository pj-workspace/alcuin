import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

const api = "http://localhost:8100/v1";

test("reviews the original question with another configured provider before sending", async ({ page, request, isMobile }, info) => {
  test.setTimeout(65_000);
  const headers = { "x-alcuin-workspace": `ws_retry_model_${info.project.name}` };
  await page.route(`${api}/**`, route => route.continue({ headers: { ...route.request().headers(), ...headers } }));
  const label = (en: string, zh: string) => isMobile ? zh : en;
  await page.addInitScript(locale => {
    localStorage.setItem("alcuin-locale", locale);
    localStorage.setItem("alcuin-theme", "dark");
  }, label("en", "zh"));
  await page.goto("/studio?thread=new");
  const input = page.getByRole("textbox", { name: label("Message input", "消息输入"), exact: true });
  const question = "For the working title, use the seed AMBER.";
  const draft = "Keep this question for later.";
  const posts: unknown[] = [];
  const isRun = (url: string) => /\/v1\/threads\/[^/]+\/runs$/.test(new URL(url).pathname);
  page.on("request", request => {
    if (request.method() === "POST" && isRun(request.url())) posts.push(request.postDataJSON());
  });
  async function send() {
    const button = page.getByRole("button", { name: label("Send message", "发送消息"), exact: true });
    await expect(button).toBeEnabled();
    const accepted = page.waitForResponse(response => response.request().method() === "POST" && isRun(response.url()));
    if (isMobile) await button.tap();
    else await input.press("Enter");
    const response = await accepted;
    expect(response.status()).toBe(202);
    return await response.json() as { id: string; thread_id: string };
  }
  await input.fill(question);
  const original = await send();
  const reply = page.locator(`.conversation-turn[data-run-id="${original.id}"]`);
  await expect(reply.getByRole("button", { name: label("Revise question", "改问"), exact: true })).toBeEnabled();
  await input.fill(draft);
  const more = reply.getByRole("button", { name: label("More", "更多"), exact: true });
  await more.click();
  const anchor = await more.boundingBox();
  const choose = label("Try another model", "换个模型回答");
  const retry = reply.getByRole("button", { name: choose, exact: true });
  await retry.click();
  const picker = reply.getByRole("group", { name: choose, exact: true });
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("button", { name: /DeepSeek Vision Flash/i })).toHaveCount(0);
  expect(Math.abs((await more.boundingBox())!.y - anchor!.y)).toBeLessThan(2);
  await page.screenshot({ path: info.outputPath("model-choice.png"), animations: "disabled", scale: "css" });
  if (!isMobile) {
    await retry.press("ArrowDown");
    await expect(picker.getByRole("button").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(retry).toBeFocused();
    await retry.press("Enter");
  }
  await picker.getByRole("button", { name: /gpt-5\.4-mini/i }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(question);
  const modelChip = page.getByRole("button", { name: /gpt-5\.4-mini/ });
  await expect(modelChip).toBeVisible();
  let resume!: () => void;
  const loaded = new Promise<void>(resolve => { resume = resolve; });
  await page.route(api + "/threads/" + original.thread_id, async route => {
    await loaded;
    await route.fallback();
  });
  await page.reload();
  try {
    await expect(input).toHaveValue(question);
    const sendButton = page.getByRole("button", { name: label("Send message", "发送消息"), exact: true });
    await expect(sendButton).toBeDisabled();
    await expect(sendButton).toHaveAttribute("aria-busy", "true");
    await input.press("Enter");
    await expect(page.getByText(label("Chat is still loading.", "对话还在加载"), { exact: false })).toBeVisible();
    await expect(input).toHaveValue(question);
  } finally {
    resume();
  }
  await expect(modelChip).toBeEnabled();
  await expect(page.getByText(label("Chat is still loading.", "对话还在加载"), { exact: false })).toBeHidden();
  expect(posts).toHaveLength(1);
  const revised = await send();
  expect(revised.thread_id).toBe(original.thread_id);
  expect(posts[1]).toMatchObject({ revises_run_id: original.id, provider_override: "openai-compatible", model_override: "gpt-5.4-mini" });
  const comparison = page.locator(`.conversation-turn[data-run-id="${revised.id}"]`)
    .getByRole("button", { name: label("Compare replies", "对比回答"), exact: true });
  await expect(comparison).toBeVisible();
  await expect(input).toHaveValue(draft);
  await comparison.click();
  const dialog = page.getByRole("dialog", { name: label("Compare replies", "对比回答") });
  await expect(dialog.getByRole("region", { name: label("New reply", "新回答") })).toContainText(/gpt-5\.4-mini/i);
  await expect(dialog).toContainText(label("Both replies have the same text", "两次回答的正文相同"));
  if (isMobile) await dialog.getByRole("tab", { name: "原回答" }).tap();
  const originalPane = dialog.getByRole("region", { name: label("Original reply", "原回答") });
  await expect(originalPane).toContainText(/DeepSeek Vision Flash/i);
  await page.screenshot({ path: info.outputPath("compare-models.png"), animations: "disabled", scale: "css" });
  await originalPane.getByRole("link", { name: label("Show in chat", "在对话中查看") }).click();
  await expect(dialog).toBeHidden();
  await expect(reply.locator(".agent-turn")).toBeFocused();
  await expect(reply.locator(".agent-turn")).toBeInViewport();
  await expect(input).toHaveValue(draft);
  const snapshot = await request.get(`${api}/runs/${revised.id}`, { headers });
  expect(snapshot.ok()).toBe(true);
  const run = await snapshot.json();
  expect(run.events.find((event: { type: string }) => event.type === "run.started").payload)
    .toMatchObject({ provider: "openai-compatible", model: "gpt-5.4-mini" });
});

test("older chats retain their own available models after the assistant changes provider", async ({ page, request, isMobile }, info) => {
  test.setTimeout(80_000);
  const headers = { "x-alcuin-workspace": `ws_retry_model_${info.project.name}` };
  const label = (en: string, zh: string) => isMobile ? zh : en;
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  await page.route(api + "/**", route => route.continue({ headers: { ...route.request().headers(), ...headers } }));
  async function post(path: string, data: object) {
    const result = await request.post(api + path, { headers, data });
    expect(result.ok(), await result.text()).toBe(true);
    return result.json();
  }
  const agent = await post("/agents", {
    slug: "reply-check-" + randomUUID(),
    definition: {
      identity: { name: "Writing assistant" }, instructions: "Suggest concise titles.",
      model: { provider: "deepseek", model: "deepseek-v4-flash-vision-exp" },
    },
  });
  const thread = await post("/threads", { agent_id: agent.id, title: "Title options" });
  const path = "/threads/" + thread.id + "/runs";
  const run = await post(path, { input: "For the working title, use the seed AMBER." });
  await expect.poll(async () => {
    const result = await request.get(api + "/runs/" + run.id, { headers });
    return (await result.json()).status;
  }, { timeout: 20_000 }).toBe("completed");
  const changed = await post("/agents/" + agent.id + "/versions", { definition: {
    ...agent.definition, model: { provider: "openai-compatible", model: "gpt-5.4-mini" },
  } });
  expect(changed.current_version_id).not.toBe(thread.agent_version_id);
  const version = api + "/agents/" + agent.id + "/versions/" + thread.agent_version_id;
  await page.route(version, route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.goto("/studio?thread=" + thread.id);
  const reload = page.getByRole("button", { name: label("Reload models", "重新加载模型"), exact: true });
  await expect(reload).toBeVisible();
  const input = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  await input.fill("My unsent draft");
  const send = page.getByRole("button", { name: label("Send message", "发送消息"), exact: true });
  await expect(send).toBeDisabled();
  await reload.click();
  await expect(send).toBeEnabled();
  await expect(input).toHaveValue("My unsent draft");
  await expect(page.getByRole("button", { name: /DeepSeek Vision Flash/ })).toBeVisible();
  const reply = page.locator(`.conversation-turn[data-run-id="${run.id}"]`);
  await reply.getByRole("button", { name: label("More", "更多"), exact: true }).click();
  const choose = label("Try another model", "换个模型回答");
  await reply.getByRole("button", { name: choose, exact: true }).click();
  const picker = reply.getByRole("group", { name: choose });
  await expect(picker.getByRole("button", { name: /gpt-5\.4-mini/i })).toHaveCount(0);
  await picker.getByRole("button", { name: "DeepSeek Flash", exact: true }).click();
  const accepted = page.waitForResponse(r => r.url() === api + path && r.request().method() === "POST");
  await send.click();
  const response = await accepted;
  expect(response.status()).toBe(202);
  expect(response.request().postDataJSON()).toMatchObject({ revises_run_id: run.id, model_override: "deepseek-v4-flash" });
  await expect(page.getByRole("button", { name: label("Compare replies", "对比回答") })).toBeVisible();
  await expect(input).toHaveValue("My unsent draft");
});
