import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import type { MessageSearchHit, Run, Thread, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function conversation(request: APIRequestContext, title: string, input: string, webQuery?: string) {
  const agentId = webQuery ? (await (await request.post(api + "/studio/chat-agent", { headers })).json()).id : "agt_operations";
  const created = await request.post(api + "/threads", { headers, data: { agent_id: agentId, title } });
  expect(created.ok()).toBe(true);
  const thread: Thread = await created.json();
  const accepted = await request.post(api + "/threads/" + thread.id + "/runs", { headers, data: { input, web_query: webQuery } });
  expect(accepted.status()).toBe(202);
  const run: Run = await accepted.json();
  await expect.poll(async () => {
    const response = await request.get(api + "/runs/" + run.id, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json() as Run).status;
  }, { timeout: 30_000 }).toBe("completed");
  async function messages(): Promise<ThreadMessage[]> {
    const response = await request.get(api + "/threads/" + thread.id, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json()).messages;
  }
  return { thread, run, messages };
}

test("save two passages from a reply, revisit the exact selection and reuse it in another draft", async ({ page, request, isMobile }, info) => {
  test.setTimeout(120_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const activate = (item: Locator) => isMobile ? item.tap() : item.click();
  const token = randomUUID().slice(0, 8);
  const source = await conversation(request, label("Recovery report", "恢复情况") + " · " + token,
    label("Summarize the current incident.", "请总结当前故障情况。"));
  const destination = await conversation(request, label("Morning handover", "早班交接") + " · " + token,
    label("Review the incident for the next shift.", "请为早班同事梳理故障进展。"));
  const reply = (await source.messages()).find(m => m.run_id === source.run.id && m.role === "assistant")!;
  const original = reply.parts.flatMap(part => part.type === "text" ? [part.text] : []).join("");
  const excerpt = "the mitigation is active";
  const other = "Checkout latency is recovering";
  const query = "mitigation";
  const draft = label("When was this last verified?", "上次核实是什么时候？");
  const submitted: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(req.url())) submitted.push(req.url());
  });
  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "dark" : "light");
  }, isMobile);
  await page.goto("/studio?thread=" + source.thread.id);
  const turn = page.locator(`.conversation-turn[data-run-id="${source.run.id}"] .agent-turn`);
  const save = { name: label("Save passage", "收藏片段"), exact: true };
  async function savePassage(button: Locator, text: string) {
    const offset = original.indexOf(text);
    expect(offset).toBeGreaterThanOrEqual(0);
    const start = [...original.slice(0, offset)].length;
    const pointer = { thread_id: source.thread.id, run_id: source.run.id, role: "assistant", start, end: start + [...text].length };
    const pending = page.waitForResponse(res => res.url() === api + "/saved-passages" && res.request().method() === "POST");
    await activate(button);
    const response = await pending;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toEqual(pointer);
    const saved: MessageSearchHit & { id: string } = await response.json();
    expect(saved).toMatchObject({ ...pointer, excerpt: text, id: expect.any(String), saved_at: expect.any(String) });
    return saved;
  }

  const answer = turn.locator(".markdown-answer");
  await answer.scrollIntoViewIfNeeded();
  await answer.evaluate((el, phrase) => {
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
      return;
    }
    throw new Error("Expected a selectable passage in the reply");
  }, excerpt);
  const shortcut = page.getByRole("button", save);
  await expect(shortcut).toBeInViewport();
  const selected = await savePassage(shortcut, excerpt);
  await expect(page.getByRole("status").filter({ hasText: label("Passage saved", "片段已收藏") })).toBeVisible();

  await activate(turn.getByRole("button", { name: label("More", "更多"), exact: true }));
  await activate(turn.getByRole("button", save));
  const picker = page.getByRole("dialog", save);
  const raw = picker.getByRole("textbox", { name: label("Reply source", "回复原文") });
  await expect(raw).toHaveValue(original);
  await raw.evaluate((el: HTMLTextAreaElement, phrase) => {
    const start = el.value.indexOf(phrase);
    el.focus();
    el.setSelectionRange(start, start + phrase.length);
  }, other);
  await expect(picker.getByRole("status")).toContainText(String(other.length));
  const second = await savePassage(picker.getByRole("button", save), other);
  expect(second.id).not.toBe(selected.id);
  await expect(picker).toBeHidden();
  await expect(page.locator("section[data-draft-key]")).toHaveCount(0);

  await page.goto("/studio?thread=" + destination.thread.id);
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入"), exact: true });
  await editor.fill(draft);
  const dialog = page.getByRole("dialog");
  const scope = dialog.getByRole("button", { name: label("Saved", "收藏"), exact: true });
  const box = dialog.getByRole("combobox");
  const options = dialog.getByRole("option").filter({ hasText: source.thread.title });
  const hit = options.filter({ hasText: excerpt });
  const sibling = options.filter({ hasText: other });
  async function openSaved() {
    if (isMobile) await page.getByRole("button", { name: "搜索或跳转" }).tap();
    else await page.keyboard.press("Control+k");
    await activate(scope);
    await expect(scope).toHaveAttribute("aria-pressed", "true");
    await box.fill(source.thread.title);
    await expect(hit).toBeVisible();
    await expect(sibling).toBeVisible();
  }
  await openSaved();
  const path = info.outputPath("saved-passages.png");
  await page.screenshot({ path, scale: "css", animations: "disabled" });
  await info.attach(info.project.name + "-saved-passages", { path, contentType: "image/png" });
  await box.fill(query);
  await expect(sibling).toHaveCount(0);
  await activate(hit);
  await expect(page).toHaveURL(url => url.pathname === "/studio" && url.searchParams.get("thread") === source.thread.id &&
    url.searchParams.get("run") === source.run.id && url.searchParams.get("speaker") === "assistant" &&
    url.searchParams.get("start") === String(selected.start) && url.searchParams.get("end") === String(selected.end) &&
    !url.href.includes(query));
  await expect(turn).toBeFocused();
  await expect(turn).toBeInViewport();
  await expect.poll(() => turn.evaluate(el => {
    const ranges: string[] = [];
    CSS.highlights.get("alcuin-message-match")?.forEach(range => {
      if (range instanceof Range && el.contains(range.commonAncestorContainer)) ranges.push(range.toString());
    });
    return ranges.join("");
  })).toBe(excerpt);

  await activate(page.getByRole("button", { name: label("Back to search results", "返回搜索结果"), exact: true }));
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === destination.thread.id);
  await expect(scope).toHaveAttribute("aria-pressed", "true");
  await expect(box).toHaveValue(query);
  await expect(hit).toHaveAttribute("aria-selected", "true");
  await activate(dialog.getByRole("button", { name: label("Select excerpts", "选择消息片段") }));
  await activate(hit);
  await expect(hit).toHaveAttribute("aria-selected", "true");
  await activate(dialog.getByRole("button", { name: label("Add to draft", "加入草稿") }));
  await expect(dialog).toBeHidden();
  await expect(editor).toHaveValue(draft);
  const tray = page.locator("section[data-draft-key]");
  await expect(tray.locator("summary")).toContainText(source.thread.title);
  await activate(tray.locator("summary"));
  await expect(tray.locator("blockquote")).toHaveText(excerpt);

  await openSaved();
  const remove = hit.locator("..").getByRole("button", { name: label("Remove from saved", "取消收藏"), exact: true });
  const deleted = page.waitForResponse(res => res.url() === api + "/saved-passages/" + selected.id && res.request().method() === "DELETE");
  await activate(remove);
  expect((await deleted).status()).toBe(204);
  await expect(hit).toHaveCount(0);
  await expect(sibling).toBeVisible();
  await activate(dialog.getByRole("button", { name: label("Undo", "撤销"), exact: true }));
  await expect(hit).toBeVisible();
  const removedAgain = page.waitForResponse(res => res.url().startsWith(api + "/saved-passages/") && res.request().method() === "DELETE");
  await activate(remove);
  expect((await removedAgain).status()).toBe(204);
  await expect(hit).toHaveCount(0);
  await page.reload();
  await expect(editor).toHaveValue(draft);
  await expect(tray.locator("summary")).toContainText(source.thread.title);
  expect(submitted).toEqual([]);
  expect((await source.messages()).find(m => m.id === reply.id)).toEqual(reply);
  expect(new Set((await destination.messages()).map(m => m.run_id))).toEqual(new Set([destination.run.id]));
});

test("open saved passages from the success notice and quote a cited passage from + in a new chat", async ({ page, request, isMobile }, info) => {
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const activate = (item: Locator) => isMobile ? item.tap() : item.click();
  const button = (en: string, zh: string) => page.getByRole("button", { name: label(en, zh), exact: true });
  const title = label("Saturday at the archive", "周六查阅安排") + " · " + randomUUID().slice(0, 6);
  const source = await conversation(request, title, label("When does the archive open on Saturday?", "档案馆周六几点开放？"),
    "City Archives Saturday CA-" + randomUUID().slice(0, 8).toUpperCase());
  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "dark" : "light");
  }, isMobile);
  const posts: string[] = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (req.method() === "POST" && (path === "/v1/threads" || path.endsWith("/runs"))) posts.push(path);
  });
  await page.goto("/studio?thread=" + source.thread.id);
  const turn = page.locator(`.conversation-turn[data-run-id="${source.run.id}"] .agent-turn`);
  await expect(turn.locator(".citation-inline")).toBeVisible();
  if (isMobile) {
    // Selecting the entire paragraph crosses a rendered source button. The
    // saved text must retain its original citation instead of the visual '1'.
    await turn.locator(".markdown-answer p").filter({ has: page.locator(".citation-inline") }).evaluate(el => {
      const range = new Range();
      range.selectNodeContents(el);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
    });
    await activate(button("Save passage", "收藏片段"));
  } else {
    await activate(button("More", "更多"));
    await activate(button("Save passage", "收藏片段"));
    const picker = page.getByRole("dialog", { name: label("Save passage", "收藏片段") });
    await activate(picker.getByRole("button", { name: label("Save passage", "收藏片段"), exact: true }));
  }
  await activate(button("View saved passages", "查看收藏"));
  const dialog = page.getByRole("dialog", { name: label("Search workspace", "搜索工作区") });
  const option = dialog.getByRole("option").filter({ hasText: title });
  await expect(option).toContainText("10 am");
  await expect(option).not.toContainText("[[cite:");
  await expect(option).toContainText(label("1 citation", "1 处引用"));
  await activate(button("Close", "关闭"));
  await page.goto("/studio?thread=new");
  const draft = page.getByRole("textbox", { name: label("Message input", "消息输入"), exact: true });
  const prompt = label("How early should I arrive?", "应该提前多久到？");
  await draft.fill(prompt);
  await activate(button("Add content and tools", "添加内容与工具"));
  await activate(button("Quote saved passages", "引用收藏"));
  await expect(button("Saved", "收藏")).toHaveAttribute("aria-pressed", "true");
  await activate(option);
  await expect(option).toHaveAttribute("aria-selected", "true");
  await page.screenshot({ path: info.outputPath("quote-from-saved.png"), scale: "css", animations: "disabled" });
  await activate(button("Add to draft", "加入草稿"));
  await expect(draft).toHaveValue(prompt);
  const tray = page.locator("section[data-draft-key]");
  await expect(tray.locator("summary")).toContainText(title);
  await activate(tray.locator("summary"));
  await activate(tray.getByRole("button", { name: label("Review original", "核对原文") }));
  const reader = page.getByRole("dialog", { name: label("Review original", "核对原文") });
  const sourceLink = reader.getByRole("group", { name: label("Cited in this passage", "这段话的来源") })
    .getByRole("button", { name: /City Archives visiting hours/ });
  await expect(sourceLink).toBeVisible();
  await activate(sourceLink);
  const record = page.locator("dialog.citation-origin-dialog");
  await expect(record.locator(".citation-origin-question dd")).toHaveText(label("When does the archive open on Saturday?", "档案馆周六几点开放？"));
  await expect(record.getByRole("link", { name: label("Open original", "打开原文") }))
    .toHaveAttribute("href", "https://archive.example.org/visiting-hours");
  expect(posts).toEqual([]);
});

test("return to a later page after retrying its load without losing the first page", async ({ page, request, isMobile }) => {
  test.setTimeout(90_000);
  const title = "Evening handover " + randomUUID().slice(0, 8);
  const source = await conversation(request, title, "Summarize the current incident.");
  for (let end = 14; end <= 44; end++) {
    const response = await request.post(api + "/saved-passages", { headers, data: {
      thread_id: source.thread.id, run_id: source.run.id, role: "assistant", start: 0, end,
    } });
    expect(response.ok()).toBe(true);
  }
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=new");
  const activate = (item: Locator) => isMobile ? item.tap() : item.click();
  let failNext = true;
  await page.route("**/v1/saved-passages/search", route => {
    if (failNext && route.request().method() === "POST" && route.request().postDataJSON()?.before) {
      failNext = false;
      return route.fulfill({ status: 503, json: {} });
    }
    return route.continue();
  });
  await activate(page.getByRole("button", { name: "Search or jump to", exact: true }));
  const panel = page.getByRole("dialog", { name: "Search workspace" });
  await activate(panel.getByRole("button", { name: "Saved", exact: true }));
  const search = panel.getByRole("combobox");
  await search.fill(title);
  const results = panel.getByRole("option").filter({ hasText: title });
  await expect(results).toHaveCount(30);
  await activate(panel.getByRole("button", { name: "Show more saved passages" }));
  await expect(panel.getByRole("status")).toContainText("Couldn’t load saved passages");
  await expect(results).toHaveCount(30);
  await activate(panel.getByRole("button", { name: "Retry", exact: true }));
  await expect(results).toHaveCount(31);
  if (!isMobile) {
    await search.press("ArrowUp");
    await expect(results.last()).toHaveAttribute("aria-selected", "true");
    await search.press("Enter");
  } else await activate(results.last());
  await expect(page).toHaveURL(url => url.searchParams.get("end") === "14");
  await activate(page.getByRole("button", { name: "Back to search results" }));
  await expect(results).toHaveCount(31);
  await expect(results.last()).toBeInViewport();
  await expect(results.last()).toHaveAttribute("aria-selected", "true");
  await expect(search).toHaveValue(title);
  await expect.poll(() => panel.evaluate(el => el.scrollTop)).toBe(0);
});
