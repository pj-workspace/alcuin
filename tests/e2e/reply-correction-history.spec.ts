import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { ReplyCorrectionInput, Run, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function bookClub(page: Page, request: APIRequestContext, mobile: boolean) {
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
    saturday, sunday, replacement, two, four, editor, draft, posts };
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
