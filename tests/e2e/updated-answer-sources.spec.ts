import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Run, ThreadDetail } from "../../packages/contracts/src/index";

const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });
const runs = /\/v1\/threads\/[^/]+\/runs$/;

test("keep a quoted original through an update, switch explicitly and compare both answers", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const zh = isMobile;
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
  const send = button(page, zh ? "发送消息" : "Send message");
  const turn = (id: string) => page.locator(`.conversation-turn[data-run-id="${id}"]`);
  const reply = (id: string) => turn(id).locator(".agent-turn");
  async function submit(action: Locator) {
    const accepted = page.waitForResponse(response =>
      response.request().method() === "POST" && runs.test(new URL(response.url()).pathname));
    await action.click();
    const response = await accepted;
    expect(response.status()).toBe(202);
    return { run: await response.json() as Run, body: response.request().postDataJSON() };
  }

  const original = zh ? "夜班交接主管。" : "Night-shift supervisors preparing the handover.";
  const latest = zh ? "负责上线的各组技术负责人。" : "Engineering leads reviewing the release.";
  const draft = zh ? "报告的受众从谁改成了谁？请分别引用两次回答。" : "How did the report audience change? Cite both answers.";
  await composer.fill(zh ? "先问我报告给谁看，再引用我的受众要求。"
    : "Ask my audience before drafting the report, then cite my audience requirement.");
  const completed = (id: string) => expect(button(reply(id), zh ? "更多" : "More")).toBeVisible({ timeout: 15_000 });
  const { run } = await submit(send);
  const card = turn(run.id).locator(".agent-question");
  await button(card, zh ? "补充说明" : "Add details").click();
  await card.getByRole("textbox").fill(original);
  await button(card, zh ? "回答并继续" : "Answer and continue").click();
  await completed(run.id);
  const inputId = await card.getAttribute("data-question-id");
  const reviewLabel = zh ? "查看提问来源" : "Review question sources";
  const tray = button(page, reviewLabel);
  const review = page.getByRole("dialog", { name: reviewLabel, exact: true });
  const items = review.locator(".citation-draft-item");
  await button(card, zh ? "引用我的回答" : "Use my answer").click();
  await composer.fill(draft);
  await button(card, zh ? "更正回答" : "Update answer").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill(latest);
  const change = await submit(button(dialog, zh ? "更新并重新回答" : "Update and reply"));
  await completed(change.run.id);
  expect(change.body.input).toBe(latest);
  expect(change.body.citation_references ?? []).toEqual([]);
  await expect(composer).toHaveValue(draft);
  await expect(tray).toContainText(zh ? "原回答" : "Original answer");
  await expect(card.getByRole("heading")).toHaveText(zh ? "原回答" : "Original answer");
  await expect(button(card, zh ? "引用最新回答" : "Quote latest answer")).toBeEnabled();
  await tray.click();
  await expect(items).toHaveCount(1);
  await expect(items).toContainText(original);
  await expect(items).toContainText(latest);
  await page.route("**/citation-preview", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), snippet: "wrong preview" } });
  }, { times: 1 });
  await button(review, zh ? "改用最新回答" : "Use latest answer").click();
  await expect(items.getByRole("alert")).toBeVisible();
  await expect(items.locator("blockquote")).toHaveText(original);
  await expect(items).not.toContainText("wrong preview");
  await button(review, zh ? "改用最新回答" : "Use latest answer").click();
  await expect(items).toHaveCount(1);
  await expect(items.locator("blockquote")).toHaveText(latest);
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
  for (const text of [original, latest, "wrong preview"]) expect(stored).not.toContain(text);
  await button(review, zh ? "返回提问" : "Back to question").click();
  await expect(composer).toHaveValue(draft);
  await button(card, zh ? "引用原回答" : "Quote original answer").click();
  await expect(tray).toContainText(zh ? "已选 2 个来源" : "2 selected sources");

  async function readThread() {
    const response = await page.request.get(`http://localhost:8100/v1/threads/${run.thread_id}`, {
      headers: { "X-Alcuin-Workspace": "ws_demo" },
    });
    expect(response.ok()).toBeTruthy();
    return await response.json() as ThreadDetail;
  }
  const detail = await readThread();
  function pointer(runId: string, snippet: string, metadata: Record<string, unknown>) {
    const source = detail.citation_events?.find(event => event.run_id === runId
      && event.type === "citation.created" && event.payload.snippet === snippet);
    expect(source?.payload).toMatchObject({ source: "human_answer", metadata: {
      kind: "human_answer", run_id: runId, input_id: inputId, ...metadata,
    } });
    return { run_id: runId, event_id: source!.id };
  }
  const before = pointer(run.id, original, {});
  expect(change.body.updates_answer).toEqual(before);
  const after = pointer(change.run.id, latest, { original_run_id: run.id, original_event_id: before.event_id });
  const comparison = await submit(send);
  expect(comparison.body.input).toBe(draft);
  expect(comparison.body.citation_references).toEqual([after, before]);
  expect(comparison.body.updates_answer ?? null).toBeNull();
  for (const text of [original, latest, "answer://"]) expect(JSON.stringify(comparison.body)).not.toContain(text);

  await completed(comparison.run.id);
  const saved = await readThread();
  const events = saved.citation_events?.filter(event => event.run_id === comparison.run.id);
  expect(events).toHaveLength(2);
  const cited = (pointer: typeof before, snippet: string) => {
    const event = events?.find(event => event.payload.source_event_id === pointer.event_id);
    expect(event?.payload).toMatchObject({ source_run_id: pointer.run_id, snippet, citation_id: expect.stringMatching(/^s\d+$/) });
    return event!.payload.citation_id;
  };
  const originalId = cited(before, original);
  const latestId = cited(after, latest);
  expect(latestId).not.toEqual(originalId);
  const assistant = saved.messages.find(message => message.run_id === comparison.run.id && message.role === "assistant");
  const text = `${zh ? "原回答：" : "Original answer: "}${original} [[cite:${originalId}]]\n\n`
    + `${zh ? "更正后的回答：" : "Updated answer: "}${latest} [[cite:${latestId}]]`;
  expect(assistant?.parts).toContainEqual({ type: "text", text });

  await page.reload();
  await expect(tray).toHaveCount(0);
  const citations = reply(comparison.run.id).locator(".citation-inline");
  await expect(citations).toHaveCount(2);
  await citations.nth(1).click();
  const preview = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
  await expect(preview.locator(".citation-excerpt")).toHaveText(latest);
  await preview.getByRole("link", { name: zh ? "查看更正" : "View update", exact: true }).click();
  await expect(turn(change.run.id).locator(".user-turn")).toBeFocused();
});
