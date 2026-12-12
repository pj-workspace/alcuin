import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Run, ThreadDetail } from "../../packages/contracts/src/index";

const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });
const runs = /\/v1\/threads\/[^/]+\/runs$/;

test.setTimeout(60_000);

async function correctedThread(page: Page, zh: boolean) {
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
  const draft = zh ? "报告的受众从谁改成了谁？请分别引用两次回答。" : "How did the report audience change? Cite both answers.";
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
    await completed(result.run.id);
    return result.run.id;
  }
  const earlierId = await update(first);
  const latestId = await update(latest);
  await composer.fill(draft);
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
