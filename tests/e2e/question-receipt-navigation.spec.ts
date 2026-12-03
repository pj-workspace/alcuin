import { expect, test, type Page } from "@playwright/test";

async function submitQuestion(page: Page, prompt: string, answer: string | null, zh: boolean) {
  const composer = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
  await composer.fill(prompt);
  // A completed API snapshot can precede the terminal event in the Studio.
  // Wait for its normal send action, then bind all interaction to the accepted Run.
  const [accepted] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(new URL(r.url()).pathname)),
    page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true }).click(),
  ]);
  expect(accepted.status()).toBe(202);
  const { id: acceptedRunId } = await accepted.json() as { id: string };
  const pending = page.locator(`.conversation-turn[data-run-id="${acceptedRunId}"]`).getByRole("region", { name: zh ? "需要你补充一点信息" : "A question for you", exact: true });
  await expect(pending).toBeVisible({ timeout: 15_000 });
  if (answer !== null) {
    await pending.getByRole("button", { name: zh ? "补充说明" : "Add details" }).click();
    await pending.getByRole("textbox").fill(answer);
  }
  const action = answer === null
    ? (zh ? "跳过，由 AI 继续" : "Skip and let AI continue")
    : (zh ? "回答并继续" : "Answer and continue");
  const saved = page.waitForResponse((r) => r.request().method() === "POST" && /\/v1\/runs\/[^/]+\/inputs\/[^/]+$/.test(new URL(r.url()).pathname));
  await pending.getByRole("button", { name: action, exact: true }).click();
  const response = await saved;
  expect(response.status()).toBe(202);
  const { run_id: runId, input_id: inputId } = await response.json() as { run_id: string; input_id: string };
  expect(runId).toBe(acceptedRunId);
  await expect.poll(async () => {
    const snapshot = await page.request.get(`http://localhost:8100/v1/runs/${runId}`, { headers: { "X-Alcuin-Workspace": "ws_demo" } });
    return (await snapshot.json()).status;
  }, { timeout: 15_000 }).toBe("completed");
  return { runId, inputId };
}

test("work record opens the exact historical answer or skipped question, and reports a missing target", async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const zh = testInfo.project.name === "mobile";
  await page.addInitScript((locale) => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  await page.goto("/studio?thread=new");
  const answer = "Engineering managers in the first round.";
  const first = await submitQuestion(page, "Ask my audience before preparing the first report", zh ? null : answer, zh);
  const threadId = new URL(page.url()).searchParams.get("thread");
  expect(threadId).toBeTruthy();
  const later = await submitQuestion(page, "Ask my audience before preparing a second report", "Other readers in the second round.", zh);
  expect(later.runId).not.toBe(first.runId);
  await page.goto("/runs");
  await page.locator(`.activity-record[data-run-id="${first.runId}"]`).click();
  const timeline = page.locator(".activity-timeline");
  const link = timeline.getByRole("link", { name: zh ? "查看跳过的问题" : "View my answer", exact: true });
  await expect(link).toBeVisible();
  await expect(timeline).not.toContainText(answer);
  const destination = new URL((await link.getAttribute("href"))!, page.url());
  expect(Object.fromEntries(destination.searchParams)).toEqual({ thread: threadId, run: first.runId, question: first.inputId });
  await link.scrollIntoViewIfNeeded();
  await expect(link).toBeInViewport();
  await testInfo.attach("run-question-link", {
    body: await page.screenshot({ path: testInfo.outputPath("run-question-link.png") }), contentType: "image/png",
  });
  if (zh) {
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await link.tap();
  } else {
    await link.focus();
    await link.press("Enter");
  }
  const original = page.locator(`.agent-question[data-question-id="${first.inputId}"]`);
  await expect(original.getByRole("heading")).toBeFocused();
  await expect(original.getByRole("heading")).toBeInViewport();
  await expect(original).toHaveAttribute("data-state", zh ? "skipped" : "answered");
  await expect(original).toContainText("Who will read the report?");
  if (!zh) await expect(original.locator("blockquote")).toHaveText(answer);
  await expect(page.locator(`.agent-question[data-question-id="${later.inputId}"]`)).toContainText("Other readers in the second round.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await testInfo.attach("original-question", {
    body: await page.screenshot({ path: testInfo.outputPath("original-question.png") }), contentType: "image/png",
  });

  // Both IDs exist in the same thread, but this question belongs to another Run.
  destination.searchParams.set("question", later.inputId);
  await page.goto(destination.href);
  await expect(page.getByRole("status").filter({ hasText: zh ? "在这段对话中找不到这条回答记录。" : "We couldn’t find this answer in the conversation." })).toBeVisible();
  await expect(page.locator(".agent-question h3:focus")).toHaveCount(0);

  const unavailableThread = `missing-${threadId}`;
  destination.searchParams.set("thread", unavailableThread);
  destination.searchParams.set("question", first.inputId);
  await page.goto(destination.href);
  await expect(page.getByText(zh ? "无法在当前工作区打开这段对话。" : "This conversation is unavailable in this workspace.", { exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("thread")).toBe(unavailableThread);
  await expect(page.locator(".agent-question")).toHaveCount(0);
});
