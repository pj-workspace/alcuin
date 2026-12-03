import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import type { ExecutionEvent, MessageReferencePart, MessageSearchHit, Run, Thread, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function completed(request: APIRequestContext, id: string) {
  async function get() {
    const res = await request.get(api + "/runs/" + id, { headers });
    expect(res.ok()).toBe(true);
    return await res.json() as Run & { events: ExecutionEvent[] };
  }
  await expect.poll(async () => (await get()).status, { timeout: 30_000 }).toBe("completed");
  return get();
}

async function seed(request: APIRequestContext, title: string, input: string) {
  const created = await request.post(api + "/threads", { headers, data: { agent_id: "agt_operations", title } });
  expect(created.ok()).toBe(true);
  const thread: Thread = await created.json();
  const accepted = await request.post(api + "/threads/" + thread.id + "/runs", { headers, data: { input } });
  expect(accepted.status()).toBe(202);
  const run = await completed(request, (await accepted.json()).id);
  return { thread, run };
}

function pointer({ thread_id, run_id, role, start, end }: MessageSearchHit) {
  return { thread_id, run_id, role, start, end };
}

test("uses two conversation excerpts in a new chat and revisits each original message", async ({ page, request }, info) => {
  test.setTimeout(120_000);
  const zh = info.project.name === "mobile";
  const handover = zh ? "早班交接 · 结账故障" : "Morning shift · Checkout incident";
  const recovery = zh ? "晚班交接 · 恢复情况" : "Evening shift · Recovery report";
  const firstQuery = zh ? "保留晚班值守" : "keep the evening shift on call";
  const firstText = zh ? "结账恢复前先保留晚班值守。九点前核对失败的支付记录。"
    : "Until checkout recovers, keep the evening shift on call. Check failed payments before 9 AM.";
  const first = await seed(request, handover, firstText);
  const second = await seed(request, recovery, zh ? "请总结当前进展。" : "Summarize the current incident.");
  const secondQuery = "Checkout latency is recovering";
  const question = zh ? "比较这两段交班资料，说明还有哪些事项需要跟进。" : "Compare the two records and explain what still needs attention.";

  await page.addInitScript(zh => {
    localStorage.setItem("alcuin-locale", zh ? "zh" : "en");
    localStorage.setItem("alcuin-theme", zh ? "dark" : "light");
  }, zh);
  if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  const submitted: Record<string, unknown>[] = [];
  const runs = /\/v1\/threads\/[^/]+\/runs$/;
  page.on("request", req => {
    if (runs.test(req.url()) && req.method() === "POST") submitted.push(req.postDataJSON());
  });
  await page.goto("/studio?thread=new");
  if (zh) await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const editor = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  const launcher = page.getByRole("button", { name: zh ? "搜索或跳转" : /Search or jump to/i });
  const dialog = page.getByRole("dialog", { name: zh ? "搜索工作区" : "Search workspace" });
  const box = dialog.getByRole("combobox");
  const click = (item: Locator) => zh ? item.tap() : item.click();
  const add = dialog.getByRole("button", { name: zh ? "加入草稿" : "Add to draft" });
  const remove = page.getByRole("button", { name: zh ? "移除片段" : "Remove excerpt" });
  async function open() {
    if (zh) await launcher.tap(); else await page.keyboard.press("Control+k");
    await click(dialog.getByRole("button", { name: zh ? "选择消息片段" : "Select excerpts" }));
    await expect(box).toBeFocused();
  }
  async function pick(query: string, thread: Thread, role: "user" | "assistant") {
    const response = page.waitForResponse(res => res.url().endsWith("/v1/search/messages") &&
      res.request().postDataJSON()?.query === query);
    await box.fill(query);
    const hit = ((await (await response).json()) as MessageSearchHit[]).find(item => item.thread_id === thread.id && item.role === role);
    expect(hit).toBeDefined();
    // These tests may share the seeded workspace. The new handover is the most recent matching message.
    const result = dialog.getByRole("option").filter({ hasText: thread.title }).filter({ hasText: query }).first();
    if (!zh && await result.getAttribute("id") === await box.getAttribute("aria-activedescendant")) await box.press("Enter");
    else await click(result);
    await expect(result).toHaveAttribute("aria-selected", "true");
    return hit!;
  }

  await editor.fill(question);
  await open();
  await pick(firstQuery, first.thread, "user");
  if (zh) await click(dialog.getByRole("button", { name: "关闭", exact: true })); else await box.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(remove).toHaveCount(0);
  await open();
  const hit1 = await pick(firstQuery, first.thread, "user");
  const hit2 = await pick(secondQuery, second.thread, "assistant");
  await page.screenshot({ path: info.outputPath("search-selection.png"), scale: "css", animations: "disabled" });
  await click(add);
  await expect(remove).toHaveCount(2);
  await click(remove.nth(1));
  await expect(remove).toHaveCount(1);
  await open();
  await pick(secondQuery, second.thread, "assistant");
  await click(add);
  await expect(remove).toHaveCount(2);
  await page.reload();
  await expect(editor).toHaveValue(question);
  await expect(page.getByRole("group", { name: /Conversation starters|从这里开始/ })).toHaveCount(0);
  const refs = [hit1, hit2];
  const snapshots: MessageReferencePart[] = [];
  for (const hit of refs) {
    const detail = await request.get(api + "/threads/" + hit.thread_id, { headers });
    const messages = (await detail.json() as { messages: ThreadMessage[] }).messages;
    const source = messages.find(item => item.run_id === hit.run_id && item.role === hit.role)!;
    const text = source.parts.filter(part => part.type === "text").map(part => part.text).join("");
    const excerpt = [...text].slice(hit.start, hit.end).join("");
    snapshots.push({ ...pointer(hit), type: "message_reference", thread_title: hit.thread_title, created_at: hit.created_at, excerpt });
    const entry = page.locator("details").filter({ has: page.locator("summary strong", { hasText: hit.thread_title }) });
    await click(entry.locator("summary"));
    await expect(entry.locator("blockquote")).toHaveText(excerpt, { useInnerText: true });
    await expect(entry.locator("time")).toHaveAttribute("datetime", hit.created_at);
    await expect(entry.locator("summary")).toContainText(hit.role === "assistant" ? (zh ? "助手" : "Assistant") : (zh ? "用户" : "User"));
    await click(entry.locator("summary"));
  }
  expect(submitted).toHaveLength(0);
  await page.screenshot({ path: info.outputPath("restored-draft.png"), scale: "css", animations: "disabled" });
  const receipt = page.waitForResponse(res => runs.test(res.url()) && res.request().method() === "POST");
  await click(page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true }));
  const response = await receipt;
  expect(response.status()).toBe(202);
  const run = await completed(request, (await response.json()).id);
  expect(submitted).toHaveLength(1);
  expect(submitted[0].input).toBe(question);
  expect(submitted[0].message_references).toEqual(refs.map(pointer));
  const citations = run.events.filter(e => e.type === "citation.created" && e.payload.source === "conversation");
  expect(citations).toHaveLength(2);
  expect(new Set(citations.map(item => item.payload.citation_id)).size).toBe(2);
  const detail = await request.get(api + "/threads/" + run.thread_id, { headers });
  const sent = (await detail.json() as { messages: ThreadMessage[] }).messages.find(item => item.run_id === run.id && item.role === "user");
  expect(sent?.parts.filter(part => part.type === "message_reference")).toEqual(snapshots);
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === run.thread_id);
  const turn = page.locator(`.conversation-turn[data-run-id="${run.id}"]`);
  const markers = turn.locator(".agent-turn .citation-inline");
  const original = zh ? "查看原消息" : "Open original message";
  for (const [i, part] of snapshots.entries()) {
    await expect(markers).toHaveCount(2);
    const stored = turn.locator(".user-message details").nth(i);
    await click(stored.locator("summary"));
    await expect(stored.locator("blockquote")).toHaveText(part.excerpt);
    await expect(stored.getByRole("link", { name: original })).toBeVisible();
    await click(stored.locator("summary"));
    await click(markers.nth(i));
    const preview = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
    await expect(preview.locator("blockquote")).toHaveText(part.excerpt);
    await page.screenshot({ path: info.outputPath(`answer-source-${part.role}.png`), scale: "css", animations: "disabled" });
    await click(preview.getByRole("link", { name: original }));
    async function verifyLanding() {
      await expect(page).toHaveURL(url => url.searchParams.get("thread") === part.thread_id &&
        url.searchParams.get("run") === part.run_id && url.searchParams.get("speaker") === part.role &&
        url.searchParams.get("start") === String(part.start) && url.searchParams.get("end") === String(part.end));
      const target = page.locator(`.conversation-turn[data-run-id="${part.run_id}"] .${part.role === "user" ? "user" : "agent"}-turn`);
      await expect(target).toBeFocused();
      await expect(target).toBeInViewport();
      await expect.poll(() => target.evaluate(el => {
        const matches: string[] = [];
        CSS.highlights.get("alcuin-message-match")?.forEach(range => {
          if (range instanceof Range && el.contains(range.commonAncestorContainer)) matches.push(range.toString());
        });
        return matches;
      })).toEqual([part.excerpt]);
    }
    await verifyLanding();
    await page.reload();
    await verifyLanding();
    await page.screenshot({ path: info.outputPath(`source-message-${part.role}.png`), scale: "css", animations: "disabled" });
    await click(page.getByRole("link", { name: zh ? "返回引用处" : "Back to citation" }));
    await expect(markers.nth(i)).toBeFocused();
    await expect(markers.nth(i)).toBeInViewport();
  }
});

test("reviews and adjusts a draft excerpt to the second occurrence in its original message", async ({ page, request }, info) => {
  test.setTimeout(120_000);
  const zh = info.project.name === "mobile";
  const label = (en: string, cn: string) => zh ? cn : en;
  const query = label("Evening shift decision", "晚班交接决定");
  const revised = label("Hold three crates for the morning delivery.", "为明早的配送预留三箱货。");
  const morning = label(
    "Morning handover · Receiving dock\nThe first truck arrived before opening. We counted the cartons against the packing slip and moved the chilled stock into the north bay. The dispatcher left a provisional instruction for the warehouse team.",
    "早班交接 · 收货月台\n第一辆货车在开门前抵达。我们对照装箱单清点了件数，将冷藏货物移入北侧库位。调度员在交接本上给仓库留了一条临时安排。");
  const midday = label(
    "🪷 Midday call\nThe driver called to move the collection forward. Two shops agreed to share the afternoon van. The next shift still needed to confirm whether the original allocation could stay in place.",
    "🪷 午间来电\n司机来电，想把提货时间提前。两家门店同意合用下午的配送车。原先留给早班的货能否保留，还要等下一班与门店确认。");
  const decision = label("Both shops confirmed their counts at closing.", "关店前，两家门店都确认了各自的收货数量。");
  const followup = label(
    "The keys are in the dispatch office. At opening, the duty lead will sign the loading sheet and check the seals with the driver before the crates leave the dock.",
    "钥匙已交到调度室。明早开门后，由值班负责人签署装车单，并在货物离开月台前和司机一起核对封签。");
  const original = [morning, revised, midday, query + "\n" + decision, revised, followup].join("\n\n");
  const offset = original.lastIndexOf(revised);
  const start = [...original.slice(0, offset)].length;
  const end = start + [...revised].length;
  const question = label("Which inventory should we reserve?", "应该预留哪部分库存？");
  const { thread } = await seed(request, label("Receiving dock · Shift handover", "收货月台 · 班次交接"), original);

  await page.addInitScript(({ locale, theme }) => {
    localStorage.setItem("alcuin-locale", locale);
    localStorage.setItem("alcuin-theme", theme);
  }, { locale: label("en", "zh"), theme: label("light", "dark") });
  if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/studio?thread=new");
  const draftUrl = page.url();
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  const activate = (el: Locator) => zh ? el.tap() : el.click();
  await editor.fill(question);
  const draftEditor = await editor.elementHandle();
  await activate(page.getByRole("button", { name: zh ? "搜索或跳转" : /Search or jump to/i }));
  const search = page.getByRole("dialog", { name: label("Search workspace", "搜索工作区") });
  await activate(search.getByRole("button", { name: label("Select excerpts", "选择消息片段") }));
  const result = page.waitForResponse(r => r.url().endsWith("/v1/search/messages") && r.request().postDataJSON()?.query === query);
  await search.getByRole("combobox").fill(query);
  const hits: MessageSearchHit[] = await (await result).json();
  const index = hits.findIndex(item => item.thread_id === thread.id && item.role === "user");
  expect(index).toBeGreaterThanOrEqual(0);
  const hit = hits[index];
  const matchingRow = search.getByRole("option").nth(index);
  await expect(matchingRow).toContainText(thread.title);
  await activate(matchingRow);
  await activate(search.getByRole("button", { name: label("Add to draft", "加入草稿") }));
  const entry = page.locator("details").filter({ hasText: thread.title });
  const initial = [...original].slice(hit.start, hit.end).join("");
  await activate(entry.locator("summary"));
  const reviewName = label("Review original", "核对原文");
  const trigger = entry.getByRole("button", { name: reviewName });
  const reader = page.getByRole("dialog", { name: reviewName });
  const adjust = reader.getByRole("button", { name: label("Adjust excerpt", "调整引文") });
  const raw = reader.getByRole("textbox", { name: label("Select source text", "选择原文") });
  async function enterAdjustment(captureReader = false) {
    await activate(trigger);
    await expect(reader.locator("mark")).toHaveText(initial);
    await expect(page).toHaveURL(draftUrl);
    expect(await draftEditor.evaluate(el => (el as HTMLTextAreaElement).value)).toBe(question);
    if (captureReader) {
      await page.screenshot({ path: info.outputPath("draft-source-reader.png"), scale: "css", animations: "disabled" });
      const openOriginal = reader.getByRole("link", { name: label("Open original in new tab", "在新标签页查看原消息") });
      await expect(openOriginal).toHaveAttribute("target", "_blank");
      const destination = new URL((await openOriginal.getAttribute("href"))!, draftUrl);
      expect(Object.fromEntries(destination.searchParams)).toMatchObject({
        thread: thread.id, run: hit.run_id, speaker: hit.role, start: String(hit.start), end: String(hit.end),
      });
      if (!zh) {
        const popup = page.waitForEvent("popup");
        await openOriginal.click();
        const sourcePage = await popup;
        await expect(sourcePage).toHaveURL(destination.href);
        const turn = sourcePage.locator(`.conversation-turn[data-run-id="${hit.run_id}"] .user-turn`);
        await expect(turn).toBeFocused();
        await expect.poll(() => turn.evaluate(el => {
          const selected: string[] = [];
          CSS.highlights.get("alcuin-message-match")?.forEach(range => {
            if (range instanceof Range && el.contains(range.commonAncestorContainer)) selected.push(range.toString());
          });
          return selected;
        })).toEqual([initial]);
        await sourcePage.close();
        await expect(page).toHaveURL(draftUrl);
        await expect(reader.locator("mark")).toHaveText(initial);
        expect(await draftEditor.evaluate(el => (el as HTMLTextAreaElement).value)).toBe(question);
      }
    }
    await activate(adjust);
    await expect(raw).toHaveValue(original);
    await expect(raw).toBeFocused();
    const selected = await raw.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd));
    expect(selected).toBe(initial);
  }
  await enterAdjustment(true);
  await raw.press("ArrowRight");
  await raw.press("Shift+ArrowRight");
  await raw.press("Escape");
  await expect(reader).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(entry.locator("blockquote")).toHaveText(initial);
  await enterAdjustment();
  if (zh) {
    const caret = offset + revised.indexOf("配送") + 1;
    await raw.evaluate((el: HTMLTextAreaElement, pos) => el.setSelectionRange(pos, pos), caret);
    await reader.getByRole("button", { name: "选整句", exact: true }).tap();
    // The evening decision lies below the morning notes in this small viewport.
    await expect.poll(() => raw.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  } else {
    await raw.evaluate((el: HTMLTextAreaElement, pos) => el.setSelectionRange(pos, pos), offset);
    for (const _ of revised) await raw.press("Shift+ArrowRight");
  }
  expect(await raw.evaluate((el: HTMLTextAreaElement) => ({
    start: el.selectionStart, end: el.selectionEnd, text: el.value.slice(el.selectionStart, el.selectionEnd),
  }))).toEqual({ start: offset, end: offset + revised.length, text: revised });
  await page.screenshot({ path: info.outputPath("draft-reader-selection.png"), scale: "css", animations: "disabled" });
  const useSelection = reader.getByRole("button", { name: label("Use selection", "使用选段") });
  await page.route("**/v1/search/messages/preview", route => route.fulfill({
    status: 503, json: { detail: "Preview temporarily unavailable" },
  }), { times: 1 });
  await activate(useSelection);
  await expect(reader.getByRole("alert")).toContainText(label("Try again", "请重试"));
  await expect(entry.locator("blockquote")).toHaveText(initial);
  expect(await raw.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(revised);
  const retry = page.waitForResponse(r => r.url().endsWith("/v1/search/messages/preview") && r.request().method() === "POST");
  await activate(useSelection);
  expect((await retry).ok()).toBe(true);
  await expect(reader).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(entry.locator("blockquote")).toHaveText(revised);
  await expect(page).toHaveURL(draftUrl);
  await page.reload();
  await expect(editor).toHaveValue(question);
  await activate(entry.locator("summary"));
  await expect(entry.locator("blockquote")).toHaveText(revised);
  const receipt = page.waitForResponse(r => /\/v1\/threads\/[^/]+\/runs$/.test(r.url()) && r.request().method() === "POST");
  await activate(page.getByRole("button", { name: label("Send message", "发送消息"), exact: true }));
  const response = await receipt;
  expect(response.status()).toBe(202);
  const reference = { ...pointer(hit), start, end };
  expect(response.request().postDataJSON()).toMatchObject({ input: question, message_references: [reference] });
  expect(response.request().postDataJSON().message_references).toEqual([reference]);
  expect(response.request().postData()).not.toContain(decision);
  expect(response.request().postData()).not.toContain(followup);
  const run = await completed(request, (await response.json()).id);
  const citations = run.events.filter(e => e.type === "citation.created" && e.payload.source === "conversation");
  expect(citations.map(e => e.payload)).toEqual([expect.objectContaining({
    snippet: revised, metadata: expect.objectContaining(reference),
  })]);
  expect(JSON.stringify(citations)).not.toContain(decision);
  expect(JSON.stringify(citations)).not.toContain(followup);
  const detail = await request.get(api + "/threads/" + run.thread_id, { headers });
  expect(detail.ok()).toBe(true);
  const sent = (await detail.json() as { messages: ThreadMessage[] }).messages.find(m => m.run_id === run.id && m.role === "user");
  expect(sent?.parts.filter(p => p.type === "message_reference")).toEqual([{
    ...reference, type: "message_reference", thread_title: thread.title, created_at: hit.created_at, excerpt: revised,
  }]);
  await activate(page.locator(`.conversation-turn[data-run-id="${run.id}"] .agent-turn .citation-inline`).first());
  const preview = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
  await expect(preview.locator("blockquote")).toHaveText(revised);
  await activate(preview.getByRole("link", { name: label("Open original message", "查看原消息") }));
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === thread.id && url.searchParams.get("run") === hit.run_id &&
    url.searchParams.get("speaker") === hit.role && url.searchParams.get("start") === String(start) && url.searchParams.get("end") === String(end));
  const target = page.locator(`.conversation-turn[data-run-id="${hit.run_id}"] .user-turn`);
  await expect(target).toBeFocused();
  await expect.poll(() => target.evaluate(el => {
    const matches: { text: string; start: number; end: number }[] = [];
    CSS.highlights.get("alcuin-message-match")?.forEach(range => {
      if (range instanceof Range && el.contains(range.commonAncestorContainer)) {
        matches.push({ text: range.toString(), start: range.startOffset, end: range.endOffset });
      }
    });
    return matches;
  })).toEqual([{ text: revised, start: offset, end: offset + revised.length }]);
  await page.screenshot({ path: info.outputPath("adjusted-original-highlight.png"), scale: "css", animations: "disabled" });
});
