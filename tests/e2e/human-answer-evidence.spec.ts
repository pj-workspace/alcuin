import { expect, test } from "@playwright/test";
import type { ThreadDetail } from "../../packages/contracts/src/index";

test("a cited audience requirement opens its original question and answer after reload", async ({ page }) => {
  test.setTimeout(60_000);
  const prompt = "Ask my audience before drafting the report, then cite my audience requirement.";
  const question = "Who will read the report?";
  const answer = "Night-shift supervisors preparing the handover.";
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: "Message input", exact: true });
  await composer.fill(prompt);
  await composer.press("Enter");
  const pending = page.getByRole("region", { name: "A question for you", exact: true });
  await expect(pending).toContainText(question);
  await pending.getByRole("button", { name: "Add details" }).click();
  await pending.getByRole("textbox").fill(answer);
  const saved = page.waitForResponse(response => response.request().method() === "POST"
    && /\/v1\/runs\/[^/]+\/inputs\/[^/]+$/.test(new URL(response.url()).pathname));
  await pending.getByRole("button", { name: "Answer and continue" }).click();
  const result = await saved;
  expect(result.status()).toBe(202);
  const { input_id: inputId, run_id: runId } = await result.json() as { input_id: string; run_id: string };
  const marker = page.locator(".agent-turn .citation-inline");
  await expect(marker).toHaveCount(1, { timeout: 15_000 });
  const threadId = new URL(page.url()).searchParams.get("thread");
  expect(threadId).toBeTruthy();
  const headers = { "X-Alcuin-Workspace": "ws_demo" };
  await expect.poll(async () => {
    const snapshot = await page.request.get(`http://localhost:8100/v1/runs/${runId}`, { headers });
    return (await snapshot.json()).status;
  }, { timeout: 15_000 }).toBe("completed");
  const response = await page.request.get(`http://localhost:8100/v1/threads/${threadId}`, { headers });
  expect(response.ok()).toBeTruthy();
  const detail = await response.json() as ThreadDetail;
  const evidence = detail.citation_events?.find(event => event.run_id === runId
    && event.payload.locator === `answer://${threadId}/${runId}/${inputId}`)?.payload;
  expect(evidence).toMatchObject({
    snippet: answer,
    metadata: { kind: "human_answer", thread_id: threadId, run_id: runId, input_id: inputId, question, answered_at: expect.any(String) },
  });
  const message = detail.messages.find(message => message.run_id === runId && message.role === "assistant");
  expect(message?.parts).toContainEqual({ type: "text", text: `The requested audience is ${answer} [[cite:${evidence!.citation_id}]]` });

  const preview = page.getByRole("dialog");
  await marker.click();
  await expect(preview).toContainText(question);
  await expect(preview).toContainText(answer);
  await page.reload();
  await marker.click();
  await expect(preview).toContainText(question);
  await expect(preview).toContainText(answer);
  await preview.getByRole("link", { name: "View original question", exact: true }).click();
  const receipt = page.locator(`.agent-question[data-question-id="${inputId}"]`);
  await expect(receipt.getByRole("heading")).toBeFocused();
  await expect(receipt).toHaveAttribute("data-state", "answered");
  await expect(receipt.locator("blockquote")).toHaveText(answer);
});
