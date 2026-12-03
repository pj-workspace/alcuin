import { expect, test, type Page, type Locator, type TestInfo } from "@playwright/test";

async function capture(testInfo: TestInfo, surface: Page | Locator, name: string) {
  const path = testInfo.outputPath(name + ".png");
  await surface.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

async function expectQuestionInConversation(question: Locator) {
  // IntersectionObserver clips both elements against the conversation scroller and viewport.
  const prompt = question.locator(".agent-question-prompt");
  await expect(prompt).toHaveText(/\S/);
  await expect(prompt).toBeInViewport({ ratio: 1 });
  await expect(question.getByRole("textbox")).toBeInViewport({ ratio: 1 });
}

async function readThread(page: Page) {
  const threadId = new URL(page.url()).searchParams.get("thread");
  const detail = await page.request.get(`http://localhost:8100/v1/threads/${threadId}`, {
    headers: { "X-Alcuin-Workspace": "ws_demo" },
  });
  expect(detail.ok()).toBe(true);
  return detail.json();
}

async function questionDraftKey(page: Page) {
  const { thread, input_events: events } = await readThread(page);
  const required = events.find((event: { type: string }) => event.type === "input.required");
  expect(required).toBeDefined();
  return "alcuin:question:v1:" + JSON.stringify([thread.workspace_id, thread.id, required.run_id, required.payload.input_id]);
}

function storedDraft(page: Page, key: string) {
  return page.evaluate(key => sessionStorage.getItem(key), key);
}

async function expectNoPlaintext(page: Page, answer: string) {
  expect(await page.evaluate(text =>
    [sessionStorage, localStorage].some(storage => Object.values(storage).some(value => value.includes(text))), answer)).toBe(false);
}

async function expectEncryptedDraft(page: Page, key: string, answer: string) {
  await expect.poll(() => storedDraft(page, key)).toMatch(/^e1\./);
  await expectNoPlaintext(page, answer);
}

test("question drafts survive switching threads and reloading; a chosen and edited answer resumes the same Run", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    localStorage.setItem("alcuin-locale", "en");
    localStorage.setItem("alcuin-theme", "light");
  });
  await page.goto("/studio?thread=new");
  let submits = 0;
  await page.route("**/v1/runs/*/inputs/*", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    submits++;
    if (submits === 1) await route.fulfill({ status: 503, json: { detail: "Temporary connection failure" } });
    else await route.continue();
  });
  const composer = page.getByRole("textbox", { name: "Message input", exact: true });
  await composer.fill("Ask my audience before preparing a report");
  await composer.press("Enter");
  const question = page.getByRole("region", { name: "A question for you" });
  await expect(question).toBeVisible({ timeout: 15_000 });
  // Waiting for the user is not ongoing tool execution. Expanding the trace
  // must show the pending step without an indefinitely spinning loader.
  const trace = page.locator(".brainstorm-toggle").last();
  await expect(trace).toContainText("Waiting for your answer");
  await expect(trace).toHaveAttribute("aria-expanded", "false");
  await trace.click();
  await expect(page.locator(".brainstorm-collapse").last()).not.toHaveAttribute("inert");
  await expect(page.locator(".brainstorm-node.tool .micro-loader")).toHaveCount(0);
  await expect(page.locator(".tool-step-label").last()).toContainText("Waiting for your answer");
  await expect(page.getByRole("button", { name: "Stop generation", exact: true })).toBeEnabled();
  await page.reload();
  await expect(question).toBeVisible();
  await question.getByRole("radio", { name: "Management" }).check();
  const answer = question.getByRole("textbox", { name: "Your answer or additional details" });
  await expect(answer).toHaveCount(0);
  await expect(question.getByRole("button", { name: "Answer and continue" })).toBeEnabled();
  await question.getByRole("button", { name: "Add details" }).click();
  await expect(answer).toBeFocused();
  await expect(answer).toHaveValue("Management");
  const edited = "Management. Keep the report concise.";
  const composerText = "Separate follow-up for the report";
  const otherAnswer = "A different audience for the second report";
  const goToQuestion = page.getByRole("button", { name: "Go to question", exact: true });
  await answer.fill(edited);
  const firstKey = await questionDraftKey(page);
  await expectEncryptedDraft(page, firstKey, edited);
  let runStarts = 0;
  page.on("request", request => {
    if (request.method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(new URL(request.url()).pathname)) runStarts++;
  });
  await composer.fill(composerText);
  await composer.press("Enter");
  await expect(answer).toBeFocused();
  await expect(answer).toHaveValue(edited);
  await expect(composer).toHaveValue(composerText);
  expect(submits).toBe(0);
  expect(runStarts).toBe(0);
  await goToQuestion.click();
  await expect(answer).toBeFocused();
  await expect(composer).toHaveValue(composerText);
  const firstUrl = page.url();
  const newThread = page.locator(".sidebar .new-thread-row");
  if (!await newThread.isVisible()) await page.getByRole("button", { name: "Toggle sidebar", exact: true }).first().click();
  await newThread.click();
  await expect(page).toHaveURL(/thread=new/);
  await expect(question).toHaveCount(0);
  await expect(goToQuestion).toHaveCount(0);
  await expect(composer).toHaveValue("");
  await composer.fill("Ask my audience before preparing a second report");
  await composer.press("Enter");
  await expect(question).toBeVisible();
  await expect(answer).toHaveCount(0);
  await question.getByRole("button", { name: "Add details" }).click();
  await answer.fill(otherAnswer);
  const secondKey = await questionDraftKey(page);
  await expectEncryptedDraft(page, secondKey, otherAnswer);
  const secondUrl = page.url();
  expect(secondUrl).not.toBe(firstUrl);
  await page.goBack();
  await expect(page).toHaveURL(firstUrl);
  await expect(answer).toHaveValue(edited);
  await expect(composer).toHaveValue(composerText);
  await page.goForward();
  await expect(page).toHaveURL(secondUrl);
  await expect(answer).toHaveValue(otherAnswer);
  await page.goBack();
  await expect(page).toHaveURL(firstUrl);
  await page.reload();
  await expect(answer).toHaveValue(edited);
  await expect(composer).toHaveValue(composerText);
  await goToQuestion.click();
  await expect(answer).toBeFocused();
  await expectQuestionInConversation(question);
  await capture(testInfo, page, "question-restored-chat");
  await capture(testInfo, question, "question-ready");
  await capture(testInfo, goToQuestion.locator(".."), "question-composer-entry");
  expect(submits).toBe(0);
  await question.getByRole("button", { name: "Answer and continue", exact: true }).click();
  await expect(question.getByRole("alert")).toContainText("Temporary connection failure");
  await expect(answer).toHaveValue(edited);
  await page.reload();
  await expect(answer).toHaveValue(edited);
  expect(submits).toBe(1);
  await answer.press("Control+Enter");
  const receipt = page.getByRole("region", { name: "Your answer", exact: true });
  await expect(receipt).toContainText("Management. Keep the report concise.");
  await expect(receipt.getByRole("heading")).toBeFocused();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue(composerText);
  await expect(goToQuestion).toHaveCount(0);
  expect(submits).toBe(2);
  await expect.poll(() => storedDraft(page, firstKey)).toBeNull();
  await expectEncryptedDraft(page, secondKey, otherAnswer);
  await capture(testInfo, receipt, "question-answered");
  const threadId = new URL(page.url()).searchParams.get("thread");
  const detail = await page.request.get(`http://localhost:8100/v1/threads/${threadId}`, { headers: { "X-Alcuin-Workspace": "ws_demo" } });
  const snapshot = await detail.json();
  expect(snapshot.runs).toHaveLength(1);
  expect(snapshot.runs[0].status).toBe("completed");
  expect(snapshot.input_events.map((event: { type: string }) => event.type)).toEqual(["input.required", "input.answered"]);
  await page.reload();
  await expect(receipt).toContainText("Management. Keep the report concise.");
  await expect(receipt.getByRole("textbox")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("explicit skip remains visible in Chinese dark mode with reduced motion", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => { localStorage.setItem("alcuin-locale", "zh"); localStorage.setItem("alcuin-theme", "dark"); });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: "消息输入", exact: true });
  await composer.fill("请先问我报告给谁看，再整理提纲。");
  await composer.press("Enter");
  const question = page.getByRole("region", { name: "需要你补充一点信息" });
  await expect(question).toBeVisible({ timeout: 15_000 });
  await expect(question.getByRole("button", { name: "回答并继续", exact: true })).toBeDisabled();
  await expect(question.getByRole("heading")).toBeInViewport({ ratio: 1 });
  await expect(question.locator(".agent-question-prompt")).toHaveText("这份报告主要写给谁看？");
  await capture(testInfo, question, "question-options-dark");
  await capture(testInfo, page, "question-pending-dark-chat");
  const answer = question.getByRole("textbox");
  const goToQuestion = page.getByRole("button", { name: "前往回答", exact: true });
  await goToQuestion.click();
  await expect(question.locator(".agent-question-prompt")).toBeFocused();
  await question.getByRole("button", { name: "补充说明" }).click();
  await expect(answer).toBeFocused();
  await expectQuestionInConversation(question);
  await capture(testInfo, page, "question-focused-dark-chat");
  const skippedText = "尚未提交的受众说明";
  await answer.fill(skippedText);
  const skippedKey = await questionDraftKey(page);
  await expectEncryptedDraft(page, skippedKey, skippedText);
  await page.reload();
  await expect(answer).toHaveValue(skippedText);
  await goToQuestion.click();
  await expect(answer).toBeFocused();
  await expectQuestionInConversation(question);
  await capture(testInfo, page, "question-restored-dark-chat");
  await capture(testInfo, goToQuestion.locator(".."), "question-composer-entry-dark");
  await capture(testInfo, question, "question-pending-dark");
  await question.getByRole("button", { name: "跳过，由 AI 继续", exact: true }).click();
  const receipt = page.getByRole("region", { name: "已跳过，由 AI 继续", exact: true });
  await expect(receipt).toBeVisible();
  await expect(composer).toBeEnabled();
  await page.reload();
  await expect(receipt).toBeVisible();
  await expect(receipt).not.toContainText(skippedText);
  await expect(receipt.getByRole("textbox")).toHaveCount(0);
  await expect(goToQuestion).toHaveCount(0);
  expect(await storedDraft(page, skippedKey)).toBeNull();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await capture(testInfo, receipt, "question-skipped-dark");
});

test("replacing a recoverable draft with sensitive input keeps it in memory only", async ({ page }) => {
  const question = await openPendingQuestion(page);
  await question.getByRole("button", { name: "Add details" }).click();
  const answer = question.getByRole("textbox");
  const key = await questionDraftKey(page);
  const initial = "Prepare this for executives";
  await answer.fill(initial);
  await expectEncryptedDraft(page, key, initial);

  const sensitive = "Password: example-only";
  await answer.fill(sensitive);
  await expect(answer).toHaveValue(sensitive);
  await expect.poll(() => storedDraft(page, key)).toBeNull();
  await expectNoPlaintext(page, sensitive);
  const newThread = page.locator(".sidebar .new-thread-row");
  if (!await newThread.isVisible()) await page.getByRole("button", { name: "Toggle sidebar", exact: true }).first().click();
  await newThread.click();
  await expect(page).toHaveURL(/thread=new/);
  await page.goBack();
  await expect(answer).toHaveValue(sensitive);
  await page.reload();
  await expect(question.getByRole("button", { name: "Add details" })).toBeVisible();
  await expect(answer).toHaveCount(0);
  await expect(question.getByRole("button", { name: "Answer and continue", exact: true })).toBeDisabled();
});

async function openPendingQuestion(page: Page) {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: "Message input", exact: true });
  await composer.fill("Ask my audience before preparing a report");
  await composer.press("Enter");
  const question = page.getByRole("region", { name: "A question for you", exact: true });
  await expect(question).toBeVisible({ timeout: 15_000 });
  return question;
}

test("stopping a Run while waiting clears its unsent answer", async ({ page }) => {
  const question = await openPendingQuestion(page);
  await question.getByRole("button", { name: "Add details" }).click();
  const key = await questionDraftKey(page);
  const answer = "Draft for a report that will be cancelled";
  await question.getByRole("textbox").fill(answer);
  await expectEncryptedDraft(page, key, answer);
  await page.getByRole("button", { name: "Stop generation", exact: true }).click();
  const closed = page.getByRole("region", { name: "This question is closed", exact: true });
  await expect(closed).toBeVisible();
  await expect.poll(() => storedDraft(page, key)).toBeNull();
  await page.reload();
  await expect(closed).toBeVisible();
  await expect(closed).not.toContainText(answer);
  await expect(page.getByRole("button", { name: "Go to question", exact: true })).toHaveCount(0);
  const snapshot = await readThread(page);
  expect(snapshot.runs).toHaveLength(1);
  expect(snapshot.runs[0].status).toBe("cancelled");
  expect(snapshot.input_events.map((event: { type: string }) => event.type)).toEqual(["input.required"]);
});

test("the server receipt recovers an accepted answer after its response is lost", async ({ page }) => {
  const question = await openPendingQuestion(page);
  await question.getByRole("button", { name: "Add details" }).click();
  const key = await questionDraftKey(page);
  const answer = "Design team and engineering leads";
  await question.getByRole("textbox").fill(answer);
  await expectEncryptedDraft(page, key, answer);
  const statuses: number[] = [];
  await page.route("**/v1/runs/*/inputs/*", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    statuses.push(response.status());
    await route.abort("failed");
  });
  await question.getByRole("button", { name: "Answer and continue", exact: true }).click();
  const receipt = page.getByRole("region", { name: "Your answer", exact: true });
  await expect(receipt).toContainText(answer);
  await expect.poll(() => storedDraft(page, key)).toBeNull();
  await page.reload();
  await expect(receipt).toContainText(answer);
  const snapshot = await readThread(page);
  expect(snapshot.runs).toHaveLength(1);
  expect(snapshot.input_events.map((event: { type: string }) => event.type)).toEqual(["input.required", "input.answered"]);
  expect(statuses).toEqual([202]);
});

test("can recover the original encrypted answer after a temporary browser storage failure", async ({ page }) => {
  const failOnce = "fixture:block-question-key-once";
  await page.addInitScript((flag) => {
    localStorage.setItem("alcuin-locale", "en");
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (name, version) {
      if (name === "alcuin-question-drafts" && sessionStorage.getItem(flag)) {
        sessionStorage.removeItem(flag);
        throw new DOMException("Storage temporarily unavailable", "InvalidStateError");
      }
      return open.call(this, name, version);
    };
  }, failOnce);
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: "Message input", exact: true });
  await composer.fill("Ask my audience before preparing a report");
  await composer.press("Enter");
  const question = page.getByRole("region", { name: "A question for you" });
  await expect(question).toBeVisible();
  const answer = question.getByRole("textbox");
  const content = "Review token usage with the product owners.";
  const key = await questionDraftKey(page);
  await question.getByRole("button", { name: "Add details" }).click();
  await answer.fill(content);
  await expectEncryptedDraft(page, key, content);
  const ciphertext = await storedDraft(page, key);
  await page.evaluate(flag => sessionStorage.setItem(flag, "1"), failOnce);
  await page.reload();
  const retry = question.getByRole("button", { name: "Retry recovery", exact: true });
  await expect(retry).toBeVisible();
  expect(await storedDraft(page, key)).toBe(ciphertext);
  await expect(answer).toHaveValue("");
  await expect(question.getByRole("button", { name: "Answer and continue" })).toBeDisabled();
  await retry.click();
  await expect(answer).toHaveValue(content);
  await expect(answer).toBeFocused();
  await expect(question.getByRole("status")).toHaveText("Unsent answer restored. You can keep editing.");
  await expect(retry).toHaveCount(0);
});
