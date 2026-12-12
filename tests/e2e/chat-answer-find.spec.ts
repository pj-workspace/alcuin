import { expect, test, type Locator } from "@playwright/test";
import type { ThreadDetail } from "../../packages/contracts/src/index";

test("find a repeated phrase in an older reply and return to the question before and after answering", async ({ page }, info) => {
  test.setTimeout(75_000);
  const zh = info.project.name === "mobile";
  const activate = (target: Locator) => zh ? target.tap() : target.click();
  const keyword = zh ? "钟楼" : "clock tower";
  const excerpt = zh ? "下午三点半，志愿者在钟楼东门交接剩余书箱。"
    : "At 3:30 pm, volunteers hand over the remaining boxes at the east gate of the clock tower.";
  const draft = zh ? "管理层，请写清下午的交接安排。" : "Management. Include the afternoon handover.";
  const next = zh ? "再帮我写一条闭市提醒。" : "Please draft a closing announcement.";
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
  const turns = page.locator(".conversation-turn");
  async function send(message: string) {
    await composer.fill(message);
    await expect(page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true })).toBeEnabled();
    await composer.press("Enter");
  }
  await send(zh ? "请排一份周六河畔书市的全天日程。" : "Plan a full day at the riverside book fair on Saturday.");
  await expect(page.locator(".assistant-output")).toContainText(excerpt, { timeout: 15_000 });
  const original = await turns.first().getAttribute("data-run-id");
  await send(zh ? "再列一下书市需要带的物品。" : "What should we bring to the book fair?");
  await expect(page.locator(".assistant-output").last()).toContainText(zh ? "带上胸牌" : "Bring badges", { timeout: 15_000 });
  const recent = await turns.last().getAttribute("data-run-id");
  await send(zh ? "先问我报告给谁看，再写书市简报。" : "Ask my audience before preparing a report on the book fair.");
  const card = page.locator(".agent-question");
  await expect(card).toHaveAttribute("data-state", "pending", { timeout: 15_000 });
  const run = await turns.filter({ has: card }).getAttribute("data-run-id");
  const question = await card.getAttribute("data-question-id");
  const thread = new URL(page.url()).searchParams.get("thread");
  const posted: unknown[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().endsWith(`/runs/${run}/inputs/${question}`)) posted.push(request.postDataJSON());
  });
  await composer.fill(next);
  await activate(card.getByRole("button", { name: zh ? "补充说明" : "Add details" }));
  const answer = card.getByRole("textbox");
  await answer.fill(draft);
  const attach = card.getByRole("button", { name: zh ? "引用上文" : "Quote earlier reply", exact: true });
  const list = page.getByRole("dialog", { name: zh ? "选择上文" : "Choose an earlier reply" });
  const search = list.getByRole("searchbox", { name: zh ? "搜索上文" : "Search earlier messages" });
  const results = list.locator("[data-earlier-reply]");
  await activate(attach);
  await expect(results).toHaveCount(2);
  await search.fill(zh ? "天文馆" : "planetarium");
  await expect(results).toHaveCount(0);
  await activate(list.getByRole("button", { name: zh ? "清空搜索" : "Clear search" }));
  await expect(search).toHaveValue("");
  await expect(results).toHaveCount(2);
  await search.fill(zh ? "的" : "the");
  await expect(results).toHaveCount(24);
  await activate(list.getByRole("button", { name: zh ? "显示更多" : "Show more" }));
  await expect(results.nth(24)).toBeFocused();
  await expect(results.nth(24)).toBeInViewport();
  await activate(results.nth(24));
  await activate(page.getByRole("button", { name: zh ? "返回上文列表" : "Back to earlier replies" }));
  await expect(results.nth(24)).toBeFocused();
  await expect(results.nth(24)).toBeInViewport();
  await search.fill(zh ? "两辆小推车" : "two carts");
  await expect(results.locator("mark")).toHaveCount(2);
  expect(await results.evaluateAll(rows => rows.map(row => row.getAttribute("data-earlier-reply")))).toEqual([recent, original]);
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(attach).toBeFocused();
  await expect(answer).toHaveValue(draft);

  await activate(attach);
  await search.fill(keyword);
  await expect(results.locator("mark")).toHaveText([keyword, keyword]);
  await expect(results.first()).toContainText(zh ? "西门" : "west gate");
  await expect(results.last()).toContainText(zh ? "东门" : "east gate");
  await expect(results.last().locator("mark")).toBeInViewport();
  await page.screenshot({ path: info.outputPath("matches.png"), animations: "disabled", scale: "css" });
  const picker = page.getByRole("dialog", { name: zh ? "选择回答的依据" : "Choose a passage for your answer" });
  const field = picker.getByRole("textbox");
  const selection = () => field.evaluate((input: HTMLTextAreaElement) => [input.selectionStart, input.selectionEnd]);
  await search.press("Enter");
  const source = await field.inputValue();
  expect([...source].length).toBeGreaterThan(1200);
  const first = source.indexOf(keyword);
  const second = source.lastIndexOf(keyword);
  expect(second).toBeGreaterThan(first);
  await expect.poll(selection).toEqual([first, first + keyword.length]);
  await activate(picker.getByRole("button", { name: zh ? "返回上文列表" : "Back to earlier replies" }));
  await expect(search).toHaveValue(keyword);
  if (zh) await activate(results.last());
  else {
    await search.press("ArrowDown");
    await page.keyboard.press("Enter");
  }
  await expect.poll(selection).toEqual([second, second + keyword.length]);
  await expect(picker.getByRole("searchbox")).toHaveValue(keyword);
  await expect(picker).toContainText("2 / 2");
  await expect.poll(() => field.evaluate(input => input.scrollTop)).toBeGreaterThan(0);
  await activate(picker.getByRole("button", { name: zh ? "选中当前句" : "Select sentence" }));
  const offset = source.indexOf(excerpt);
  await expect.poll(selection).toEqual([offset, offset + excerpt.length]);
  await expect(picker).toContainText("2 / 2");
  await activate(picker.getByRole("button", { name: zh ? "引用到回答" : "Quote in answer" }));
  const passage = card.locator("[data-answer-passage]");
  await expect(passage).toContainText(excerpt);
  await expect(answer).toHaveValue(draft);
  await expect(composer).toHaveValue(next);

  const message = page.locator(`.conversation-turn[data-run-id="${original}"] .agent-turn`);
  async function checkOriginal() {
    await expect(message).toBeFocused();
    await expect.poll(() => message.evaluate(node => {
      const matches: string[] = [];
      CSS.highlights.get("alcuin-message-match")?.forEach(range => {
        if (range instanceof Range && node.contains(range.commonAncestorContainer)) matches.push(range.toString());
      });
      return matches;
    })).toEqual([excerpt]);
  }

  async function review(state: "pending" | "answered") {
    await activate(passage.locator("[data-show-passage]"));
    await expect(passage.locator("mark")).toHaveText(excerpt);
    await activate(passage.getByRole("link", { name: zh ? "查看完整回复" : "View full reply" }));
    await checkOriginal();
    await page.screenshot({ path: info.outputPath(state + "-original.png"), animations: "disabled", scale: "css" });
    const back = page.getByRole("link", { name: zh ? "返回提问" : "Back to question" });
    await expect(back).toBeInViewport();
    if (!zh && state === "answered") await message.press("Escape");
    else await activate(back);
    const target = card.locator(state === "pending" ? ".agent-question-prompt" : "h3");
    await expect(target).toBeFocused();
    await expect(target).toBeInViewport();
    await expect(card).toHaveAttribute("data-state", state);
    await expect(passage.locator("[data-show-passage]")).toHaveAttribute("aria-expanded", "false");
    if (state === "pending") await expect(answer).toBeInViewport();
    await expect(passage).toContainText(excerpt);
    await expect(composer).toHaveValue(next);
  }

  await review("pending");
  await expect(answer).toHaveValue(draft);
  expect(posted).toHaveLength(0);
  await activate(card.getByRole("button", { name: zh ? "回答并继续" : "Answer and continue", exact: true }));
  await expect(card.locator(".agent-question-receipt")).toHaveText(draft);
  const brief = page.locator(`.conversation-turn[data-run-id="${run}"] .agent-turn .assistant-output`);
  const markers = brief.locator(".citation-inline");
  await expect(markers).toHaveCount(2, { timeout: 15_000 });
  const claims = brief.locator("p").filter({ has: page.locator(".citation-inline") });
  await expect(claims).toContainText(zh ? ["给管理层的书市简报", "志愿者将于下午三点半在钟楼东门交接剩余书箱。"]
    : ["Book fair brief for management", "Volunteers will hand over the remaining boxes at the east gate of the clock tower at 3:30 pm."]);
  await review("answered");
  const response = await page.request.get(`http://localhost:8100/v1/threads/${thread}`, {
    headers: { "X-Alcuin-Workspace": "ws_demo" },
  });
  expect(response.ok()).toBeTruthy();
  const detail = await response.json() as ThreadDetail;
  const events = detail.citation_events?.filter(event => event.run_id === run && event.type === "citation.created") ?? [];
  expect(events).toHaveLength(2);
  expect(JSON.stringify(events)).not.toContain(excerpt);
  const human = events.find(event => event.payload.source === "human_answer");
  const quote = events.find(event => event.payload.source === "answer_quote");
  expect(human?.payload).toMatchObject({ snippet: draft, metadata: { kind: "human_answer" } });
  expect(quote?.payload.metadata).toEqual({ kind: "answer_quote", thread_id: thread, run_id: run, input_id: question });
  expect(quote?.payload.snippet).toBeFalsy();
  expect(JSON.stringify(quote)).not.toContain(original!);
  expect(quote?.payload.citation_id).not.toEqual(human?.payload.citation_id);
  const humanMarker = markers.first();
  const quoteMarker = markers.last();
  await expect(humanMarker).toHaveAttribute("data-citation-event", human!.id);
  await expect(quoteMarker).toHaveAttribute("data-citation-event", quote!.id);

  const preview = page.getByRole("dialog");
  const evidence = page.locator("[data-answer-quote-evidence]");
  const view = evidence.locator("[data-view-quoted-reply]");
  async function visitQuote(useEscape = false) {
    await expect(evidence.locator("[data-quote-excerpt]")).toHaveText(excerpt);
    await expect(evidence).not.toContainText(draft);
    await expect(view).toHaveAccessibleName(zh ? "查看完整回复" : "View full reply");
    await activate(view);
    await checkOriginal();
    await expect(message).toContainText(zh ? "早班带上清单" : "Bring the inventory");
    const back = page.getByRole("link", { name: zh ? "返回引用处" : "Back to citation" });
    await expect(back).toBeInViewport();
    await expect(page.locator(".conversation-header")).toContainText(zh ? "返回引用处" : "Back to citation");
    if (useEscape) await message.press("Escape");
    else await activate(back);
    await expect(quoteMarker).toBeFocused();
    await expect(quoteMarker).toBeInViewport();
  }
  if (!zh) {
    const reads: string[] = [];
    page.on("request", req => {
      if (req.url().endsWith(`/v1/runs/${run}/inputs/${question}/reply-reference`)) reads.push(req.method());
    });
    await quoteMarker.hover();
    await expect(preview).toContainText("Click to see the passage you selected.");
    await expect(preview).not.toContainText(excerpt);
    await expect(evidence).toHaveCount(0);
    expect(reads).toEqual([]);
  }
  await activate(quoteMarker);
  await visitQuote(!zh);
  await expect(composer).toHaveValue(next);
  await page.reload();
  // Let the answer card finish its own read before failing the citation's private read.
  await expect(passage).toContainText(excerpt);
  await expect(quoteMarker).toHaveAttribute("data-citation-event", quote!.id);
  await page.route(`**/v1/runs/${run}/inputs/${question}/reply-reference`, route => route.fulfill({ status: 503 }), { times: 1 });
  await activate(quoteMarker);
  const retry = preview.getByRole("button", { name: zh ? "重试" : "Retry", exact: true });
  await expect(retry).toBeVisible();
  await expect(preview).not.toContainText(excerpt);
  await expect(preview).not.toContainText(draft);
  await expect(view).toHaveCount(0);
  await activate(retry);
  await visitQuote();
  await activate(humanMarker);
  await expect(preview.locator("blockquote.citation-excerpt")).toHaveText(draft);
  await expect(preview).not.toContainText(excerpt);
  await expect(evidence).toHaveCount(0);
  await activate(preview.getByRole("button", { name: zh ? "下一个来源" : "Next source" }));
  await expect(evidence.locator("[data-quote-excerpt]")).toHaveText(excerpt);
  await activate(evidence.getByRole("button", { name: zh ? "就这段追问" : "Ask about this excerpt" }));
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue(next);
  const tray = page.locator("section[data-draft-key]");
  await expect(tray).toHaveCount(1);
  await activate(tray.locator("summary"));
  await expect(tray.locator("blockquote")).toHaveText(excerpt);
  await expect(tray).not.toContainText(draft);
  // The picker indexes UTF-16 code units. The stored reference counts the leading emoji once.
  const start = [...source.slice(0, offset)].length;
  expect(posted).toEqual([{ answer: draft, skip: false, reply_reference: {
    thread_id: thread, run_id: original, role: "assistant", start, end: start + [...excerpt].length, excerpt,
  } }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("find inside a long reply cycles through exact matches and keeps the unsent draft", async ({ page }, info) => {
  const zh = info.project.name === "mobile";
  const activate = (target: Locator) => zh ? target.tap() : target.click();
  const keyword = zh ? "钟楼" : "clock tower";
  const draft = zh ? "交接地点在哪里？" : "Where is the handover?";
  await page.addInitScript(locale => {
    localStorage.setItem("alcuin-locale", locale);
    localStorage.setItem("alcuin-theme", "dark");
  }, zh ? "zh" : "en");
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
  await composer.fill(zh ? "请排一份周六河畔书市的全天日程。" : "Plan a full day at the riverside book fair on Saturday.");
  await expect(page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true })).toBeEnabled();
  await composer.press("Enter");
  await expect(page.locator(".assistant-output")).toContainText(zh ? "东门" : "east gate", { timeout: 15_000 });
  await composer.fill(draft);
  const message = page.locator(".conversation-turn .agent-turn");
  await activate(message.getByRole("button", { name: zh ? "更多" : "More", exact: true }));
  await activate(message.getByRole("button", { name: zh ? "引用回复" : "Quote reply", exact: true }));
  const picker = page.getByRole("dialog", { name: zh ? "引用回复片段" : "Quote a reply" });
  const field = picker.getByRole("textbox");
  const raw = await field.inputValue();
  const selection = () => field.evaluate((input: HTMLTextAreaElement) => [input.selectionStart, input.selectionEnd]);
  const first = raw.indexOf(keyword);
  const second = raw.lastIndexOf(keyword);
  if (zh) await activate(picker.getByRole("button", { name: "查找回复内容" }));
  else await field.press("Control+f");
  const search = picker.getByRole("searchbox");
  await expect(search).toBeFocused();
  await search.fill("missing");
  await expect(picker.getByRole("button", { name: zh ? "添加引用" : "Add quote" })).toBeDisabled();
  await search.fill(keyword);
  await expect.poll(selection).toEqual([first, first + keyword.length]);
  await expect(search).toBeFocused();
  await page.screenshot({ path: info.outputPath("find.png"), animations: "disabled", scale: "css" });
  if (zh) await activate(picker.getByRole("button", { name: "上一处" }));
  else await search.press("Shift+Enter");
  await expect.poll(selection).toEqual([second, second + keyword.length]);
  await expect.poll(() => field.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await expect(picker.locator("mark")).toHaveText(keyword);
  await expect(picker.locator("mark")).toBeInViewport();
  await page.screenshot({ path: info.outputPath("found.png"), animations: "disabled", scale: "css" });
  if (zh) await activate(picker.getByRole("button", { name: "下一处" }));
  else await search.press("Enter");
  await expect.poll(selection).toEqual([first, first + keyword.length]);
  if (zh) await activate(picker.getByRole("button", { name: "关闭查找" }));
  else await search.press("Escape");
  await expect(search).toHaveCount(0);
  await expect(field).toBeFocused();
  await expect.poll(selection).toEqual([first, first + keyword.length]);
  // When the same word appears twice inside a sentence, expanding the
  // second hit must not silently switch the counter to the first one.
  await activate(picker.getByRole("button", { name: zh ? "查找回复内容" : "Find in reply" }));
  const repeated = zh ? "的" : "the";
  const text = raw.toLowerCase();
  const sentence = text.indexOf(zh ? "没赶上集合" : "start with the book swap");
  expect(sentence).toBeGreaterThanOrEqual(0);
  const hit = text.indexOf(repeated, text.indexOf(repeated, sentence) + repeated.length);
  const number = text.slice(0, hit).split(repeated).length;
  await search.fill(repeated);
  for (let i = 1; i < number; i++) await search.press("Enter");
  await expect.poll(selection).toEqual([hit, hit + repeated.length]);
  await activate(picker.getByRole("button", { name: zh ? "选中当前句" : "Select sentence" }));
  await expect(picker.locator("[aria-live=polite]")).toHaveText(number + " / " + (text.split(repeated).length - 1));
  await activate(picker.getByRole("button", { name: zh ? "取消" : "Cancel", exact: true }));
  await expect(picker).toBeHidden();
  await expect(composer).toHaveValue(draft);
  await expect(page.locator("section[data-draft-key]")).toHaveCount(0);
});
