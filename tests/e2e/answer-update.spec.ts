import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Run, ThreadDetail } from "../../packages/contracts/src/index";

const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });
const runs = /\/v1\/threads\/[^/]+\/runs$/;

test("correct a saved answer twice, trace it to the original question and use the latest answer in a fresh turn", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const zh = isMobile;
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
  const send = button(page, zh ? "发送消息" : "Send message");
  const turn = (id: string) => page.locator(`.conversation-turn[data-run-id="${id}"]`);
  const more = (id: string) => button(turn(id).locator(".agent-turn"), zh ? "更多" : "More");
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
  const first = zh ? "研发团队。" : "The engineering team.";
  const latest = zh ? "负责上线的各组技术负责人。" : "Engineering leads reviewing the release.";
  const draft = zh ? "这份报告现在写给谁看？" : "What is the current audience for the report?";
  const claim = (answer: string) => zh ? `这份报告现在写给${answer}` : `The current audience is ${answer}`;
  await composer.fill(zh ? "先问我报告给谁看，再引用我的受众要求。"
    : "Ask my audience before drafting the report, then cite my audience requirement.");
  const { run } = await submit(send);
  const card = turn(run.id).locator(".agent-question");
  await button(card, zh ? "补充说明" : "Add details").click();
  await card.getByRole("textbox").fill(original);
  await button(card, zh ? "回答并继续" : "Answer and continue").click();
  await expect(more(run.id)).toBeVisible({ timeout: 15_000 });
  async function readThread() {
    const response = await page.request.get(`http://localhost:8100/v1/threads/${run.thread_id}`, {
      headers: { "X-Alcuin-Workspace": "ws_demo" },
    });
    expect(response.ok()).toBeTruthy();
    return await response.json() as ThreadDetail;
  }
  const detail = await readThread();
  const inputId = await card.getAttribute("data-question-id");
  const source = detail.citation_events?.find(event =>
    event.run_id === run.id && event.payload.locator === `answer://${run.thread_id}/${run.id}/${inputId}`);
  expect(source?.payload).toMatchObject({ snippet: original, metadata: { kind: "human_answer" } });
  const pointer = { run_id: run.id, event_id: source!.id };

  await composer.fill(draft);
  const edit = button(card, zh ? "更正回答" : "Update answer");
  const confirmLabel = zh ? "更新并重新回答" : "Update and reply";
  const dialog = page.getByRole("dialog").filter({ has: button(page, confirmLabel) });
  const editor = dialog.getByRole("textbox");
  const confirm = button(dialog, confirmLabel);
  await edit.click();
  await expect(editor).toHaveValue(original);
  await expect(confirm).toBeDisabled();
  await editor.fill("   ");
  await expect(confirm).toBeDisabled();
  await editor.fill(first);
  await expect(confirm).toBeEnabled();
  await button(dialog, zh ? "取消" : "Cancel").click();
  await expect(dialog).toBeHidden();
  await expect(composer).toHaveValue(draft);
  expect(posts).toBe(1);
  await expect(edit).toBeFocused();
  await edit.click();
  await editor.fill("文".repeat(4001));
  await expect(confirm).toBeDisabled();
  await editor.fill("password=example-for-validation");
  await confirm.click();
  await expect(dialog.getByRole("alert")).toContainText(zh ? "移除密码" : "Remove passwords");
  await expect(editor).toHaveValue("password=example-for-validation");
  await expect(page.locator(".conversation-turn")).toHaveCount(1);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain("example-for-validation");
  await editor.press("Escape");
  await expect(edit).toBeFocused();
  expect(posts).toBe(2);

  async function update(previous: string, answer: string) {
    await edit.click();
    await expect(editor).toHaveValue(previous);
    await editor.fill(answer);
    if (answer === latest) {
      // Return to the draft as soon as the editor exits, before the next animation frame.
      await dialog.evaluate(element => {
        const exit = new MutationObserver(() => {
          if (element.isConnected) return;
          exit.disconnect();
          document.querySelector<HTMLTextAreaElement>("textarea[data-message-draft-key]")?.focus();
        });
        exit.observe(document.body, { childList: true });
      });
    }
    const result = await submit(confirm);
    expect(result.run.thread_id).toBe(run.thread_id);
    expect(result.body.input).toBe(answer);
    expect(result.body.updates_answer).toEqual(pointer);
    expect(JSON.stringify(result.body)).not.toContain(draft);
    await expect(dialog).toBeHidden();
    const changed = turn(result.run.id);
    await expect(changed.locator(".agent-turn")).toContainText(claim(answer), { timeout: 15_000 });
    await expect(more(result.run.id)).toBeVisible();
    await expect(composer).toHaveValue(draft);
    if (answer === latest) await expect(composer).toBeFocused();
    return changed;
  }

  const earlier = await update(original, first);
  const corrected = await update(first, latest);
  await page.reload();
  await expect(earlier.locator(".agent-turn")).toContainText(claim(first));
  await expect(corrected.locator(".agent-turn")).toContainText(claim(latest));
  const contextLabel = zh ? "参考的更正" : "Updated answers in context";
  const earlierReply = earlier.locator(".agent-turn");
  const context = button(earlierReply, contextLabel);
  await context.click();
  const panel = earlierReply.locator(`[id="${await context.getAttribute("aria-controls")}"]`);
  await expect(panel.getByText(first, { exact: true })).toBeVisible();
  await expect(earlierReply.getByText(latest, { exact: true })).toHaveCount(0);
  await expect(earlierReply.locator(".citation-source-row-text")).toContainText(zh ? "较早的更正" : "Earlier update");
  await expect(corrected.locator(".citation-source-row-text")).toContainText(zh ? "最新回答" : "Latest answer");
  await corrected.locator(".user-turn").getByRole("link", { name: zh ? "查看原提问" : "View original question", exact: true }).click();
  await expect(card.getByRole("heading")).toBeFocused();
  await expect(card.locator("blockquote")).toHaveText(original);
  await expect(button(card, zh ? "引用原回答" : "Quote original answer")).toBeVisible();
  await expect(card.getByRole("link", { name: zh ? "已更正，查看最新回答" : "Updated · View latest answer" }))
    .toHaveAttribute("href", new RegExp("run=" + await corrected.getAttribute("data-run-id")));
  await expect(composer).toHaveValue(draft);

  const followup = await submit(send);
  expect(followup.body.input).toBe(draft);
  expect(followup.body.updates_answer ?? null).toBeNull();
  expect(JSON.stringify(followup.body)).not.toContain(latest);
  const reply = turn(followup.run.id).locator(".agent-turn");
  await expect(reply).toContainText(claim(latest), { timeout: 15_000 });
  await expect(more(followup.run.id)).toBeVisible();
  await button(reply, contextLabel).click();
  await expect(reply.getByText(latest, { exact: true })).toBeVisible();
  await more(followup.run.id).click();
  await button(reply, zh ? "查看执行过程" : "View activity").click();
  const activity = page.locator("#canvas-panel-trace");
  await button(activity, contextLabel).click();
  await expect(activity.getByText(latest, { exact: true })).toBeVisible();
  expect(posts).toBe(5);

  const saved = await readThread();
  expect(saved.citation_events?.find(event => event.id === pointer.event_id)).toEqual(source);
  const changes = saved.messages.filter(message => message.role === "user"
    && message.parts.some(part => part.type === "answer_update"));
  expect(changes).toHaveLength(2);
  for (const [index, answer] of [first, latest].entries()) {
    expect(changes[index].parts).toContainEqual({ type: "text", text: answer });
    expect(changes[index].parts).toContainEqual(expect.objectContaining({
      type: "answer_update", ...pointer, input_id: inputId, question: zh ? "这份报告主要写给谁看？" : "Who will read the report?",
    }));
  }
});
