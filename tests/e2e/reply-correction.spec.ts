import { expect, test, type Locator } from "@playwright/test";
import type { Run, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

test("corrects only the selected occurrence and keeps the original reply and pending draft", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const mobile = info.project.name === "mobile";
  const label = (en: string, zh: string) => mobile ? zh : en;
  const activate = (control: Locator) => mobile ? control.tap() : control.click();
  const title = label("Weekend book club", "周末读书会");
  const question = label("Write a book club notice with start times for Saturday and Sunday.", "请写一句读书会通知，说明周六和周日的开场时间。");
  const original = label("📚 Book club starts at 2 pm on Saturday and at 2 pm on Sunday.", "📚 读书会周六下午两点开始，周日下午两点开始。");
  const excerpt = label("2 pm", "下午两点");
  const correction = label("Move Sunday to 4 pm and keep Saturday as planned.", "周日改到下午四点，周六不变。");
  const revised = label("📚 Book club starts at 2 pm on Saturday and at 4 pm on Sunday.", "📚 读书会周六下午两点开始，周日下午四点开始。");
  const draft = label("Where do we meet?\nDo I need to sign up?", "在哪里集合？\n要提前报名吗？");

  const created = await request.post(api + "/threads", { headers, data: { agent_id: "agt_operations", title } });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  const threadUrl = api + "/threads/" + id;
  const runsUrl = threadUrl + "/runs";
  async function messages(): Promise<ThreadMessage[]> {
    const response = await request.get(threadUrl, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json()).messages;
  }
  const seed = await request.post(runsUrl, { headers, data: { input: question } });
  expect(seed.status()).toBe(202);
  const source: Run = await seed.json();
  await expect.poll(async () => (await (await request.get(api + "/runs/" + source.id, { headers })).json()).status,
    { timeout: 25_000 }).toBe("completed");
  const before = await messages();
  const saved = before.find(m => m.run_id === source.id && m.role === "assistant")!;
  const start = [...original.slice(0, original.lastIndexOf(excerpt))].length;
  const target = { thread_id: id, run_id: source.id, role: "assistant", start, end: start + [...excerpt].length, excerpt };

  const posts: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(req.url())) posts.push(req.url());
  });
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  await page.goto("/studio?thread=" + id);
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  const turn = (run: Run) => page.locator(`.conversation-turn[data-run-id="${run.id}"]`);
  const answer = turn(source).locator(".agent-turn .markdown-answer");
  await expect(answer).toHaveText(original);
  await editor.fill(draft);
  const name = label("Correct passage", "更正这段");
  const shortcut = page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog", { name, exact: true });
  const input = dialog.getByRole("textbox");
  const submit = dialog.getByRole("button", { name: label("Correct and reply", "更正并重新回答"), exact: true });

  async function openCorrection() {
    await answer.scrollIntoViewIfNeeded();
    // The DOM uses UTF-16 offsets. Select the second time after the emoji.
    await answer.evaluate((el, phrase) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let occurrence = 0;
      while (walker.nextNode()) {
        const text = walker.currentNode as Text;
        for (let i = text.data.indexOf(phrase); i !== -1; i = text.data.indexOf(phrase, i + phrase.length)) {
          if (++occurrence !== 2) continue;
          window.getSelection()!.setBaseAndExtent(text, i, text, i + phrase.length);
          return;
        }
      }
      throw new Error("Missing second start time");
    }, excerpt);
    await expect(shortcut).toBeInViewport();
    await activate(shortcut);
    await expect(dialog.locator("[data-correction-excerpt]")).toHaveText(excerpt);
    await expect(input).toHaveValue("");
    await input.fill(correction);
  }

  await openCorrection();
  if (mobile) await activate(dialog.getByRole("button", { name: "取消", exact: true }));
  else await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(editor).toHaveValue(draft);
  expect(posts).toEqual([]);

  // The keyboard route uses the same range and returns to a persistent control.
  const more = turn(source).getByRole("button", { name: label("More", "更多"), exact: true });
  await activate(more);
  await activate(turn(source).getByRole("button", { name: label("Quote reply", "引用回复"), exact: true }));
  const picker = page.getByRole("dialog", { name: label("Quote a reply", "引用回复片段") });
  await picker.getByRole("textbox", { name: label("Reply source", "回复原文") }).evaluate((el: HTMLTextAreaElement, text) => {
    el.focus();
    const offset = el.value.lastIndexOf(text);
    el.setSelectionRange(offset, offset + text.length);
  }, excerpt);
  await activate(picker.getByRole("button", { name, exact: true }));
  await expect(dialog.locator("[data-correction-excerpt]")).toHaveText(excerpt);
  await expect(submit).toBeDisabled();
  await input.fill("📚".repeat(2000));
  await expect(submit).toBeEnabled();
  await input.fill("📚".repeat(2001));
  await expect(submit).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await expect(editor).toHaveValue(draft);
  expect(posts).toEqual([]);

  await openCorrection();
  await page.screenshot({ path: info.outputPath("reply-correction.png"), animations: "disabled", scale: "css" });
  await page.route(runsUrl, route => route.fulfill({
    status: 422, json: { detail: { code: "reply_correction_unavailable" } },
  }), { times: 1 });
  await activate(submit);
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(input).toHaveValue(correction);
  await expect(dialog.locator("[data-correction-excerpt]")).toHaveText(excerpt);
  expect(await messages()).toEqual(before);

  const receipt = page.waitForResponse(r => r.url() === runsUrl && r.request().method() === "POST");
  await activate(submit);
  const accepted = await receipt;
  expect(accepted.status()).toBe(202);
  expect(posts).toEqual([runsUrl, runsUrl]);
  const body = accepted.request().postDataJSON();
  expect(body.input).toBe(correction);
  expect(body.corrects_reply).toEqual(target);
  expect(body.message_references ?? []).toEqual([]);
  expect(body.revises_run_id).toBeUndefined();
  const followup: Run = await accepted.json();
  expect(followup.id).not.toBe(source.id);
  await expect(dialog).toBeHidden();

  const compareName = label("Compare replies", "对比回答");
  const compare = turn(followup).getByRole("button", { name: compareName, exact: true });
  async function checkTurn() {
    await expect(compare).toBeEnabled();
    await expect(turn(source).getByRole("button", { name: label("View 1 correction", "查看 1 次更正") })).toBeEnabled();
    await expect(answer).toHaveText(original);
    const summary = turn(followup).locator("[data-reply-correction] summary");
    await expect(summary.locator("mark")).toHaveText(excerpt);
    await expect(summary).toContainText(label("2 pm on Sunday", "周日下午两点"));
    await expect(turn(followup)).toContainText(correction);
    await expect(turn(followup).locator(".agent-turn .markdown-answer")).toHaveText(revised);
    await expect(editor).toHaveValue(draft);
  }
  await checkTurn();
  const after = await messages();
  expect(after.filter(m => m.run_id !== followup.id)).toEqual(before);
  const sent = after.find(m => m.run_id === followup.id && m.role === "user")!;
  expect(sent.parts).toHaveLength(3);
  expect(sent.parts).toContainEqual({ type: "text", text: correction });
  expect(sent.parts).toContainEqual({ type: "reply_correction", run_id: source.id });
  expect(sent.parts).toContainEqual({
    type: "message_reference", ...target, thread_title: title, created_at: saved.created_at,
  });

  await page.reload();
  await checkTurn();
  const savedCorrection = turn(followup).locator("[data-reply-correction]");
  await activate(savedCorrection.locator("summary"));
  await activate(savedCorrection.getByRole("link", { name: label("Open original message", "查看原消息") }));
  await expect(page).toHaveURL(url => url.searchParams.get("run") === source.id &&
    url.searchParams.get("start") === String(target.start) && url.searchParams.get("end") === String(target.end));
  await expect(turn(source).locator(".agent-turn")).toBeFocused();
  await activate(page.getByRole("link", { name: label("Back to question", "返回提问") }));
  await expect(turn(followup).locator(".user-turn")).toBeFocused();
  await expect(editor).toHaveValue(draft);
  await activate(compare);
  const comparison = page.getByRole("dialog", { name: compareName, exact: true });
  const oldName = label("Original reply", "原回答");
  await expect(comparison.getByText(label("Your correction", "你的更正"), { exact: true })).toBeVisible();
  await expect(comparison.getByRole("region", { name: label("New reply", "新回答") })).toContainText(revised);
  if (mobile) await activate(comparison.getByRole("tab", { name: oldName }));
  await expect(comparison.getByText(label("Your question", "你的提问"), { exact: true })).toBeVisible();
  await expect(comparison.getByRole("region", { name: oldName })).toContainText(original);
  await page.keyboard.press("Escape");
  await expect(comparison).toBeHidden();
  await expect(editor).toHaveValue(draft);
});
