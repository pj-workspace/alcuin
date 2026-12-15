import { expect, test, type Locator, type Page } from "@playwright/test";

async function askAboutReport(page: Page, zh: boolean) {
  const activate = (button: Locator) => zh ? button.tap() : button.click();
  const original = zh ? "阅读室周五下午两点开放，请提前十分钟到服务台登记。"
    : "The reading room opens at 2 pm on Friday. Register at the desk ten minutes beforehand.";
  const excerpt = zh ? "请提前十分钟到服务台登记。" : "Register at the desk ten minutes beforehand.";
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
  await composer.fill(zh ? "请帮我看看这份开放安排。阅读室周五下午两点开放。"
    : "Please review the reading room schedule. The reading room opens at 2 pm on Friday.");
  await composer.press("Enter");
  await expect(page.locator(".assistant-output")).toContainText(original, { timeout: 15_000 });
  const previous = await page.locator(".conversation-turn").getAttribute("data-run-id");
  await composer.fill(zh ? "请先问我报告给谁看，再整理提纲。" : "Ask my audience before preparing a report");
  await expect(page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true })).toBeEnabled();
  await composer.press("Enter");
  const card = page.locator(".agent-question");
  await expect(card).toHaveAttribute("data-state", "pending", { timeout: 15_000 });
  const run = await page.locator(".conversation-turn").filter({ has: card }).getAttribute("data-run-id");
  const input = await card.getAttribute("data-question-id");
  const thread = new URL(page.url()).searchParams.get("thread");
  const path = `/v1/runs/${run}/inputs/${input}`;
  const key = "alcuin:question:v1:" + JSON.stringify(["ws_demo", thread, run, input]);
  const stored = () => page.evaluate(key => sessionStorage.getItem(key), key);
  const posted: unknown[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().endsWith(path)) posted.push(req.postDataJSON());
  });

  const attach = card.getByRole("button", { name: zh ? "引用上文" : "Quote earlier reply", exact: true });
  const change = card.getByRole("button", { name: zh ? "更换引用" : "Change quote", exact: true });
  const list = page.getByRole("dialog", { name: zh ? "选择上文" : "Choose an earlier reply" });
  const picker = page.getByRole("dialog", { name: zh ? "选择回答的依据" : "Choose a passage for your answer" });
  const passage = card.locator("[data-answer-passage]");
  const submit = card.getByRole("button", { name: zh ? "回答并继续" : "Answer and continue", exact: true });
  async function choose(trigger = attach) {
    await activate(trigger);
    await expect(list.locator("[data-earlier-reply]")).toHaveCount(1);
    await activate(list.locator(`[data-earlier-reply="${previous}"]`));
    await expect(picker.getByRole("textbox")).toHaveValue(original);
  }
  const confirm = picker.getByRole("button", { name: zh ? "引用到回答" : "Quote in answer", exact: true });
  return { original, excerpt, composer, previous, thread, card, path, stored, posted, activate,
    attach, change, list, picker, passage, submit, choose, confirm };
}

test("a selected part of an earlier chat reply survives encrypted recovery and opens from the submitted answer", async ({ page }, info) => {
  test.setTimeout(60_000);
  const zh = info.project.name === "mobile";
  const { original, excerpt, composer, previous, thread, card, path, stored, posted, activate,
    change, picker, passage, submit, choose, confirm } = await askAboutReport(page, zh);
  const choice = card.getByRole("radio", { name: zh ? "管理层" : "Management" });
  await choice.check();
  await choose();
  const start = original.indexOf(excerpt);
  await picker.getByRole("textbox").evaluate((field: HTMLTextAreaElement, start) => {
    field.setSelectionRange(start, field.value.length);
  }, start);
  await expect(picker.getByRole("status")).toContainText(`${excerpt.length} /`);
  await activate(confirm);
  await expect(passage).toContainText(excerpt);
  await expect(passage).not.toContainText(zh ? "周五" : "Friday");
  await expect(choice).toBeChecked();
  await card.getByRole("button", { name: zh ? "补充说明" : "Add details" }).click();
  const answer = card.getByRole("textbox");
  const draft = zh ? "管理层，请说明到场登记的安排。" : "Management. Include arrival instructions.";
  await answer.fill(draft);
  await choose(change);
  await expect(picker.getByRole("status")).toContainText(`${excerpt.length} /`);
  await activate(picker.getByRole("button", { name: zh ? "取消" : "Cancel", exact: true }));
  await expect(change).toBeFocused();
  await expect(answer).toHaveValue(draft);
  await expect(passage).toContainText(excerpt);
  await expect(composer).toHaveValue("");
  await expect.poll(stored).toMatch(/^q2\.e1\./);
  expect(await page.evaluate(texts => [localStorage, sessionStorage].some(storage =>
    Object.values(storage).some(value => texts.some(text => value.includes(text)))), [draft, excerpt])).toBe(false);
  await page.reload();
  await expect(answer).toHaveValue(draft);
  await expect(passage).toContainText(excerpt);
  await passage.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("draft.png"), animations: "disabled", scale: "css" });
  expect(posted).toEqual([]);
  await activate(submit);
  await expect(card).toHaveAttribute("data-state", "answered");
  await expect(page.locator(".assistant-output").last()).toContainText(zh ? "请安排服务台提前十分钟开始办理登记" : "Please staff the desk from 1:50 pm");
  expect(posted).toEqual([{ answer: draft, skip: false, reply_reference: {
    thread_id: thread, run_id: previous, role: "assistant", start, end: original.length, excerpt,
  } }]);
  await expect.poll(stored).toBeNull();
  await expect(passage).toContainText(excerpt);
  const loaded = page.waitForResponse(res => res.request().method() === "GET" && res.url().endsWith(path + "/reply-reference"));
  await page.reload();
  await expect(card.locator(".agent-question-receipt")).toHaveText(draft);
  await card.scrollIntoViewIfNeeded();
  expect((await loaded).status()).toBe(200);
  await expect(passage).toContainText(excerpt);
  await expect(passage.locator("[data-remove-passage]")).toHaveCount(0);
  await activate(passage.locator("[data-show-passage]"));
  await expect(passage.locator("mark")).toHaveText(excerpt);
  await expect(passage).toContainText(zh ? "周五" : "Friday");
  await passage.locator("mark").scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("receipt.png"), animations: "disabled", scale: "css" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // This fixture supplied both records but cited neither. Don't invent a marker.
  const output = page.locator(".assistant-output").last();
  await expect(output.locator(".citation-inline")).toHaveCount(0);
  const list = output.locator(".citation-sources");
  await activate(list.locator(".citation-sources-toggle"));
  await expect(list.locator(".citation-group-label")).toHaveText(zh ? "其他来源" : "Other sources");
  const quoted = list.locator(".citation-source-row").filter({ hasText: zh ? "你回答时引用的片段" : "Passage quoted in your answer" });
  const detail = list.locator("[data-answer-quote-evidence]");
  await expect(detail).toHaveCount(0);
  await activate(quoted);
  await expect(detail.locator("[data-quote-excerpt]")).toHaveText(excerpt);
  await activate(detail.locator("[data-view-quoted-reply]"));
  await activate(page.getByRole("link", { name: zh ? "返回提问" : "Back to question" }));
  await expect(card.locator("h3")).toBeFocused();
  if (zh) await activate(page.getByRole("tab", { name: "画布", exact: true }));
  else await activate(page.getByRole("button", { name: "Open canvas", exact: true }));
  await activate(page.getByRole("tab", { name: zh ? "执行过程" : "Activity", exact: true }));
  const activity = page.getByRole("list", { name: zh ? "本轮执行过程" : "Activity for this turn" });
  const row = activity.locator('li[data-event="citation.created"]').filter({
    hasText: zh ? "将你选的 AI 回复列为来源" : "Added the AI reply you quoted",
  });
  await expect(row).toBeVisible();
  await expect(row.locator("[data-answer-quote-evidence]")).toHaveCount(0);
  await activate(row.locator("summary").first());
  await expect(row.locator("[data-quote-excerpt]")).toHaveText(excerpt);
  await activate(row.locator("summary").first());
  await expect(row.locator("[data-answer-quote-evidence]")).toHaveCount(0);
  expect(posted).toHaveLength(1);
});

test("a chat quote alone cannot answer, and removing or skipping never sends the quote", async ({ page }, info) => {
  test.setTimeout(45_000);
  const zh = info.project.name === "mobile";
  const { card, attach, list, passage, submit, choose, activate, confirm, posted, stored } = await askAboutReport(page, zh);
  await activate(attach);
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(attach).toBeFocused();
  await expect(passage).toHaveCount(0);
  await choose();
  await activate(confirm);
  await expect(passage).toBeVisible();
  await expect(submit).toBeDisabled();
  const choice = card.getByRole("radio").first();
  await choice.check();
  await activate(passage.locator("[data-remove-passage]"));
  await expect(passage).toHaveCount(0);
  await expect(choice).toBeChecked();
  await choose();
  await activate(confirm);
  await expect(passage).toBeVisible();
  expect(posted).toEqual([]);
  await activate(card.getByRole("button", { name: zh ? "跳过，由 AI 继续" : "Skip and let AI continue" }));
  await expect(card).toHaveAttribute("data-state", "skipped");
  expect(posted).toEqual([{ answer: "", skip: true }]);
  await expect.poll(stored).toBeNull();
  await page.reload();
  await expect(card).toHaveAttribute("data-state", "skipped");
  await expect(passage).toHaveCount(0);
});

test("replace a quote, recover its receipt and open the original web source without resubmitting", async ({ page, request }) => {
  test.setTimeout(60_000);
  const api = "http://localhost:8100/v1";
  const headers = { "X-Alcuin-Workspace": "ws_demo" };
  const agent = await request.post(api + "/studio/chat-agent", { headers });
  const thread = await request.post(api + "/threads", { headers, data: {
    agent_id: (await agent.json()).id, title: "Weekend hours",
  } });
  const id = (await thread.json()).id;
  async function seed(input: string, web_query?: string) {
    const response = await request.post(api + "/threads/" + id + "/runs", { headers, data: { input, web_query } });
    expect(response.status()).toBe(202);
    const run = (await response.json()).id;
    await expect.poll(async () => (await (await request.get(api + "/runs/" + run, { headers })).json()).status).toBe("completed");
  }
  await seed("When does the reading room open?", "City Archives Saturday reading room hours");
  await seed("Please review the reading room schedule. The reading room opens at 2 pm on Friday.");
  await page.addInitScript(() => {
    localStorage.setItem("alcuin-locale", "en");
    localStorage.setItem("alcuin-theme", "dark");
  });
  await page.goto("/studio?thread=" + id);
  const composer = page.getByRole("textbox", { name: "Message input", exact: true });
  await composer.fill("Ask my audience before preparing a report");
  await composer.press("Enter");
  const card = page.locator(".agent-question");
  const passage = card.locator("[data-answer-passage]");
  const options = page.locator("dialog [data-earlier-reply]");
  await card.getByRole("radio", { name: "Engineering" }).check();
  await card.getByRole("button", { name: "Quote earlier reply" }).click();
  await expect(options).toHaveCount(2);
  await options.first().click();
  await page.getByRole("button", { name: "Back to earlier replies" }).click();
  await options.first().click();
  await page.getByRole("button", { name: "Quote in answer" }).click();
  await expect(passage).toContainText("Friday");
  await card.getByRole("button", { name: "Change quote" }).click();
  await expect(options.first()).toHaveAttribute("aria-current", "true");
  await expect(options.last()).not.toContainText("[[cite:");
  await options.last().click();
  await expect(page.getByRole("dialog").getByRole("textbox")).not.toHaveValue(/\[\[cite:/);
  await page.getByRole("button", { name: "Replace quote" }).click();
  await expect(passage).toContainText("Saturdays");
  await expect(passage).not.toContainText("Friday");
  await expect(passage).not.toContainText("[[cite:");
  await page.route("**/inputs/*/reply-reference", route => route.fulfill({ status: 503 }), { times: 1 });
  let submissions = 0;
  page.on("request", req => {
    if (req.method() === "POST" && req.url().includes("/inputs/")) submissions++;
  });
  await card.getByRole("button", { name: "Answer and continue" }).click();
  await expect(card.locator(".agent-question-receipt")).toHaveText("Engineering");
  await expect(page.locator(".assistant-output").last()).toContainText("Saturday schedule");
  await card.scrollIntoViewIfNeeded();
  await card.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(passage).toContainText("Saturdays");
  await passage.locator("[data-show-passage]").click();
  const source = passage.locator("mark").getByRole("button");
  await source.click();
  await expect(page.getByRole("dialog")).toContainText("City Archives visiting hours");
  await page.keyboard.press("Escape");
  await expect(source).toBeFocused();
  expect(submissions).toBe(1);
});

test("a rejected passage keeps both the answer and the separate next message intact", async ({ page }, info) => {
  test.setTimeout(45_000);
  const zh = info.project.name === "mobile";
  const { card, composer, original, passage, choose, confirm, activate, submit, path, stored, posted } = await askAboutReport(page, zh);
  const next = zh ? "下一条消息，先别发送。" : "A separate question for later.";
  const answer = zh ? "给管理层的简报。" : "A brief for management.";
  await composer.fill(next);
  await activate(card.getByRole("button", { name: zh ? "补充说明" : "Add details" }));
  await card.getByRole("textbox").fill(answer);
  await choose();
  await activate(confirm);
  await expect(passage).toContainText(original);
  await page.route("**" + path, route => route.fulfill({ status: 409, json: { detail: "The selected excerpt has changed" } }), { times: 1 });
  await activate(submit);
  await expect(card.getByRole("alert")).toContainText(zh ? "无法核对这段引用" : "Couldn’t verify this quote");
  await expect(card.getByRole("textbox")).toHaveValue(answer);
  await expect(passage).toContainText(original);
  await expect(composer).toHaveValue(next);
  await expect.poll(stored).toMatch(/^q2\.e1\./);
  await activate(passage.locator("[data-remove-passage]"));
  await expect(card.getByRole("alert")).toHaveCount(0);
  await activate(submit);
  await expect(card.locator(".agent-question-receipt")).toHaveText(answer);
  await expect(passage).toHaveCount(0);
  await expect(composer).toHaveValue(next);
  expect(posted).toHaveLength(2);
  expect(posted[1]).toEqual({ answer, skip: false });
});
