import { expect, test } from "@playwright/test";

const api = "http://localhost:8100/v1";
const compatibleModel = "gpt-5.4-mini";

test("a conversation restores its model choice and each reply shows the model that produced it", async ({ page, request, isMobile }, info) => {
  test.setTimeout(65_000);
  const headers = { "x-alcuin-workspace": `ws_cross_provider_${info.project.name}` };
  // Only select the isolated workspace. All responses come from the running Alcuin API.
  await page.route(`${api}/**`, route => route.continue({ headers: { ...route.request().headers(), ...headers } }));
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  const bootstrapResponse = await request.get(`${api}/bootstrap`, { headers });
  expect(bootstrapResponse.ok()).toBe(true);
  const bootstrap = await bootstrapResponse.json();
  const defaultChat = bootstrap.default_chat_preview ?? bootstrap.agents.find((agent: { is_chat_default: boolean }) => agent.is_chat_default);
  const defaultModel: string = defaultChat.definition.model.model;
  expect(defaultChat.definition.model.provider).toBe("deepseek");

  const catalogResponse = await request.get(`${api}/providers`, { headers });
  expect(catalogResponse.ok()).toBe(true);
  const catalog: { id: string; configured: boolean; models: { id: string; label: string; default_reasoning_effort: string }[] }[] = await catalogResponse.json();
  const source = catalog.find(provider => provider.id === "deepseek" && provider.configured)?.models.find(model => model.id === defaultModel);
  if (!source) throw new Error("The default assistant model is missing from the configured DeepSeek catalog");
  expect(catalog.find(provider => provider.id === "openai-compatible" && provider.configured)?.models.map(model => model.id)).toContain(compatibleModel);

  await page.goto("/studio?thread=new");
  const chip = page.getByRole("button", { name: /^Model and reasoning effort · / });
  const panel = page.getByRole("dialog", { name: "Model and reasoning effort" });
  const input = page.getByRole("textbox", { name: "Message input", exact: true });
  const defaultChip = `Model and reasoning effort · ${source.label} · High`;
  const selectedChip = `Model and reasoning effort · ${compatibleModel} · Low`;
  await expect(chip).toHaveAccessibleName(defaultChip);

  await chip.click();
  await panel.getByRole("button", { name: /^Select model · / }).click();
  await panel.getByRole("option", { name: /gpt-5\.4-mini/ }).click();
  const effort = panel.getByRole("slider", { name: "Reasoning effort" });
  const bounds = await effort.boundingBox();
  expect(bounds).not.toBeNull();
  await effort.click({ position: { x: Math.round(bounds!.width / 3), y: Math.round(bounds!.height / 2) } });
  await expect(effort).toHaveAttribute("aria-valuetext", "Low");
  await effort.press("Escape");

  async function send(prompt: string, provider: string, model: string, reasoningEffort: string) {
    const accepted = page.waitForResponse(response => response.request().method() === "POST" &&
      /\/v1\/threads\/[^/]+\/runs$/.test(new URL(response.url()).pathname));
    await input.fill(prompt);
    await input.press("Enter");
    const response = await accepted;
    expect(response.status()).toBe(202);
    const { id, thread_id: threadId } = await response.json() as { id: string; thread_id: string };
    expect(threadId).toMatch(/^thr_/);
    await expect.poll(async () => {
      const snapshot = await request.get(`${api}/runs/${id}`, { headers });
      return (await snapshot.json()).status;
    }, { timeout: 15_000 }).toBe("completed");
    const snapshot = await (await request.get(`${api}/runs/${id}`, { headers })).json();
    const receipts = snapshot.events.filter((event: { type: string }) => event.type === "run.started");
    expect(receipts).toHaveLength(1);
    expect(receipts[0].payload).toMatchObject({ provider, model, reasoning_effort: reasoningEffort });
    return { id, threadId, payload: response.request().postDataJSON() };
  }

  const first = await send("Give me one sentence about a reading room.", "openai-compatible", compatibleModel, "low");
  expect(first.payload).toMatchObject({ provider_override: "openai-compatible", model_override: compatibleModel, reasoning_effort: "low" });
  await expect(page).toHaveURL(new RegExp(`thread=${first.threadId}$`));
  await page.reload();
  await expect(chip).toHaveAccessibleName(selectedChip);

  if (isMobile) await page.locator("header").getByRole("button", { name: "Toggle sidebar", exact: true }).first().click();
  await page.getByRole("button", { name: "Start new chat", exact: true }).click();
  await expect(page).toHaveURL(/thread=new$/);
  await expect(chip).toHaveAccessibleName(defaultChip);
  const resume = page.getByRole("link", { name: /Resume last chat/ });
  await expect(resume).toHaveAttribute("href", `/studio?thread=${first.threadId}`);
  await resume.click();
  await expect(page).toHaveURL(new RegExp(`thread=${first.threadId}$`));
  await expect(chip).toHaveAccessibleName(selectedChip);

  await chip.click();
  await panel.getByRole("button", { name: "Restore defaults" }).click();
  await panel.press("Escape");
  await expect(chip).toHaveAccessibleName(defaultChip);
  const second = await send("Give me another sentence about the same room.", "deepseek", defaultModel, source.default_reasoning_effort);
  expect(second.threadId).toBe(first.threadId);
  expect(second.payload.provider_override ?? null).toBeNull();
  expect(second.payload.model_override ?? null).toBeNull();

  // Reopen the saved conversation, with DeepSeek active, to exercise historical receipts.
  await page.reload();
  await expect(chip).toHaveAccessibleName(defaultChip);
  for (const receipt of [
    { id: first.id, model: compatibleModel, provider: "openai-compatible", effort: "Low" },
    { id: second.id, model: defaultModel, provider: "deepseek", effort: "High" },
  ]) {
    const reply = page.locator(`.conversation-turn[data-run-id="${receipt.id}"]`);
    const more = reply.getByRole("button", { name: "More", exact: true });
    await more.click();
    await reply.getByRole("button", { name: "Model details", exact: true }).click();
    const details = reply.getByRole("region", { name: "Model details", exact: true });
    await expect(details.locator("dt")).toHaveText(["Model", "Provider", "Reasoning effort"]);
    await expect(details.locator("dd")).toHaveText([receipt.model, receipt.provider, receipt.effort]);
    await more.click();
  }
});
