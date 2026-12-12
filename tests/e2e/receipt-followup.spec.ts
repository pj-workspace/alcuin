import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Run, ThreadDetail } from "../../packages/contracts/src/index";

const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });
const runs = /\/v1\/threads\/[^/]+\/runs$/;

test("reuse a confirmed answer from chat, its citation or Activity and trace the follow-up to the original question", async ({ page }) => {
  test.setTimeout(60_000);
  const question = "Who will read the report?";
  const answer = "Night-shift supervisors preparing the handover.";
  const draft = "Who is the intended audience according to my selected answer?";
  const submissions: unknown[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && runs.test(new URL(request.url()).pathname)) submissions.push(request.postDataJSON());
  });
  const accepted = () => page.waitForResponse(response =>
    response.request().method() === "POST" && runs.test(new URL(response.url()).pathname));
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: "Message input", exact: true });
  await composer.fill("Ask my audience before drafting the report, then cite my audience requirement.");
  const first = accepted();
  await button(page, "Send message").click();
  const original = await (await first).json() as Run;
  const turn = (id: string) => page.locator(`.conversation-turn[data-run-id="${id}"]`);
  const reply = turn(original.id).locator(".agent-turn");
  const pending = reply.getByRole("region", { name: "A question for you", exact: true });
  await expect(pending).toContainText(question, { timeout: 15_000 });
  await button(pending, "Add details").click();
  await pending.getByRole("textbox").fill(answer);
  const saved = page.waitForResponse(response => response.request().method() === "POST"
    && /\/v1\/runs\/[^/]+\/inputs\/[^/]+$/.test(new URL(response.url()).pathname));
  await button(pending, "Answer and continue").click();
  const { input_id: inputId } = await (await saved).json() as { input_id: string };
  await expect(button(reply, "More")).toBeVisible({ timeout: 15_000 });
  const receipt = reply.locator(`.agent-question[data-question-id="${inputId}"][data-state="answered"]`);
  const readThread = async () => {
    const response = await page.request.get(`http://localhost:8100/v1/threads/${original.thread_id}`, {
      headers: { "X-Alcuin-Workspace": "ws_demo" },
    });
    expect(response.ok()).toBeTruthy();
    return await response.json() as ThreadDetail;
  };
  const locator = `answer://${original.thread_id}/${original.id}/${inputId}`;
  const source = (await readThread()).citation_events?.find(event =>
    event.run_id === original.id && event.type === "citation.created" && event.payload.locator === locator);
  expect(source).toBeDefined();
  const pointer = { run_id: original.id, event_id: source!.id };
  const reviewLabel = "Review question sources";
  const tray = button(page, reviewLabel);
  const review = page.getByRole("dialog", { name: reviewLabel, exact: true });
  const preview = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
  async function checkSelection(remove: boolean) {
    await expect(composer).toHaveValue(draft);
    await expect(tray).toContainText("1 selected source");
    await tray.click();
    const item = review.locator(".citation-draft-item");
    await expect(item).toContainText(question);
    await expect(item.locator("blockquote")).toHaveText(answer);
    await expect(item).not.toContainText("answer://");
    if (remove) {
      await item.getByRole("button", { name: /^Remove / }).click();
      await expect(tray).toHaveCount(0);
    } else {
      await button(review, "Back to question").click();
    }
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(draft);
    expect(submissions).toHaveLength(1);
  }

  await composer.fill(draft);
  await button(receipt, "Use my answer").click();
  await expect(composer).toBeFocused();
  await checkSelection(true);
  await reply.locator(".citation-inline").click();
  await button(preview, "Use my answer").click();
  await expect(preview).toBeHidden();
  await checkSelection(true);
  await button(reply, "More").click();
  await button(reply, "View activity").click();
  const activity = page.locator('#canvas-panel-trace [data-event="input.answered"]');
  await expect(activity).toContainText(answer);
  await button(activity, "Use my answer").click();
  await expect(composer).toBeFocused();
  await expect(tray).toBeVisible();
  await page.reload();
  await checkSelection(false);

  const followup = accepted();
  await button(page, "Send message").click();
  const response = await followup;
  expect(response.status()).toBe(202);
  expect(submissions).toHaveLength(2);
  expect(submissions[1]).toMatchObject({ input: draft });
  expect(response.request().postDataJSON().citation_references).toEqual([pointer]);
  for (const text of [question, answer, locator]) expect(JSON.stringify(submissions[1])).not.toContain(text);
  const run = await response.json() as Run;
  expect(run.thread_id).toBe(original.thread_id);
  const next = turn(run.id).locator(".agent-turn");
  const claim = `You confirmed the audience is ${answer}`;
  await expect(next).toContainText(claim, { timeout: 15_000 });
  await expect(button(next, "More")).toBeVisible();
  await page.reload();
  await expect(tray).toHaveCount(0);
  const snapshot = turn(run.id).locator(".user-message .citation-snapshot");
  await snapshot.locator("summary").click();
  await expect(snapshot).toContainText(question);
  await expect(snapshot.locator(".citation-snapshot-body blockquote")).toHaveText(answer);
  await expect(snapshot).not.toContainText("answer://");
  await snapshot.getByRole("link", { name: "View original question", exact: true }).click();
  await expect(receipt.getByRole("heading")).toBeFocused();
  await page.getByRole("link", { name: "Back to question", exact: true }).click();
  await expect(turn(run.id).locator(".user-turn")).toBeFocused();
  await next.locator(".citation-inline").click();
  await expect(preview).toContainText(question);
  await expect(preview.locator("blockquote")).toHaveText(answer);
  await preview.getByRole("link", { name: "View original question", exact: true }).click();
  await expect(receipt.getByRole("heading")).toBeFocused();
  await expect(receipt.locator("blockquote")).toHaveText(answer);

  const detail = await readThread();
  const evidence = { locator, snippet: answer, metadata: {
    kind: "human_answer", thread_id: original.thread_id, run_id: original.id, input_id: inputId, question,
  } };
  const user = detail.messages.find(message => message.run_id === run.id && message.role === "user");
  expect(user?.parts.filter(part => part.type === "citation_reference")).toMatchObject([{ ...pointer, ...evidence }]);
  const cited = detail.citation_events?.filter(event => event.run_id === run.id);
  expect(cited).toMatchObject([{ payload: { ...evidence, source_run_id: original.id, source_event_id: pointer.event_id } }]);
  const assistant = detail.messages.find(message => message.run_id === run.id && message.role === "assistant");
  expect(assistant?.parts).toContainEqual({ type: "text", text: `${claim} [[cite:${cited![0].payload.citation_id}]]` });

  // Revising a past question must not silently send its old answer again.
  await button(turn(run.id), "Revise question").click();
  await expect(tray).toHaveCount(0);
  await button(page, "Reuse sources").click();
  const reuse = page.getByRole("button", { name: /Your answer · Who will read the report/ });
  await expect(reuse).toHaveCount(1);
  await reuse.click();
  await expect(tray).toContainText(question);
  await expect(button(receipt, "Added to question")).toBeDisabled();
  await button(page, "Remove quoted answer").click();
  await expect(tray).toHaveCount(0);
  await expect(composer).toHaveValue(draft);
  expect(submissions).toHaveLength(2);
});

test("review the exact Chinese excerpt after a failed preview and keep sensitive answer text out of draft storage", async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    localStorage.setItem("alcuin-locale", "zh");
    localStorage.setItem("alcuin-theme", "dark");
  });
  await page.goto("/studio?thread=new");
  const composer = page.getByRole("textbox", { name: "消息输入", exact: true });
  const excerpt = "项目交接负责人".repeat(171) + "甲乙📚";
  expect(Array.from(excerpt)).toHaveLength(1200);
  const tail = "后续备注未选中";
  await composer.fill("先问我报告给谁看，再引用我的受众要求。");
  await button(page, "发送消息").click();
  const card = page.locator(".agent-question");
  await button(card, "补充说明").click();
  await card.getByRole("textbox").fill(excerpt + tail);
  await button(card, "回答并继续").click();
  await expect(card).toContainText("仅引用前 1200 字", { timeout: 15_000 });
  await expect(card.locator("blockquote")).toContainText(tail);
  await composer.fill("核对这条要求");
  let sends = 0;
  page.on("request", req => { if (req.method() === "POST" && runs.test(new URL(req.url()).pathname)) sends++; });
  await page.route("**/citation-preview", async route => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fulfill({ status: 422, json: { detail: { code: "citation_reference_unavailable" } } });
  });
  await button(card, "引用我的回答").click();
  const tray = button(page, "查看提问来源");
  await expect(tray).toContainText("引用加载失败");
  await composer.press("Enter");
  await expect(composer).toHaveValue("核对这条要求");
  await page.unroute("**/citation-preview");
  await tray.click();
  const review = page.getByRole("dialog", { name: "查看提问来源" });
  await button(review, "重新加载引用").click();
  await expect(review).toContainText("仅引用前 1200 字");
  await expect(review.locator("blockquote")).toHaveText(excerpt);
  await expect(review).not.toContainText(tail);
  await expect(review).toContainText("这份报告主要写给谁看？");
  expect(await review.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  const stored = await page.evaluate(() => Object.keys(sessionStorage)
    .filter(key => key.startsWith("alcuin:composer:")).map(key => sessionStorage.getItem(key)).join(""));
  expect(stored).toContain("event_id");
  expect(stored).not.toMatch(/项目交接负责人|备注未选中|这份报告主要写给谁看/);
  await button(review, "返回提问").click();
  await expect(composer).toBeFocused();
  await expect(tray).toContainText("回答节选");
  await button(page, "移除引用的回答").click();
  await expect(tray).toHaveCount(0);
  await expect(composer).toHaveValue("核对这条要求");
  expect(sends).toBe(0);
});
