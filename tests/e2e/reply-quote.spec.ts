import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import type { Run, Thread, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function messages(request: APIRequestContext, threadId: string): Promise<ThreadMessage[]> {
  const response = await request.get(api + "/threads/" + threadId, { headers });
  expect(response.ok()).toBe(true);
  return (await response.json()).messages;
}

async function waitForRun(request: APIRequestContext, id: string) {
  await expect.poll(async () => {
    const response = await request.get(api + "/runs/" + id, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json() as Run).status;
  }, { timeout: 30_000 }).toBe("completed");
}

test("quotes a verified section of a prior reply in the same conversation", async ({ page, request }, info) => {
  test.setTimeout(120_000);
  const mobile = info.project.name === "mobile";
  const label = (en: string, zh: string) => mobile ? zh : en;
  const activate = (control: Locator) => mobile ? control.tap() : control.click();
  const title = label("Checkout incident review", "结账故障复盘");
  const question = label("What supports this conclusion?", "这项结论有哪些依据？");
  const created = await request.post(api + "/threads", { headers, data: { agent_id: "agt_operations", title } });
  expect(created.ok()).toBe(true);
  const thread: Thread = await created.json();
  const runsUrl = api + "/threads/" + thread.id + "/runs";
  const seeded = await request.post(runsUrl, { headers, data: { input: "Summarize the current incident." } });
  expect(seeded.status()).toBe(202);
  const sourceRun: Run = await seeded.json();
  await waitForRun(request, sourceRun.id);
  const source = (await messages(request, thread.id)).find(m => m.run_id === sourceRun.id && m.role === "assistant")!;
  expect(source).toBeDefined();
  const original = source.parts.flatMap(part => part.type === "text" ? [part.text] : []).join("");
  const excerpt = "the mitigation is active";
  const offset = original.indexOf(excerpt);
  expect(offset).toBeGreaterThan(0);
  const start = Array.from(original.slice(0, offset)).length;
  const pointer = { thread_id: thread.id, run_id: sourceRun.id, role: "assistant", start, end: start + [...excerpt].length };

  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  const submitted: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(req.url())) submitted.push(req.url());
  });
  await page.goto("/studio?thread=" + thread.id);
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  await editor.fill(question);
  const sourceTurn = page.locator(`.conversation-turn[data-run-id="${sourceRun.id}"] .agent-turn`);
  const quoteButton = sourceTurn.getByRole("button", { name: label("Quote reply", "引用回复"), exact: true });
  const more = sourceTurn.getByRole("button", { name: label("More", "更多"), exact: true });
  await expect(quoteButton).toBeHidden();
  await sourceTurn.locator(".markdown-answer").evaluate((answer, phrase) => {
    const walker = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode as Text;
      const from = text.data.indexOf(phrase);
      if (from === -1) continue;
      const range = new Range();
      range.setStart(text, from);
      range.setEnd(text, from + phrase.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    throw new Error("Missing visible source phrase");
  }, excerpt);
  await activate(more);
  await activate(quoteButton);
  const picker = page.getByRole("dialog", { name: label("Quote a reply", "引用回复片段") });
  const raw = picker.getByRole("textbox", { name: label("Reply source", "回复原文") });
  const add = picker.getByRole("button", { name: label("Add quote", "添加引用") });
  await expect(raw).toHaveValue(original);
  await expect.poll(() => raw.evaluate((el: HTMLTextAreaElement) =>
    [el.selectionStart, el.selectionEnd])).toEqual([offset, offset + excerpt.length]);

  // A cancelled verification may still finish at the server. It must not touch the draft.
  let release!: () => void;
  let received!: () => void;
  let finished!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const captured = new Promise<void>(resolve => { received = resolve; });
  const settled = new Promise<void>(resolve => { finished = resolve; });
  await page.route("**/v1/search/messages/preview", async route => {
    const response = await route.fetch();
    received();
    await pending;
    try { await route.fulfill({ response }); } finally { finished(); }
  }, { times: 1 });
  await activate(add);
  await captured;
  await expect(raw).toBeDisabled();
  await activate(picker.getByRole("button", { name: label("Cancel", "取消"), exact: true }));
  release();
  await settled;
  await expect(more).toBeFocused();
  await expect(page.locator("section[data-draft-key]")).toHaveCount(0);
  await expect(editor).toHaveValue(question);
  await activate(more);
  await activate(quoteButton);
  await raw.evaluate((el: HTMLTextAreaElement, pos) => el.setSelectionRange(pos, pos), offset);
  for (const _ of excerpt) await raw.press("Shift+ArrowRight");
  await expect(picker.getByRole("status")).toContainText(String([...excerpt].length));
  // Simulate a stale preview with valid offsets but incorrect saved text.
  await page.route("**/v1/search/messages/preview", async route => {
    const response = await route.fetch();
    const valid = await response.json();
    await route.fulfill({ response, json: { ...valid, excerpt: "An unrelated passage" } });
  }, { times: 1 });
  await activate(add);
  await expect(picker.getByRole("alert")).toBeVisible();
  const remove = page.getByRole("button", { name: label("Remove excerpt", "移除片段") });
  const tray = page.locator("section[data-draft-key]");
  await expect(tray.locator("button")).toHaveCount(0);
  expect(submitted).toEqual([]);
  await activate(add);
  await expect(picker).toBeHidden();
  await expect(remove).toHaveCount(1);
  await page.reload();
  await expect(editor).toHaveValue(question);
  const draft = tray.locator("details").filter({ has: page.locator("summary strong", { hasText: title }) });
  await activate(draft.locator("summary"));
  await expect(draft.locator("summary")).toContainText(label("Assistant", "助手"));
  await expect(draft.locator("blockquote")).toHaveText(excerpt);
  await expect(draft.locator("time")).toHaveAttribute("datetime", source.created_at);
  expect(submitted).toEqual([]);

  const receipt = page.waitForResponse(r => r.url() === runsUrl && r.request().method() === "POST");
  await activate(page.getByRole("button", { name: label("Send message", "发送消息"), exact: true }));
  const accepted = await receipt;
  expect(accepted.status()).toBe(202);
  expect(accepted.request().postDataJSON()).toMatchObject({ input: question, message_references: [pointer] });
  const followup: Run = await accepted.json();
  expect(followup.thread_id).toBe(thread.id);
  await waitForRun(request, followup.id);
  expect(submitted).toEqual([runsUrl]);
  const sent = (await messages(request, thread.id)).find(m => m.run_id === followup.id && m.role === "user");
  expect(sent?.parts.filter(part => part.type === "message_reference")).toEqual([{
    type: "message_reference", ...pointer, excerpt, thread_title: title, created_at: source.created_at,
  }]);

  const marker = page.locator(`.conversation-turn[data-run-id="${followup.id}"] .agent-turn .citation-inline`);
  await activate(marker);
  const citation = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
  await expect(citation.locator("blockquote")).toHaveText(excerpt);
  await activate(citation.getByRole("link", { name: label("Open original message", "查看原消息") }));
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === thread.id &&
    url.searchParams.get("run") === sourceRun.id && url.searchParams.get("speaker") === "assistant" &&
    url.searchParams.get("start") === String(pointer.start) && url.searchParams.get("end") === String(pointer.end));
  await expect(sourceTurn).toBeFocused();
  await expect(sourceTurn).toBeInViewport();
  await activate(page.getByRole("link", { name: label("Back to citation", "返回引用处") }));
  await expect(marker).toBeFocused();
});

test("adds a native reply selection directly to an existing draft", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const mobile = info.project.name === "mobile";
  const label = (en: string, zh: string) => mobile ? zh : en;
  const title = label("Recovery handover", "恢复情况交接");
  const question = label("When was this last verified?", "上次核实是什么时候？");
  const excerpt = "the mitigation is active";
  const created = await request.post(api + "/threads", { headers, data: { agent_id: "agt_operations", title } });
  expect(created.ok()).toBe(true);
  const thread: Thread = await created.json();
  const seeded = await request.post(api + "/threads/" + thread.id + "/runs", {
    headers, data: { input: "Summarize the current incident." },
  });
  expect(seeded.status()).toBe(202);
  const run: Run = await seeded.json();
  await waitForRun(request, run.id);
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  const submitted: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(req.url())) submitted.push(req.url());
  });
  await page.goto("/studio?thread=" + thread.id);
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  await editor.fill(question);
  const answer = page.locator(`.conversation-turn[data-run-id="${run.id}"] .agent-turn .markdown-answer`);
  const shortcut = page.getByRole("button", { name: label("Quote selection", "引用选段"), exact: true });
  const tray = page.locator("section[data-draft-key]");
  async function selectPassage() {
    await answer.scrollIntoViewIfNeeded();
    const selected = await answer.evaluate((el, phrase) => {
      const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (nodes.nextNode()) {
        const node = nodes.currentNode as Text;
        const start = node.data.indexOf(phrase);
        if (start < 0) continue;
        const range = new Range();
        range.setStart(node, start);
        range.setEnd(node, start + phrase.length);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        const rect = range.getBoundingClientRect();
        return { text: selection.toString(), visible: rect.width > 0 && rect.height > 0 &&
          rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth };
      }
      throw new Error("The saved reply does not contain the expected passage");
    }, excerpt);
    expect(selected).toEqual({ text: excerpt, visible: true });
    await expect(shortcut).toBeInViewport();
  }

  await selectPassage();
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await expect(shortcut).toBeHidden();
  await expect(tray).toHaveCount(0);
  await selectPassage();
  if (mobile) await shortcut.tap(); else await shortcut.click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(question);
  await expect(shortcut).toBeHidden();
  await expect(tray.locator("summary")).toContainText(title);
  await expect(tray.locator("summary")).toContainText(label("Assistant", "助手"));
  await tray.locator("summary").click();
  await expect(tray.locator("blockquote")).toHaveText(excerpt);
  expect(submitted).toEqual([]);
  expect(new Set((await messages(request, thread.id)).map(message => message.run_id))).toEqual(new Set([run.id]));
});
