import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";

async function capture(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(name + ".png");
  await page.screenshot({ path, scale: "css" });
  await info.attach(name, { path, contentType: "image/png" });
}

async function openLink(link: Locator, mobile: boolean) {
  await link.scrollIntoViewIfNeeded();
  await expect(link).toBeInViewport();
  if (mobile) await link.tap();
  else {
    await link.focus();
    await expect(link).toBeFocused();
    await link.press("Enter");
  }
}

for (const kind of ["question", "approval"] as const) {
  test(`work records hand off a pending ${kind} and reopen its exact receipt`, async ({ page }, info) => {
    test.setTimeout(90_000);
    const mobile = info.project.name === "mobile";
    const question = kind === "question";
    const label = (en: string, zh: string) => mobile ? zh : en;
    await page.addInitScript(({ locale, theme }) => {
      localStorage.setItem("alcuin-locale", locale);
      localStorage.setItem("alcuin-theme", theme);
    }, { locale: label("en", "zh"), theme: label("light", "dark") });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/studio?thread=new");
    const composer = page.getByRole("textbox", { name: label("Message input", "消息输入"), exact: true });
    await composer.fill(question ? "Ask my audience before preparing a report" : "Update this incident to monitoring");
    const started = page.waitForResponse(response => response.request().method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(new URL(response.url()).pathname));
    await composer.press("Enter");
    const run = await (await started).json() as { id: string; thread_id: string };
    const card = page.getByRole("region", { name: question
      ? label("A question for you", "需要你补充一点信息") : label("Your confirmation is needed", "需要你确认"), exact: true });
    await expect(card).toBeVisible({ timeout: 15_000 });
    const id = await card.getAttribute(question ? "data-question-id" : "data-approval-id");
    expect(id).toBeTruthy();
    const params = { thread: run.thread_id, run: run.id, [kind]: id! };
    const target = page.locator(question ? `.agent-question[data-question-id="${id}"]` : `.action-confirmation[data-approval-id="${id}"]`);
    const decisions: string[] = [];
    const decisionPath = `/v1/runs/${run.id}/${question ? "inputs" : "approvals"}/${id}`;
    page.on("request", req => {
      if (req.method() === "POST" && new URL(req.url()).pathname === decisionPath) decisions.push(req.postData() ?? "");
    });

    await page.goto("/runs");
    await page.locator(".activity-filter select").selectOption({ label: label("Needs attention", "需要你处理") });
    const record = page.locator(`.activity-record[data-run-id="${run.id}"]`);
    await record.click();
    const pending = page.getByRole("link", { name: question
      ? label("Answer question", "回答问题") : label("Review approval", "查看审批请求"), exact: true });
    await expect(pending).toBeVisible();
    const url = new URL((await pending.getAttribute("href"))!, page.url());
    expect(url.pathname).toBe("/studio");
    expect(Object.fromEntries(url.searchParams)).toEqual(params);
    await capture(page, info, kind + "-pending-record");
    await openLink(pending, mobile);
    await expect(page).toHaveURL(url.href);
    const focused = target.locator(":focus");
    await expect(focused).toBeInViewport();
    if (mobile) {
      await page.getByRole("tab", { name: /^画布/ }).click();
      await page.getByRole("tab", { name: question ? /对话.*待回答/ : /对话.*待确认/ }).tap();
      await expect(focused).toBeInViewport();
      await page.getByRole("button", { name: question ? "前往回答" : "查看操作", exact: true }).tap();
      await expect(focused).toBeInViewport();
    }
    await expect(page.locator("html")).toHaveAttribute("data-theme", label("light", "dark"));
    expect(decisions).toEqual([]);
    await capture(page, info, kind + "-pending-conversation");

    const note = question ? "Engineering managers will read this report." : "The incident owner requested review before any change.";
    await target.getByRole("button", { name: question ? label("Add details", "补充说明") : label("Add a reason", "添加原因") }).click();
    await target.getByRole("textbox").fill(note);
    const saved = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === decisionPath);
    await target.getByRole("button", { name: question
      ? label("Answer and continue", "回答并继续") : label("Do not allow", "不允许"), exact: true }).click();
    expect((await saved).ok()).toBe(true);
    await expect(target).toContainText(note);
    expect(decisions).toHaveLength(1);

    await page.goto("/runs");
    await record.click();
    const receipt = page.getByRole("link", { name: question
      ? label("View my answer", "查看我的回答") : label("View approval decision", "查看审批决定"), exact: true });
    await expect(receipt).toBeVisible();
    expect(new URL((await receipt.getAttribute("href"))!, page.url()).href).toBe(url.href);
    await openLink(receipt, mobile);
    await expect(focused).toBeInViewport();
    await expect(target).toContainText(note);
    await expect(target.getByRole("textbox")).toHaveCount(0);
    await capture(page, info, kind + "-receipt");

    url.searchParams.set(kind, "missing-" + id);
    await page.goto(url.href);
    await expect(page.locator(".question-location-note[role=status]")).toBeVisible();
    await expect(target).toContainText(note);
    await expect(focused).toHaveCount(0);
    expect(decisions).toHaveLength(1);
  });
}

test("older requests remain discoverable across a failed page and retry", async ({ page }, info) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: "Message input", exact: true });
  await composer.fill("Ask my audience before preparing a report");
  const started = page.waitForResponse(response => response.request().method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(new URL(response.url()).pathname));
  await composer.press("Enter");
  const run = await (await started).json() as { id: string; thread_id: string; created_at: string };
  const question = page.getByRole("region", { name: "A question for you", exact: true });
  await expect(question).toBeVisible({ timeout: 15_000 });
  const inputId = await question.getAttribute("data-question-id");
  expect(inputId).toBeTruthy();

  // The real Run and its detail stay intact. Surround it with controlled newer
  // records so other parallel tests cannot move the page boundary.
  function fixturePage(status: string, offset: number) {
    return Array.from({ length: 30 }, (_, index) => ({
      ...run,
      id: `fixture-${status}-${index}`,
      created_at: new Date(Date.parse(run.created_at) + (offset - index) * 60_000).toISOString(),
      input: `${status} fixture #${index}`,
      status,
    }));
  }
  const recent = fixturePage("completed", 60);
  const firstPage = fixturePage("waiting_for_input", 30);
  const cursor = firstPage[firstPage.length - 1].id;
  const calls: Array<string | null> = [];
  await page.route("**/v1/bootstrap", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), runs: recent } });
  });
  await page.route("**/v1/runs/fixture-*", async route => {
    const id = new URL(route.request().url()).pathname.split("/").pop();
    const record = [...recent, ...firstPage].find(item => item.id === id);
    await route.fulfill({ json: { ...record, events: [] } });
  });
  await page.route(url => url.pathname === "/v1/runs", async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("needs_attention") !== "true") {
      await route.fulfill({ json: recent });
      return;
    }
    const before = params.get("before");
    calls.push(before);
    if (before === null) await route.fulfill({ json: firstPage });
    else if (before !== cursor) await route.fulfill({ status: 400, json: { detail: "Wrong page cursor" } });
    else if (calls.filter(value => value === cursor).length === 1) {
      await route.fulfill({ status: 503, json: { detail: "Temporary connection failure" } });
    } else await route.fulfill({ json: [{ ...run, status: "waiting_for_input" }] });
  });

  await page.goto("/runs");
  const records = page.locator(".activity-record");
  await expect(records).toHaveCount(30);
  const realRecord = page.locator(`.activity-record[data-run-id="${run.id}"]`);
  await expect(realRecord).toHaveCount(0);
  await expect(records.first()).toHaveAttribute("data-run-id", recent[0].id);
  await page.locator(".activity-filter select").selectOption({ label: "Needs attention" });
  await expect(records.first()).toHaveAttribute("data-run-id", firstPage[0].id);
  await expect(records).toHaveCount(30);
  const list = page.locator(".activity-list");
  await list.getByRole("button", { name: "Load more requests", exact: true }).click();
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await expect(retry).toBeVisible();
  await expect(records).toHaveCount(30);
  await retry.click();
  await expect(records).toHaveCount(31);
  expect(calls).toEqual([null, cursor, cursor]);
  await expect(list.getByRole("button", { name: "Load more requests", exact: true })).toHaveCount(0);
  await realRecord.click();
  const link = page.getByRole("link", { name: "Answer question", exact: true });
  await expect(link).toBeVisible();
  const destination = new URL((await link.getAttribute("href"))!, page.url());
  expect(Object.fromEntries(destination.searchParams)).toEqual({ thread: run.thread_id, run: run.id, question: inputId });
  await openLink(link, info.project.name === "mobile");
  await expect(question.locator(":focus")).toBeInViewport();
  await question.getByRole("button", { name: "Skip and let AI continue", exact: true }).click();
  await expect(page.locator(`.agent-question[data-question-id="${inputId}"]`)).toHaveAttribute("data-state", "skipped");
});

test("a decision in another tab clears the waiting record while its detail stays open", async ({ page, context }, info) => {
  test.setTimeout(75_000);
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: "Message input", exact: true });
  const prompt = "Ask my audience before preparing a report for another tab";
  await composer.fill(prompt);
  const started = page.waitForResponse(response => response.request().method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(new URL(response.url()).pathname));
  await composer.press("Enter");
  const run = await (await started).json() as { id: string; thread_id: string };
  const pendingCard = page.getByRole("region", { name: "A question for you", exact: true });
  await expect(pendingCard).toBeVisible({ timeout: 15_000 });
  const inputId = await pendingCard.getAttribute("data-question-id");
  expect(inputId).toBeTruthy();

  await page.goto("/runs");
  await page.locator(".activity-filter select").selectOption({ label: "Needs attention" });
  const record = page.locator(`.activity-record[data-run-id="${run.id}"]`);
  await record.click();
  const detail = page.locator(".activity-detail");
  const pendingLink = detail.getByRole("link", { name: "Answer question", exact: true });
  await expect(pendingLink).toBeVisible();
  const destination = new URL((await pendingLink.getAttribute("href"))!, page.url());
  expect(Object.fromEntries(destination.searchParams)).toEqual({ thread: run.thread_id, run: run.id, question: inputId });

  const nextEvents = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.ok() && url.pathname === `/v1/runs/${run.id}` && Number(url.searchParams.get("after")) > 0;
  }, { timeout: 18_000 });
  const other = await context.newPage();
  await other.goto(destination.href);
  const otherCard = other.locator(`.agent-question[data-question-id="${inputId}"]`);
  const answer = "Readers are incident reviewers.";
  await otherCard.getByRole("button", { name: "Add details" }).click();
  await otherCard.getByRole("textbox").fill(answer);
  await otherCard.getByRole("button", { name: "Answer and continue", exact: true }).click();
  await expect(otherCard).toHaveAttribute("data-state", "answered");
  await other.close();
  await nextEvents;

  await expect(pendingLink).toHaveCount(0, { timeout: 18_000 });
  await expect(record).toHaveCount(0);
  await expect(detail.getByRole("heading", { name: prompt, exact: true })).toBeVisible();
  const receipt = detail.getByRole("link", { name: "View my answer", exact: true });
  await expect(receipt).toBeVisible();
  expect(new URL((await receipt.getAttribute("href"))!, page.url()).href).toBe(destination.href);
  await openLink(receipt, info.project.name === "mobile");
  const reopened = page.locator(`.agent-question[data-question-id="${inputId}"]`);
  await expect(reopened.getByRole("heading")).toBeFocused();
  await expect(reopened.locator("blockquote")).toHaveText(answer);
});
