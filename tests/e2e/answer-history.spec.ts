import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Run, ThreadDetail } from "../../packages/contracts/src/index";

const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });
const runs = /\/v1\/threads\/[^/]+\/runs$/;

test.setTimeout(60_000);

async function correctedThread(page: Page, zh: boolean, followup?: string) {
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
  const send = button(page, zh ? "发送消息" : "Send message");
  const turn = (id: string) => page.locator(`.conversation-turn[data-run-id="${id}"]`);
  const reply = (id: string) => turn(id).locator(".agent-turn");
  const completed = (id: string) => expect(button(reply(id), zh ? "更多" : "More")).toBeVisible({ timeout: 15_000 });
  let posts = 0;
  page.on("request", request => {
    if (request.method() === "POST" && runs.test(new URL(request.url()).pathname)) posts++;
  });
  async function submit(action: Locator) {
    const accepted = page.waitForResponse(response =>
      response.request().method() === "POST" && runs.test(new URL(response.url()).pathname));
    await action.click();
    const response = await accepted;
    expect(response.status()).toBe(202);
    return { run: await response.json() as Run, body: response.request().postDataJSON() };
  }

  const original = zh ? "夜班交接主管。" : "Night-shift supervisors preparing the handover.";
  const first = zh ? "负责发布的研发团队。" : "The engineering team managing the release.";
  const latest = zh ? "负责发布的设计团队。" : "The design team managing the release.";
  const draft = followup ?? (zh ? "报告的受众从谁改成了谁？请分别引用两次回答。" : "How did the report audience change? Cite both answers.");
  await composer.fill(zh ? "先问我报告给谁看，再引用我的受众要求。"
    : "Ask my audience before drafting the report, then cite my audience requirement.");
  const { run } = await submit(send);
  const card = turn(run.id).locator(".agent-question");
  await button(card, zh ? "补充说明" : "Add details").click();
  await card.getByRole("textbox").fill(original);
  await button(card, zh ? "回答并继续" : "Answer and continue").click();
  await completed(run.id);

  async function update(answer: string) {
    await button(card, zh ? "更正回答" : "Update answer").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox").fill(answer);
    const result = await submit(button(dialog, zh ? "更新并重新回答" : "Update and reply"));
    await expect(dialog).toBeHidden();
    await completed(result.run.id);
    return result.run.id;
  }
  const earlierId = await update(first);
  const latestId = await update(latest);
  await composer.fill(draft);
  await expect(composer).toHaveValue(draft);
  const historyLabel = zh ? "回答记录" : "Answer history";
  await expect(button(card, historyLabel)).toBeVisible();
  const earlierTurn = turn(earlierId).locator(".user-turn");
  return { original, first, latest, run, earlierId, latestId, composer, draft, send, card, earlierTurn,
    historyLabel, completed, reply, submit, posts: () => posts };
}

test("compare and quote two updates from an earlier turn and return to the cited update", async ({ page, isMobile }) => {
  const zh = isMobile;
  const { original, first, latest, run, earlierId, latestId, composer, draft, send, earlierTurn,
    historyLabel, completed, reply, submit, posts } = await correctedThread(page, zh);
  await button(earlierTurn, historyLabel).click();
  const history = page.getByRole("dialog", { name: historyLabel, exact: true });
  const item = (name: string) => history.locator("li").filter({ has: page.getByRole("checkbox", { name, exact: true }) });
  const initial = item(zh ? "选择原回答" : "Select original answer");
  const earlier = item(zh ? "选择第 1 次更正" : "Select update 1");
  const current = item(zh ? "选择最新回答" : "Select latest answer");
  await expect(initial).toContainText(original);
  await expect(earlier).toContainText(first);
  await expect(current).toContainText(latest);
  // Check newest first to verify that the draft still follows chronology.
  await current.getByRole("checkbox").check();
  await earlier.getByRole("checkbox").check();
  await expect(earlier.locator("del")).toHaveText(zh ? "研发" : "engineering");
  await expect(current.locator("ins")).toHaveText(zh ? "设计" : "design");
  await expect(initial.locator("del, ins")).toHaveCount(0);

  const quote = button(history, zh ? "引用所选回答" : "Quote selected answers");
  const reviewLabel = zh ? "查看提问来源" : "Review question sources";
  const tray = button(page, reviewLabel);
  let mismatch = true;
  await page.route("**/citation-preview", async route => {
    if (!mismatch || route.request().postDataJSON().run_id !== latestId) return route.continue();
    mismatch = false;
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), snippet: "wrong preview" } });
  });
  await quote.click();
  await expect(history.getByRole("alert")).toBeVisible();
  await expect(history).not.toContainText("wrong preview");
  await expect(page.locator(".citation-review-tray")).toHaveCount(0);
  await expect(composer).toHaveValue(draft);
  expect(posts()).toBe(3);
  await quote.click();
  await expect(history).toBeHidden();
  await expect(tray).toContainText(zh ? "已选 2 个来源" : "2 selected sources");
  await tray.click();
  const review = page.getByRole("dialog", { name: reviewLabel, exact: true });
  await expect(review.locator(".citation-draft-item blockquote")).toHaveText([first, latest]);
  await button(review, zh ? "返回提问" : "Back to question").click();
  await expect(composer).toHaveValue(draft);
  expect(posts()).toBe(3);

  async function readThread() {
    const response = await page.request.get(`http://localhost:8100/v1/threads/${run.thread_id}`, {
      headers: { "X-Alcuin-Workspace": "ws_demo" },
    });
    expect(response.ok()).toBeTruthy();
    return await response.json() as ThreadDetail;
  }
  const detail = await readThread();
  const pointers = [earlierId, latestId].map((id, index) => {
    const source = detail.citation_events?.find(event => event.run_id === id && event.type === "citation.created"
      && event.payload.snippet === [first, latest][index]);
    expect(source?.payload).toMatchObject({ source: "human_answer", metadata: { run_id: id, original_run_id: run.id } });
    return { run_id: id, event_id: source!.id };
  });
  const comparison = await submit(send);
  expect(comparison.body.input).toBe(draft);
  expect(comparison.body.citation_references).toEqual(pointers);
  expect(comparison.body.updates_answer ?? null).toBeNull();
  for (const text of [original, first, latest, "wrong preview", "answer://"]) expect(JSON.stringify(comparison.body)).not.toContain(text);
  await completed(comparison.run.id);
  const saved = await readThread();
  const events = saved.citation_events?.filter(event => event.run_id === comparison.run.id);
  expect(events).toHaveLength(2);
  const ids = pointers.map((pointer, index) => {
    const event = events?.find(event => event.payload.source_event_id === pointer.event_id);
    expect(event?.payload).toMatchObject({
      source_run_id: pointer.run_id, snippet: [first, latest][index], citation_id: expect.stringMatching(/^s\d+$/),
    });
    return event!.payload.citation_id;
  });
  expect(ids[0]).not.toEqual(ids[1]);
  const assistant = saved.messages.find(message => message.run_id === comparison.run.id && message.role === "assistant");
  const text = `${zh ? "更正一：" : "Update A: "}${first} [[cite:${ids[0]}]]\n\n`
    + `${zh ? "更正二：" : "Update B: "}${latest} [[cite:${ids[1]}]]`;
  expect(assistant?.parts).toContainEqual({ type: "text", text });

  await page.reload();
  const citations = reply(comparison.run.id).locator(".citation-inline");
  await expect(citations).toHaveCount(2);
  await citations.first().click();
  const preview = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
  await expect(preview.locator(".citation-excerpt")).toHaveText(first);
  await preview.getByRole("link", { name: zh ? "查看更正" : "View update", exact: true }).click();
  await expect(earlierTurn).toBeFocused();
});


test("compare an earlier reply with the latest after reload and quote both without resending an update", async ({ page, isMobile }) => {
  const zh = isMobile;
  const { first, latest, run, earlierId, latestId, composer, draft, send, historyLabel, reply, submit, posts, completed } =
    await correctedThread(page, zh, zh ? "两条回复分别写给谁？请引用原文。" : "Who is each reply for? Cite both replies.");
  await page.reload();
  await expect(composer).toHaveValue(draft);
  const earlier = reply(earlierId);
  await button(earlier, zh ? "参考的更正" : "Updated answers in context").click();
  await button(earlier, zh ? "对比最新回答" : "Compare with latest").click();

  const history = page.getByRole("dialog", { name: historyLabel, exact: true });
  const checkbox = (name: string) => history.getByRole("checkbox", { name, exact: true });
  async function checkSelection() {
    await expect(history).toBeVisible();
    await expect(checkbox(zh ? "选择原回答" : "Select original answer")).not.toBeChecked();
    await expect(checkbox(zh ? "选择第 1 次更正" : "Select update 1")).toBeChecked();
    await expect(checkbox(zh ? "选择最新回答" : "Select latest answer")).toBeChecked();
  }
  await checkSelection();
  const title = zh ? "对比 AI 回复" : "Compare AI replies";
  const compare = button(history, title);
  const dialog = page.getByRole("dialog", { name: title, exact: true });
  await compare.click();
  const claim = (answer: string) => zh ? `这份报告现在写给${answer}` : `The current audience is ${answer}`;
  const earlierName = zh ? "较早的回复" : "Earlier reply";
  const laterName = zh ? "较新的回复" : "Later reply";
  async function checkPane(name: string, answer: string, other: string) {
    const pane = dialog.getByRole("region", { name, exact: true });
    await expect(pane).toBeVisible();
    await expect(pane.locator("p[dir=auto]").first()).toHaveText(answer);
    await expect(pane).toContainText(claim(answer));
    await expect(pane).not.toContainText(claim(other));
  }
  await checkPane(laterName, latest, first);
  const highlights = button(dialog, zh ? "标出回复差异" : "Highlight differences");
  await expect(highlights).toHaveAttribute("aria-pressed", "true");
  const marks = () => page.evaluate(() => ["alcuin-reply-before", "alcuin-reply-after"].map(name => {
    const mark = CSS.highlights.get(name);
    return mark ? [...mark].map(range => range.toString()).join("") : null;
  }));
  await expect.poll(marks).toEqual(zh ? ["研发", "设计"] : ["engineering", "design"]);
  await highlights.click();
  await expect.poll(marks).toEqual([null, null]);
  await highlights.click();
  const changeCount = button(dialog, zh ? "1 处变化" : "1 change");
  await changeCount.click();
  await expect(dialog.locator("[data-current-change]")).toContainText([claim(first), claim(latest)]);
  await expect(button(dialog, zh ? "引用这两段" : "Quote both passages")).toBeVisible();
  await changeCount.click();
  await expect(dialog.locator("[data-current-change]")).toHaveCount(0);
  if (isMobile) {
    await expect(dialog.getByRole("tab", { name: laterName })).toHaveAttribute("aria-selected", "true");
    await dialog.getByRole("tab", { name: earlierName }).click();
    await expect(dialog.getByRole("region", { name: laterName })).toBeHidden();
  }
  await checkPane(earlierName, first, latest);
  await button(dialog, zh ? "返回回答记录" : "Back to answer history").click();
  await checkSelection();
  await expect(compare).toBeFocused();
  await expect.poll(marks).toEqual([null, null]);
  await compare.click();
  await button(dialog, zh ? "引用两条回复" : "Quote both replies").click();
  await expect(dialog).toBeHidden();
  await expect(history).toBeHidden();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(draft);

  // The stored text includes any citation markers hidden by the rendered panes.
  const response = await page.request.get(`http://localhost:8100/v1/threads/${run.thread_id}`, {
    headers: { "X-Alcuin-Workspace": "ws_demo" },
  });
  expect(response.ok()).toBeTruthy();
  const detail = await response.json() as ThreadDetail;
  const ids = [earlierId, latestId];
  const excerpts = ids.map((id, index) => {
    const message = detail.messages.find(item => item.role === "assistant" && item.run_id === id);
    const text = message?.parts.flatMap(part => part.type === "text" ? [part.text] : []).join("") ?? "";
    expect(text).toContain(claim([first, latest][index]!));
    return text;
  });
  await expect(page.locator("section[data-draft-key] blockquote")).toHaveText(excerpts);
  await expect(page.locator("section[data-draft-key] summary strong")).toHaveText([earlierName, laterName]);
  await expect(page.locator("section[data-draft-key] summary mark")).toHaveText(zh ? ["研发", "设计"] : ["engineering", "design"]);
  expect(posts()).toBe(3);
  const { body, run: comparison } = await submit(send);
  expect(body.input).toBe(draft);
  expect(body.message_references).toEqual(ids.map((run_id, index) => ({
    thread_id: run.thread_id, run_id, role: "assistant", start: 0, end: Array.from(excerpts[index]!).length,
  })));
  expect(body.updates_answer ?? null).toBeNull();
  expect(body.citation_references ?? []).toEqual([]);
  expect(posts()).toBe(4);
  const posted = page.locator(`.conversation-turn[data-run-id="${comparison.id}"] .user-turn`);
  await expect(posted.locator("summary strong")).toHaveText([earlierName, laterName]);
  await completed(comparison.id);
  await page.reload();
  await expect(posted.locator("summary strong")).toHaveText([earlierName, laterName]);
  const citations = reply(comparison.id).locator(".citation-inline");
  await expect(citations).toHaveCount(2);
  for (const [index, id] of ids.entries()) {
    await citations.nth(index).click();
    const preview = page.locator("dialog.citation-preview");
    await expect(preview).toContainText([earlierName, laterName][index]);
    await expect(preview.locator(".citation-excerpt")).toContainText(claim([first, latest][index]));
    const link = preview.getByRole("link", { name: zh ? "查看原消息" : "Open original message" });
    expect(new URL((await link.getAttribute("href"))!, page.url()).searchParams.get("run")).toBe(id);
    await preview.press("Escape");
    await expect(preview).toBeHidden();
  }
  expect(posts()).toBe(4);
});

test("compare the original and latest replies from activity without repeating the request", async ({ page, isMobile }) => {
  const zh = isMobile;
  const { original, latest, earlierId, composer, draft, historyLabel, reply, posts } = await correctedThread(page, zh);
  await button(reply(earlierId), zh ? "更多" : "More").click();
  await button(reply(earlierId), zh ? "查看执行过程" : "View activity").click();
  const activity = page.locator("#canvas-panel-trace");
  const context = button(activity, zh ? "参考的更正" : "Updated answers in context");
  await context.click();
  const trigger = button(activity, zh ? "对比最新回答" : "Compare with latest");
  await trigger.click();
  const history = page.getByRole("dialog", { name: historyLabel, exact: true });
  await history.getByRole("checkbox", { name: zh ? "选择第 1 次更正" : "Select update 1" }).uncheck();
  await history.getByRole("checkbox", { name: zh ? "选择原回答" : "Select original answer" }).check();
  const title = zh ? "对比 AI 回复" : "Compare AI replies";
  await button(history, title).click();
  const comparison = page.getByRole("dialog", { name: title, exact: true });
  const last = comparison.getByRole("region", { name: zh ? "较新的回复" : "Later reply", exact: true });
  await expect(last.locator("p[dir=auto]").first()).toHaveText(latest);
  if (isMobile) await comparison.getByRole("tab", { name: "较早的回复" }).click();
  const first = comparison.getByRole("region", { name: zh ? "较早的回复" : "Earlier reply", exact: true });
  await expect(first.locator("p[dir=auto]").first()).toHaveText(original);
  await comparison.press("Escape");
  await expect(history.getByRole("checkbox").first()).toBeChecked();
  await history.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(context).toHaveAttribute("aria-expanded", "true");
  await trigger.click();
  await button(history, title).click();
  await button(comparison, zh ? "引用两条回复" : "Quote both replies").click();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(draft);
  await expect(page.locator("section[data-draft-key] summary strong")).toHaveText(
    zh ? ["较早的回复", "较新的回复"] : ["Earlier reply", "Later reply"]);
  expect(posts()).toBe(3);
});

test("reuse is reviewed before sending and an older quote survives the new correction", async ({ page, isMobile }) => {
  const zh = isMobile;
  const { first, latest, run, earlierId, card, composer, draft, historyLabel, completed, submit, posts } =
    await correctedThread(page, zh);

  // Reproduce a compact thread response. The full source is still held by the API.
  let compact = false;
  await page.route("**/v1/threads/" + run.thread_id, async route => {
    const response = await route.fetch();
    const detail = await response.json() as ThreadDetail;
    const citations = detail.citation_events?.filter(event => event.run_id !== earlierId);
    compact = !!citations && citations.length < detail.citation_events!.length;
    await route.fulfill({ response, json: { ...detail, citation_events: citations } });
  });
  await page.reload();
  const trigger = button(card, historyLabel);
  const history = page.getByRole("dialog", { name: historyLabel, exact: true });
  const select = history.getByRole("checkbox", { name: zh ? "选择第 1 次更正" : "Select update 1" });
  const quote = button(history, zh ? "引用所选回答" : "Quote selected answers");
  const reuse = button(history, zh ? "用这条更正" : "Reuse as update");
  const editor = page.getByRole("dialog", { name: zh ? "更正回答" : "Update answer", exact: true });
  const tray = button(page, zh ? "查看提问来源" : "Review question sources");
  await trigger.click();
  expect(compact).toBe(true);
  await expect(history.locator("li")).toHaveCount(3);
  await select.check();
  const lookup = page.waitForResponse(response => response.request().method() === "GET"
    && new URL(response.url()).pathname === "/v1/runs/" + earlierId + "/citations");
  await quote.click();
  expect((await lookup).status()).toBe(200);
  await expect(composer).toBeFocused();
  await expect(tray).toContainText(zh ? "较早的更正" : "Earlier update");
  await expect(composer).toHaveValue(draft);
  await trigger.click();
  await select.check();
  await expect(quote).toBeDisabled();
  await expect(history.getByRole("status")).toHaveText(zh ? "已在草稿中" : "Already in your draft");
  await reuse.click();
  await expect(editor.getByRole("textbox")).toHaveValue(first);
  await button(editor, zh ? "取消" : "Cancel").click();
  await expect(trigger).toBeFocused();
  expect(posts()).toBe(3);
  await button(card, zh ? "更正回答" : "Update answer").click();
  await expect(editor.getByRole("textbox")).toHaveValue(latest);
  await editor.press("Escape");
  await expect(editor).toBeHidden();

  await trigger.click();
  await select.check();
  await reuse.click();
  await expect(editor.getByRole("textbox")).toHaveValue(first);
  const update = await submit(button(editor, zh ? "更新并重新回答" : "Update and reply"));
  expect(update.body.updates_answer.run_id).toEqual(run.id);
  expect(update.body.input).toEqual(first);
  expect(update.body.citation_references ?? []).toEqual([]);
  await completed(update.run.id);
  expect(posts()).toBe(4);
  await expect(composer).toHaveValue(draft);
  await expect(tray).toContainText(zh ? "较早的更正" : "Earlier update");
  await page.reload();
  await trigger.click();
  await expect(history.locator("li")).toHaveCount(4);
  await expect(history.locator("li").last()).toContainText(first);
  await expect(history.locator("li").nth(2)).toContainText(latest);
});
