import { expect, test } from "@playwright/test";
import type { Agent } from "@alcuin/contracts";
import type { ProviderStatus } from "@alcuin/sdk";

const timestamp = "2026-09-08T12:00:00Z";
const agent: Agent = {
  id: "agt_picker", is_chat_default: true, slug: "starter", workspace_id: "ws_demo", name: "Alcuin Starter",
  description: "", status: "published", current_version_id: "av_picker", published_version_id: "av_picker",
  version: 1, created_at: timestamp, updated_at: timestamp,
  definition: {
    schema_version: "1.0", identity: { name: "Alcuin Starter", description: "", icon: "A" },
    instructions: "", model: { provider: "openai-compatible", model: "gpt-4.1-mini" },
    extensions: [], tools: [], knowledge: [], skills: [], rules: [], runtime: { adapter: "langgraph", max_steps: 10 },
    policies: { mutating_tools: "ask", external_side_effects: "ask" }, context_policy: {}, output_schema: {}, starter_prompts: [],
  },
};
const provider: ProviderStatus = {
  id: "openai-compatible", configured: true, base_url: "https://api.openai.com/v1", protocol: "chat_completions",
  default_model: "gpt-4.1-mini", input_modalities: ["text", "image"],
  models: [
    { id: "gpt-4.1-mini", label: "gpt-4.1-mini", tier: "standard", input_modalities: ["text", "image"], reasoning_efforts: ["none"] },
    { id: "gpt-5.4-mini", label: "gpt-5.4-mini", tier: "standard", input_modalities: ["text", "image"], reasoning_efforts: ["none", "low", "medium", "high"] },
  ],
};

test("Studio distinguishes OpenAI models and updates their thinking effort options", async ({ page, isMobile }) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  const defaultAssistantRequests: string[] = [];
  await page.route("**/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (path === "/v1/studio/chat-agent") defaultAssistantRequests.push(route.request().method());
    if (route.request().method() !== "GET") return route.abort();
    const json = path === "/v1/bootstrap"
      ? { workspace: { id: "ws_demo", name: "Alcuin", created_at: timestamp }, agents: [agent], extensions: [], tools: [], knowledge_sources: [], threads: [], runs: [] }
      : path === "/v1/providers" ? [provider] : path === "/v1/pending-requests" ? { items: [], total: 0 } : [];
    await route.fulfill({ headers, json });
  });
  await page.goto("/studio?thread=new");

  const settings = page.getByRole("button", { name: /^Model and reasoning effort · / });
  if (isMobile) await page.setViewportSize({ width: 320, height: 650 });
  await expect(settings).toHaveAccessibleName("Model and reasoning effort · gpt-4.1-mini");
  await expect(settings.getByText("gpt-4.1-mini", { exact: true })).toBeVisible();
  await expect(page.getByRole("listbox", { name: "Select model" })).toBeHidden();
  const input = page.getByRole("textbox", { name: "Message input", exact: true });
  const composer = page.locator(".studio-composer");
  if (isMobile) {
    const add = composer.getByRole("button", { name: "Add content and tools" });
    const send = composer.getByRole("button", { name: "Send message" });
    const chinese = "这是需要整理的一段中文草稿";
    await input.tap();
    await input.dispatchEvent("compositionstart");
    await input.fill(chinese);
    await input.dispatchEvent("keydown", { key: "Enter", isComposing: true, keyCode: 229 });
    await input.dispatchEvent("compositionend", { data: chinese });
    for (const width of [320, 520, 320]) {
      await page.setViewportSize({ width, height: 650 });
      await expect(input).toHaveValue(chinese);
      await expect(input).toBeFocused();
      await expect(send).toBeEnabled();
      for (const control of [add, input, settings, send]) {
        await expect(control).toBeInViewport({ ratio: 1 });
        const hit = await control.evaluate(el => {
          const rect = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        });
        expect(hit).toBe(true);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    for (const text of ["🧑🏽‍💻".repeat(15), "abcdefghijklmnop".repeat(4), "A\nB", "短句"]) {
      await input.fill(text);
      await expect(input).toHaveValue(text);
      await expect(input).toBeFocused();
      await expect(send).toBeInViewport();
    }
    await input.fill("");
  }
  await settings.focus();
  await settings.press("Enter");
  const panel = page.getByRole("dialog", { name: "Model and reasoning effort" });
  const model = panel.getByRole("button", { name: /^Select model · / });
  const models = panel.getByRole("listbox", { name: "Select model" });
  const effort = panel.getByRole("slider", { name: "Reasoning effort" });
  await expect(model).toBeFocused();
  expect(defaultAssistantRequests).toEqual([]);
  await model.click();
  await models.getByRole("option", { name: "gpt-5.4-mini", exact: true }).click();
  await expect(settings).toHaveAccessibleName(/gpt-5.4-mini/);
  await effort.press("End");
  await expect(effort).toHaveAttribute("aria-valuetext", "High");
  await model.click();
  await expect(models.getByRole("option", { name: "gpt-5.4-mini", exact: true })).toHaveAttribute("aria-selected", "true");
  await models.getByRole("option", { name: "gpt-4.1-mini", exact: true }).click();
  await expect(effort).toHaveCount(0);
  await expect(settings).toHaveAccessibleName("Model and reasoning effort · gpt-4.1-mini");
  await model.press("Escape");
  await expect(settings).toBeFocused();
  await expect(panel).toBeHidden();
  const send = page.getByRole("button", { name: "Send message", exact: true });
  await expect(send).toBeInViewport();
  if (isMobile) {
    expect((await send.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});
