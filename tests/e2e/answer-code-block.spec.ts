import { expect, test } from "@playwright/test";
import type { ExecutionEvent, ThreadMessage } from "../../packages/contracts/src/index";

test("copies only the selected code block and preserves indentation", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("alcuin-locale", "en");
    let saved = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (text: string) => { saved = text; },
      readText: async () => saved,
    } });
  });
  await page.goto("/studio?thread=new");
  const input = page.getByRole("textbox", { name: "Message input" });
  await input.fill("Find the current record");
  await input.press("Enter");
  await expect(page.locator(".assistant-output")).toContainText("I reviewed the current record", { timeout: 15_000 });

  const source = "function answer() {\n  return 42;\n}\n";
  const markdown = "Example\n\n```javascript\n" + source + "```\n\nEnd of reply.";
  await page.route(/\/v1\/threads\/[^/?]+$/, async route => {
    const response = await route.fetch();
    const detail = await response.json() as { messages: ThreadMessage[] };
    const reply = detail.messages.find(message => message.role === "assistant")!;
    reply.parts = [{ type: "text", text: markdown }];
    await route.fulfill({ response, json: detail });
  });
  // The latest turn also hydrates its stream. Make it agree with the stored reply.
  await page.route(/\/v1\/runs\/[^/?]+$/, async route => {
    const response = await route.fetch();
    const run = await response.json() as { events: ExecutionEvent[] };
    const first = run.events.find(event => event.type === "message.delta")!;
    first.payload = { delta: markdown };
    run.events = run.events.filter(event => event.type !== "message.delta" || event === first);
    await route.fulfill({ response, json: run });
  });
  await page.reload();
  const reply = page.locator(".assistant-output");
  await expect(reply).toContainText("javascript");
  await reply.getByRole("button", { name: "Copy code" }).click();
  await expect(reply.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(source);
});
