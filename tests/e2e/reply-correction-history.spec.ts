import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { ReplyCorrectionInput, Run, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function bookClub(page: Page, request: APIRequestContext, mobile: boolean, previous?: "here" | "elsewhere") {
  test.setTimeout(100_000);
  const label = (en: string, zh: string) => mobile ? zh : en;
  const activate = (control: Locator) => mobile ? control.tap() : control.click();
  const button = (root: Locator, name: string) => root.getByRole("button", { name, exact: true });
  const dialog = (name: string) => page.getByRole("dialog", { name, exact: true });
  const original = label("📚 Book club starts at 2 pm on Saturday and at 2 pm on Sunday.", "📚 读书会周六下午两点开始，周日下午两点开始。");
  const two = label("2 pm", "下午两点");
  const four = label("4 pm", "下午四点");
  const sundayOffset = original.lastIndexOf(two);
  const revised = original.slice(0, sundayOffset) + four + original.slice(sundayOffset + two.length);
  const final = revised.replace(two, label("3 pm", "下午三点"));
  const created = await request.post(api + "/threads", {
    headers, data: { agent_id: "agt_operations", title: label("Weekend book club", "周末读书会") },
  });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  async function run(input: string, corrects_reply?: ReplyCorrectionInput): Promise<string> {
    const response = await request.post(api + "/threads/" + id + "/runs", { headers, data: { input, corrects_reply } });
    expect(response.status()).toBe(202);
    const result: Run = await response.json();
    await expect.poll(async () => {
      const check = await request.get(api + "/runs/" + result.id, { headers });
      return (await check.json()).status;
    }, { timeout: 25_000 }).toBe("completed");
    return result.id;
  }
  function pointer(run_id: string, text: string, offset: number, excerpt: string) {
    // DOM selection uses UTF-16, but persisted pointers count Unicode code points.
    const start = [...text.slice(0, offset)].length;
    return { thread_id: id, run_id, role: "assistant" as const, start, end: start + [...excerpt].length };
  }
  const source = await run(label("Write a book club notice with start times for Saturday and Sunday.",
    "请写一句读书会通知，说明周六和周日的开场时间。"));
  const saturday = pointer(source, original, original.indexOf(two), two);
  const sunday = pointer(source, original, sundayOffset, two);
  // Send the question before the source changes, so history must preserve
  // both original times even after a follow-up cites the new time.
  let prior: Run | undefined;
  if (previous) {
    const destination = previous === "here" ? id : (await (await request.post(api + "/threads", { headers,
      data: { agent_id: "agt_operations", title: label("Meeting notes", "活动安排") },
    })).json()).id;
    const sent = await request.post(api + "/threads/" + destination + "/runs", { headers, data: {
      input: label("When do the two sessions start?", "周六和周日的读书会分别几点开始？"),
      message_references: [saturday, sunday],
    } });
    expect(sent.status()).toBe(202);
    prior = await sent.json() as Run;
    await expect.poll(async () => (await (await request.get(api + "/runs/" + prior!.id, { headers })).json()).status,
      { timeout: 25_000 }).toBe("completed");
  }
  const first = await run(label("Move Sunday to 4 pm and keep Saturday as planned.", "周日改到下午四点，周六不变。"),
    { ...sunday, excerpt: two });
  const second = await run(label("Move Saturday to 3 pm and keep Sunday as planned.", "周六改到下午三点，周日不变。"),
    { ...pointer(first, revised, revised.indexOf(two), two), excerpt: two });
  const replacement = pointer(first, revised, revised.indexOf(four), four);

  const posts: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(req.url())) posts.push(req.url());
  });
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  await page.goto("/studio?thread=" + id);
  const answer = (runId: string) => page.locator(`.conversation-turn[data-run-id="${runId}"] .agent-turn`);
  await expect(answer(source).locator(".markdown-answer")).toHaveText(original);
  await expect(answer(first).locator(".markdown-answer")).toHaveText(revised);
  await expect(answer(second).locator(".markdown-answer")).toHaveText(final);
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入"), includeHidden: true });
  const draft = label("Where do we meet?\nDo I need to sign up?", "在哪里集合？\n要提前报名吗？");
  await editor.fill(draft);
  const history = dialog(label("Correction history", "更正记录"));
  const record = (runId: string) => history.locator(`[data-correction-result="${runId}"]`);
  return { label, activate, button, dialog, answer, history, record, source, first, second, original, revised, final,
    saturday, sunday, replacement, two, four, editor, draft, posts, prior };
}

test("follows both corrections from the original reply and compares each with its own source", async ({ page, request }, info) => {
  const mobile = info.project.name === "mobile";
  const { label, activate, button, dialog, answer, history, record, source, first, second, original, revised, final,
    editor, draft, posts } = await bookClub(page, request, mobile);
  const opener = button(answer(source), label("View 2 corrections", "查看 2 次更正"));
  await activate(opener);
  await expect(history.locator("[data-correction-result]")).toHaveCount(2);
  await expect(record(first).locator("del")).toHaveText(label("2 pm", "下午两点"));
  await expect(record(first).locator("ins")).toHaveText(label("4 pm", "下午四点"));
  await expect(record(second).locator("ins")).toHaveText(label("3 pm", "下午三点"));
  await expect(record(second)).toContainText(label("Based on correction 1", "接着第 1 次的回答修改"));
  const compare = label("Compare replies", "对比回答");
  const comparison = dialog(compare);
  const oldName = label("Original reply", "原回答");
  for (const [id, before, after] of [[first, original, revised], [second, revised, final]]) {
    const trigger = button(record(id), compare);
    await activate(trigger);
    await expect(comparison.getByRole("region", { name: label("New reply", "新回答") })).toContainText(after);
    if (mobile) await activate(comparison.getByRole("tab", { name: oldName }));
    await expect(comparison.getByRole("region", { name: oldName })).toContainText(before);
    await page.keyboard.press("Escape");
    await expect(comparison).toBeHidden();
    await expect(trigger).toBeFocused();
  }
  await page.keyboard.press("Escape");
  await expect(history).toBeHidden();
  await expect(opener).toBeFocused();
  await activate(opener);
  await activate(record(second).getByRole("link", { name: label("View new reply", "查看新回答") }));
  await expect(answer(second)).toBeFocused();
  await activate(page.getByRole("link", { name: label("Back to original reply", "返回原回答") }));
  await expect(answer(source)).toBeFocused();
  await expect(editor).toHaveValue(draft);
  expect(posts).toEqual([]);
});

test("replaces only the overlapping draft quote after cancellation and a failed verification", async ({ page, request }, info) => {
  const { label, activate, button, dialog, answer, history, record, source, first, original, revised, saturday, sunday,
    replacement, two, four, editor, draft, posts } = await bookClub(page, request, info.project.name === "mobile");
  const tray = page.locator("section[data-draft-key]");
  const keys = () => tray.locator("[data-review-key]").evaluateAll(rows => rows.map(row => JSON.parse(row.getAttribute("data-review-key")!)));
  async function select(picker: Locator, text: string, offset: number, phrase: string) {
    const raw = picker.locator("textarea");
    await expect(raw).toHaveValue(text);
    await raw.evaluate((el: HTMLTextAreaElement, [start, end]) => {
      el.focus();
      el.setSelectionRange(start, end);
    }, [offset, offset + phrase.length]);
    await expect(picker.getByRole("status")).toContainText(`${[...phrase].length} /`);
  }
  const picker = dialog(label("Quote a reply", "引用回复片段"));
  for (const offset of [original.indexOf(two), original.lastIndexOf(two)]) {
    await activate(button(answer(source), label("More", "更多")));
    await activate(button(answer(source), label("Quote reply", "引用回复")));
    await select(picker, original, offset, two);
    await activate(button(picker, label("Add quote", "添加引用")));
    await expect(picker).toBeHidden();
  }
  const warning = label("Correction available", "这段有更正");
  await expect.poll(keys).toEqual([saturday, sunday]);
  await expect(button(tray, warning)).toHaveCount(1);
  await activate(button(tray.locator("details").nth(1).locator(".."), warning));
  await expect(history.locator("[data-correction-result]")).toHaveCount(1);
  const useNew = button(record(first), label("Use new reply", "换用新回答"));
  const replaceDialog = dialog(label("Select new quote", "选择新引用"));
  const replace = button(replaceDialog, label("Replace quote", "替换引用"));
  async function choose() {
    await activate(useNew);
    const field = replaceDialog.locator("textarea");
    await expect(field).toHaveValue(revised);
    await expect.poll(() => field.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(four);
    await expect(replace).toBeEnabled();
  }
  await choose();
  await select(replaceDialog, revised, 0, revised);
  await activate(button(replaceDialog, label("Cancel", "取消")));
  await expect(history).toBeVisible();
  await expect(useNew).toBeFocused();
  await expect.poll(keys).toEqual([saturday, sunday]);
  await choose();
  await page.route("**/v1/search/messages/preview", route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await activate(replace);
  await expect(replaceDialog.getByRole("alert")).toBeVisible();
  await expect.poll(keys).toEqual([saturday, sunday]);
  await expect(editor).toHaveValue(draft);
  await activate(replace);
  await expect(replaceDialog).toBeHidden();
  await expect(history).toBeHidden();
  async function checkDraft() {
    await expect.poll(keys).toEqual([saturday, replacement]);
    await expect(tray.locator("blockquote")).toHaveText([two, four]);
    await expect(button(tray, warning)).toHaveCount(0);
    await expect(editor).toHaveValue(draft);
    expect(posts).toEqual([]);
  }
  await checkDraft();
  await page.reload();
  await checkDraft();

  // Replacement only edits the draft. Verify the actual saved references once
  // the reader explicitly submits, including the untouched first occurrence.
  const threadUrl = api + "/threads/" + saturday.thread_id;
  const receipt = page.waitForResponse(r => r.url() === threadUrl + "/runs" && r.request().method() === "POST");
  await activate(button(page.locator(".composer-wrap"), label("Send message", "发送消息")));
  const accepted = await receipt;
  expect(accepted.status()).toBe(202);
  expect(accepted.request().postDataJSON()).toMatchObject({ input: draft, message_references: [saturday, replacement] });
  const followup: Run = await accepted.json();
  await expect.poll(async () => (await (await request.get(api + "/runs/" + followup.id, { headers })).json()).status,
    { timeout: 25_000 }).toBe("completed");
  const saved: ThreadMessage[] = (await (await request.get(threadUrl, { headers })).json()).messages;
  const question = saved.find(message => message.run_id === followup.id && message.role === "user");
  expect(question?.parts.filter(part => part.type === "message_reference")).toMatchObject([
    { ...saturday, excerpt: two }, { ...replacement, excerpt: four },
  ]);
  expect(posts).toEqual([threadUrl + "/runs"]);
});

for (const fresh of [true, false]) test("check corrected saved quotes in " + (fresh ? "a new draft" : "another chat after a failed lookup"), async ({ page, request, isMobile }, info) => {
  const { label, activate, button, dialog, saturday, sunday, first, original, revised, history, record, posts } =
    await bookClub(page, request, isMobile);
  const source = api + "/threads/" + saturday.thread_id;
  const title = label("Weekend book club", "周末读书会");
  const phrase = label("2 pm on Saturday", "周六下午两点开始");
  const other = label("2 pm on Sunday", "周日下午两点开始");
  const updated = label("4 pm on Sunday", "周日下午四点开始");
  function pointer(words: string, runId = saturday.run_id) {
    const content = runId === first ? revised : original;
    const start = [...content.slice(0, content.indexOf(words))].length;
    return { ...sunday, run_id: runId, start, end: start + [...words].length };
  }
  const saved = [pointer(phrase), pointer(other)];
  for (const data of saved.slice().reverse()) {
    expect((await request.post(api + "/saved-passages", { headers, data })).ok()).toBe(true);
  }
  const destination = fresh ? "new" : (await (await request.post(api + "/threads", { headers,
    data: { agent_id: "agt_operations", title: label("Meeting notes", "活动安排") },
  })).json()).id;
  const lookup = api + "/search/messages/corrections";
  if (!fresh) {
    let failed = false;
    await page.route(lookup, route => {
      if (!failed && route.request().method() === "POST" && route.request().postDataJSON().start === saved[1].start) {
        failed = true;
        return route.fulfill({ status: 503, json: {} });
      }
      return route.continue();
    });
  }
  const backgroundReads: string[] = [];
  page.on("request", req => {
    if (req.method() === "GET" && (req.url() === source || req.url().startsWith(source + "/runs/"))) backgroundReads.push(req.url());
  });
  await page.goto("/studio?thread=" + destination);
  const draft = label("Draft a reminder for everyone coming this weekend.", "帮我写一条周末读书会的群通知。");
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入"), exact: true, includeHidden: true });
  await editor.fill(draft);
  await activate(button(page.locator(".composer-wrap"), label("Add content and tools", "添加内容与工具")));
  await activate(page.getByRole("button", { name: label("Quote saved passages", "引用收藏"), exact: true }));
  const search = dialog(label("Search workspace", "搜索工作区"));
  const quotes = search.getByRole("option").filter({ hasText: title });
  for (const text of [phrase, other]) await activate(quotes.filter({ hasText: text }).first());
  await activate(button(search, label("Add to draft", "加入草稿")));
  const tray = page.locator("section[data-draft-key]");
  const alert = button(tray, label("Correction available", "这段有更正"));
  if (!fresh) {
    await activate(button(tray, label("Retry correction check", "重新检查更正")));
    await page.unroute(lookup);
    await page.route(source + "/runs/" + first + "/reply", route =>
      route.fulfill({ json: { thread_id: destination, run_id: first, message_id: "other", text: "wrong source" } }), { times: 1 });
  }
  await expect(alert).toHaveCount(1);
  await expect(tray.locator("details").nth(1).locator("..")).toContainText(label("Correction available", "这段有更正"));
  expect(backgroundReads).toEqual([]);
  if (fresh) await page.screenshot({ path: info.outputPath("notice.png"), scale: "css", animations: "disabled" });
  await activate(alert);
  if (!fresh) {
    await expect(history).not.toContainText("wrong source");
    await activate(button(history, label("Retry", "重试")));
  }
  await expect(record(first).locator("ins")).toHaveText(label("4 pm", "下午四点"));
  await expect(history).toContainText(title);
  await expect(history.locator("[data-correction-result]")).toHaveCount(1);
  await expect(history.getByRole("link")).toHaveCount(0);
  expect(await history.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  if (fresh) await page.screenshot({ path: info.outputPath("decision.png"), scale: "css", animations: "disabled" });
  const compare = label("Compare replies", "对比回答");
  await activate(button(history, compare));
  const panel = dialog(compare);
  await expect(panel).toContainText(revised);
  await expect(panel.getByRole("link")).toHaveCount(0);
  await activate(button(panel, label("Back to correction history", "返回更正记录")));
  const useNew = button(record(first), label("Use new reply", "换用新回答"));
  const picker = dialog(label("Select new quote", "选择新引用"));
  await activate(useNew);
  const replace = button(picker, label("Replace quote", "替换引用"));
  await expect(replace).toBeEnabled();
  await expect.poll(() => picker.locator("textarea").evaluate((el: HTMLTextAreaElement) =>
    el.value.slice(el.selectionStart, el.selectionEnd))).toBe(updated);
  if (!fresh) {
    await activate(button(picker, label("Cancel", "取消")));
    await expect(useNew).toBeFocused();
    await activate(useNew);
    await page.route(lookup, async route => {
      const response = await route.fetch();
      return route.fulfill({ json: { ...await response.json(), corrections: [] } });
    }, { times: 1 });
    await activate(replace);
    await expect(picker.getByRole("alert")).toBeVisible();
    await expect(tray.locator("blockquote")).toHaveText([phrase, other]);
    await expect(editor).toHaveValue(draft);
  }
  await activate(replace);
  await expect(history).toBeHidden();
  await expect(tray.locator("blockquote")).toHaveText([phrase, updated]);
  await expect(editor).toHaveValue(draft);
  expect(backgroundReads).not.toContain(source);
  await page.reload();
  await expect(tray.locator("blockquote")).toHaveText([phrase, updated]);
  await expect(editor).toHaveValue(draft);
  expect(posts).toEqual([]);
  const sent = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/runs"));
  await activate(button(page.locator(".composer-wrap"), label("Send message", "发送消息")));
  const response = await sent;
  expect(response.status()).toBe(202);
  const run: Run = await response.json();
  expect(run.thread_id).not.toBe(saturday.thread_id);
  if (!fresh) expect(run.thread_id).toBe(destination);
  await expect.poll(async () => (await (await request.get(api + "/runs/" + run.id, { headers })).json()).status,
    { timeout: 25_000 }).toBe("completed");
  const messages: ThreadMessage[] = (await (await request.get(api + "/threads/" + run.thread_id, { headers })).json()).messages;
  const question = messages.find(m => m.role === "user" && m.run_id === run.id);
  expect(question?.parts.filter(p => p.type === "message_reference")).toMatchObject([
    { ...saved[0], excerpt: phrase }, { ...pointer(updated, first), excerpt: updated },
  ]);
  const bookmarks = await (await request.post(api + "/saved-passages/search", { headers, data: { query: title } })).json();
  for (const original of saved) expect(bookmarks.items).toContainEqual(expect.objectContaining(original));
  expect(posts).toHaveLength(1);
});

for (const where of ["here", "elsewhere"] as const) {
  test("review a correction in a sent quote and its citation " + where, async ({ page, request, isMobile }, info) => {
    const { prior, saturday, sunday, two, four, label, activate, button, dialog, editor, answer, history,
      first, replacement, posts } = await bookClub(page, request, isMobile, where);
    const destination = prior!.thread_id;
    const runId = prior!.id;
    const url = api + "/threads/" + destination;
    const lookup = api + "/search/messages/corrections";
    const checks: unknown[] = [];
    page.on("request", req => {
      if (req.method() === "POST" && req.url() === lookup) checks.push(req.postDataJSON());
    });
    await page.goto("/studio?thread=" + destination);
    const sent = page.locator(`.conversation-turn[data-run-id="${runId}"] .user-message details`);
    const markers = answer(runId).locator(".citation-inline");
    const warning = label("Correction available", "这段有更正");
    const follow = label("Quote new reply", "引用新回答");
    const add = label("Add quote", "添加引用");
    const question = label("Please update Sunday’s invitation.", "请按更正后的时间，重写周日的邀请。");
    const tray = page.locator("section[data-draft-key]");
    await expect(sent).toHaveCount(2);
    await expect(markers).toHaveCount(2);
    await editor.fill(question);
    expect(checks).toEqual([]);
    const saturdayCheck = where === "elsewhere" ? page.waitForResponse(res =>
      res.url() === lookup && res.request().method() === "POST") : undefined;
    await activate(sent.first().locator("summary"));
    if (saturdayCheck) expect((await saturdayCheck).ok()).toBe(true);
    await expect(button(sent.first(), warning)).toHaveCount(0);
    await activate(sent.first().locator("summary"));
    await activate(sent.last().locator("summary"));
    await expect(button(sent.last(), warning)).toBeVisible();
    expect(checks).toEqual(where === "here" ? [] : [saturday, sunday]);
    await expect(sent.last().locator("blockquote")).toHaveText(two);
    await expect.poll(() => sent.last().evaluate(row => {
      const box = row.getBoundingClientRect();
      return [...row.querySelectorAll("a, button")].every(action => {
        const rect = action.getBoundingClientRect();
        return rect.bottom <= box.bottom + 1 && rect.right <= box.right + 1;
      });
    })).toBe(true);
    await page.screenshot({ path: info.outputPath("sent.png"), scale: "css", animations: "disabled" });
    await activate(button(sent.last(), warning));
    await expect(history.locator("ins")).toHaveText(four);
    await expect(history.locator("[data-correction-result]")).toHaveCount(1);
    await expect(history.locator("[data-correction-result]")).toHaveAttribute("data-correction-result", first);
    const choose = button(history, follow);
    const picker = dialog(follow);
    await activate(choose);
    await activate(button(picker, label("Cancel", "取消")));
    await expect(choose).toBeFocused();
    await activate(button(history, label("Close", "关闭")));
    await expect(button(sent.last(), warning)).toBeFocused();
    await expect(tray).toHaveCount(0);
    await activate(sent.last().locator("summary"));

    // The number beside the answer leads to the exact same revision.
    await activate(markers.last());
    const evidence = page.locator("dialog.citation-preview");
    await expect(button(evidence, warning)).toBeVisible();
    await expect(evidence.locator("blockquote")).toHaveText(two);
    await expect(evidence.locator(".citation-preview-passage")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("cited.png"), scale: "css", animations: "disabled" });
    await activate(button(evidence, warning));
    await expect(history.locator("ins")).toHaveText(four);
    await expect(evidence).toHaveCSS("opacity", "0");
    await page.screenshot({ path: info.outputPath("history.png"), scale: "css", animations: "disabled" });
    await activate(button(history, label("Compare replies", "对比回答")));
    const compare = dialog(label("Compare replies", "对比回答"));
    await activate(button(compare, label("Back to correction history", "返回更正记录")));
    await activate(choose);
    await expect.poll(() => picker.locator("textarea").evaluate((el: HTMLTextAreaElement) =>
      el.value.slice(el.selectionStart, el.selectionEnd))).toBe(four);
    await page.screenshot({ path: info.outputPath("choose.png"), scale: "css", animations: "disabled" });
    if (where === "elsewhere") {
      await page.route(lookup, async route => {
        const response = await route.fetch();
        await route.fulfill({ json: { ...await response.json(), corrections: [] } });
      }, { times: 1 });
      await activate(button(picker, add));
      await expect(picker.getByRole("alert")).toBeVisible();
      await expect(tray).toHaveCount(0);
      await expect(editor).toHaveValue(question);
    }
    await activate(button(picker, add));
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(editor).toBeFocused();
    await expect(tray.locator("blockquote")).toHaveText([four]);
    await expect(editor).toHaveValue(question);
    await expect(sent.locator("blockquote")).toHaveText([two, two]);
    await page.screenshot({ path: info.outputPath("follow.png"), scale: "css", animations: "disabled" });
    expect(posts).toEqual([]);
    await page.reload();
    await expect(tray.locator("blockquote")).toHaveText([four]);
    await expect(editor).toHaveValue(question);
    const receipt = page.waitForResponse(res => res.url() === url + "/runs" && res.request().method() === "POST");
    await activate(button(page.locator(".composer-wrap"), label("Send message", "发送消息")));
    const accepted = await receipt;
    expect(accepted.status()).toBe(202);
    expect(accepted.request().postDataJSON().message_references).toEqual([replacement]);
    const followup: Run = await accepted.json();
    await expect(answer(followup.id).locator(".citation-inline")).toHaveCount(1);
    await activate(answer(followup.id).locator(".citation-inline"));
    await expect(evidence.locator("blockquote")).toHaveText(four);
    const saved: ThreadMessage[] = (await (await request.get(url, { headers })).json()).messages;
    const references = (id: string) => saved.find(m => m.run_id === id && m.role === "user")?.parts.filter(p => p.type === "message_reference");
    expect(references(runId)).toMatchObject([{ ...saturday, excerpt: two }, { ...sunday, excerpt: two }]);
    expect(references(followup.id)).toMatchObject([{ ...replacement, excerpt: four }]);
    expect(posts).toEqual([url + "/runs"]);
  });
}

test("cancel a delayed correction check from the source list without changing the draft", async ({ page, request, isMobile }) => {
  const { prior, answer, editor, label, activate, button, dialog, history, posts } = await bookClub(page, request, isMobile, "elsewhere");
  const text = label("Check the new invitation first.", "我想先核对新邀请。");
  await page.goto("/studio?thread=" + prior!.thread_id);
  await editor.fill(text);
  const list = answer(prior!.id).locator(".citation-sources");
  const toggle = list.locator(".citation-sources-toggle");
  if (await toggle.getAttribute("aria-expanded") !== "true") await activate(toggle);
  const rows = list.locator(".citation-source-row");
  await expect(rows.last()).toBeInViewport({ ratio: .98 });
  await activate(rows.last());
  await expect(rows.last()).toHaveAttribute("aria-expanded", "true");
  const opener = button(list, label("Correction available", "这段有更正"));
  await expect(opener).toBeInViewport({ ratio: .98 });
  await activate(opener);
  const name = label("Quote new reply", "引用新回答");
  const choose = button(history, name);
  await activate(choose);
  const picker = dialog(name);
  const preview = api + "/search/messages/preview";
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let holding = false;
  let released = false;
  await page.route(preview, async route => {
    const response = await route.fetch();
    holding = true;
    await pending;
    try { await route.fulfill({ response }); } finally { released = true; }
  }, { times: 1 });
  try {
    await activate(button(picker, label("Add quote", "添加引用")));
    await expect.poll(() => holding).toBe(true);
    await activate(button(picker, label("Cancel", "取消")));
    await expect(choose).toBeFocused();
  } finally {
    release();
  }
  await expect.poll(() => released).toBe(true);
  await activate(button(history, label("Close", "关闭")));
  await expect(opener).toBeFocused();
  await activate(rows.first());
  await expect(opener).toHaveCount(0);
  await expect(editor).toHaveValue(text);
  await expect(page.locator("section[data-draft-key]")).toHaveCount(0);
  expect(posts).toEqual([]);
});
