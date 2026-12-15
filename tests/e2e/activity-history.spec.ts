import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ExecutionEvent, Run } from "../../packages/contracts/src/index";

const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });
const composer = (page: Page) => page.getByRole("textbox", { name: "Message input", exact: true });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=new");
});

async function send(page: Page, input: string) {
  await composer(page).fill(input);
  const accepted = page.waitForResponse(response =>
    response.request().method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(new URL(response.url()).pathname));
  await button(page, "Send message").click();
  const response = await accepted;
  expect(response.status()).toBe(202);
  const run = await response.json() as Run;
  const reply = page.locator(`.conversation-turn[data-run-id="${run.id}"] .agent-turn`);
  return { run, reply };
}

async function viewActivity(reply: Locator) {
  await button(reply, "More").click();
  await button(reply, "View activity").click();
}

test("find an answered question, visit its reply and return to the same activity without losing a draft", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const firstPrompt = "Can you ask my audience before preparing the report?";
  const first = await send(page, firstPrompt);
  const question = "Who will read the report?";
  const answer = "Engineering managers in the first round.";
  const pending = first.reply.getByRole("region", { name: "A question for you" });
  await expect(pending).toContainText(question, { timeout: 15_000 });
  await button(pending, "Add details").click();
  await pending.getByRole("textbox").fill(answer);
  await button(pending, "Answer and continue").click();
  await expect(button(first.reply, "More")).toBeVisible({ timeout: 15_000 });

  const prompt = "Find the active incident";
  const second = await send(page, prompt);
  expect(second.run.thread_id).toBe(first.run.thread_id);
  expect(second.run.id).not.toBe(first.run.id);
  await expect(button(second.reply, "More")).toBeVisible({ timeout: 15_000 });
  const draft = "Keep this unsent follow-up.";
  await composer(page).fill(draft);
  await viewActivity(first.reply);

  const panel = page.locator("#canvas-panel-trace");
  const selected = panel.locator("[data-activity-run]");
  const checkRun = async (run: Run) => {
    await expect(selected).toBeVisible();
    await expect(selected).toHaveAttribute("data-activity-run", run.id);
  };
  await checkRun(first.run);
  await expect(selected).toContainText(question, { useInnerText: true });
  await expect(selected).toContainText(answer, { useInnerText: true });
  await button(panel, "Later turn").click();
  await checkRun(second.run);
  await expect(selected).not.toContainText(answer, { useInnerText: true });
  await button(panel, "Earlier turn").click();
  await checkRun(first.run);
  await button(panel, "Later turn").click();
  await checkRun(second.run);

  await button(panel, "Choose turn").click();
  const search = panel.getByRole("searchbox", { name: "Search turns" });
  const turns = panel.getByRole("list", { name: "Conversation turns" });
  const matches = turns.getByRole("button").filter({ hasText: firstPrompt });
  await expect(matches).toBeVisible();
  await search.fill("no matching turn");
  await expect(matches).toHaveCount(0);
  await search.fill("engineering managers");
  await expect(matches).toContainText(answer);
  await expect(matches.locator("mark")).toHaveText("Engineering managers");
  expect(await panel.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await search.press("ArrowDown");
  await expect(matches).toBeFocused();
  await matches.press("ArrowUp");
  await expect(search).toBeFocused();
  await search.fill("ask my audience");
  await expect(matches).toBeVisible();
  await button(panel, "Clear search").click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  const other = turns.getByRole("button").filter({ hasText: prompt });
  await expect(other).toBeVisible();
  await button(panel, "Questions and confirmations").click();
  await expect(other).toHaveCount(0);
  await matches.click();
  await checkRun(first.run);
  await button(panel, "Show in chat").click();
  await expect(first.reply).toBeFocused();
  await expect(first.reply).toBeInViewport();
  if (isMobile) await expect(panel).toBeHidden();
  await expect(composer(page)).toBeVisible();
  await expect(composer(page)).toHaveValue(draft);
  await button(page, "Back to activity").click();
  await checkRun(first.run);
  await expect(selected).toContainText(answer, { useInnerText: true });
  await button(panel, "Show in chat").click();
  await expect(composer(page)).toHaveValue(draft);
});

test("inspect a corrected action in activity without executing either proposal again", async ({ page, request }) => {
  test.setTimeout(60_000);
  const { run, reply } = await send(page, "Update ticket INC-104 to monitoring.");
  const change = "Update INC-105 instead. Leave INC-104 alone.";
  const actions = reply.locator(".action-confirmation[data-approval-id]");
  await button(actions.first(), "Request changes").click({ timeout: 15_000 });
  await actions.first().getByRole("textbox", { name: "What should change?" }).fill(change);
  await button(actions.first(), "Decline and send").click();
  await button(actions.nth(1), "Allow once").click({ timeout: 15_000 });
  await expect(reply).toContainText("I updated INC-105", { timeout: 15_000 });
  await viewActivity(reply);
  const activity = page.locator(`#canvas-panel-trace [data-activity-run="${run.id}"]`);
  const history = button(activity, "Action history");
  await expect(history).toHaveCount(2);
  const revisions = activity.locator('[data-event="approval.required"]');
  await expect(revisions.first()).toContainText("INC-104");
  await expect(revisions.last()).toContainText("INC-105");
  expect(await activity.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await history.last().click();
  const dialog = page.getByRole("dialog", { name: "Action history" });
  await expect(dialog).toContainText(change);
  await expect(dialog.locator("[data-outcome=succeeded]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await button(activity, "Show in chat").click();
  const followup = await send(page, "Which ticket did I mean?");
  await expect(followup.reply).toContainText("You meant INC-105.", { timeout: 15_000 });
  await page.reload();
  await viewActivity(followup.reply);
  const context = page.locator(`#canvas-panel-trace [data-activity-run="${followup.run.id}"]`);
  await button(context, "1 earlier change included").click();
  await expect(context).toContainText(change, { useInnerText: true });
  await button(context, "Change 1 Completed").click();
  await expect(dialog.locator("[data-outcome=succeeded]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await button(context, "All steps").click();
  await expect(context.locator('[data-event="context.assembled"]')).toBeVisible();
  await button(context, "Choose turn").click();
  const search = context.getByRole("searchbox");
  await search.fill("INC-105");
  const choices = context.getByRole("list", { name: "Conversation turns" });
  await expect(choices).toContainText(change);
  await expect(choices.locator("mark")).toHaveText("INC-105");
  await search.press("Enter");
  await expect(history).toHaveCount(2);

  const snapshot = await request.get(`http://localhost:8100/v1/runs/${run.id}`, { headers: { "X-Alcuin-Workspace": "ws_demo" } });
  expect(snapshot.ok()).toBe(true);
  const { events } = await snapshot.json() as { events: ExecutionEvent[] };
  expect(events.filter(event => event.type === "approval.decided")).toHaveLength(2);
  expect(events.filter(event => event.type === "tool.completed").map(event => event.payload.status)).toEqual(["denied", "succeeded"]);
});

test("reopen a past search, recover missing activity and check the source before asking about it", async ({ page }) => {
  test.setTimeout(60_000);
  await button(page, "Add content and tools").click();
  await button(page, "Search the web").click();
  await page.getByRole("textbox", { name: "Web search keywords" }).fill("City Archives Saturday hours, visitor bulletin CA-0412FFAB");
  await button(page.getByRole("group", { name: "Search the web", exact: true }), "Apply").click();
  const first = await send(page, "When can I visit the reading room?");
  await expect(button(first.reply, "More")).toBeVisible({ timeout: 15_000 });
  const second = await send(page, "Find the active incident");
  await expect(button(second.reply, "More")).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(button(second.reply, "More")).toBeVisible({ timeout: 15_000 });
  const draft = "Compare this with Sunday.";
  await composer(page).fill(draft);
  const panel = page.locator("#canvas-panel-trace");
  let reads = 0;
  await page.route("**/v1/runs/" + first.run.id, route => ++reads === 1
    ? route.fulfill({ status: 503, json: {} }) : route.continue());
  await viewActivity(first.reply);
  await expect(panel).toContainText("Some activity couldn’t be loaded");
  await button(panel, "Retry").click();
  await expect(panel.locator('[data-event="run.completed"]')).toBeVisible();
  await expect(panel).not.toContainText("Some activity couldn’t be loaded");
  expect(reads).toBe(2);
  const source = panel.locator('[data-event="citation.created"]').filter({ hasText: "City Archives visiting hours" });
  await source.locator("summary").click();
  const passage = "The City Archives reading room opens at 10 am on Saturdays.";
  await expect(source).toContainText(passage, { useInnerText: true });
  await button(source, "View retrieval record").click();
  const dialog = page.getByRole("dialog", { name: "Retrieval record" });
  await expect(dialog).toContainText(passage);
  await button(dialog, "Show in conversation").click();
  await expect(page.locator(`.conversation-turn[data-run-id="${first.run.id}"]`)).toHaveAttribute("data-source-current", "true");
  await button(page, "Back to activity").click();
  await expect(button(source, "View retrieval record")).toBeFocused();
  await button(source, "Add to question").click();
  await expect(composer(page)).toHaveValue(draft);
  await expect(composer(page)).toBeFocused();
  await expect(button(page, "Review question sources")).toContainText("1");
  await expect(page.locator(".conversation-turn")).toHaveCount(2);
});

test("go from activity to a waiting question without submitting the unsent answer", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  const { reply } = await send(page, "Please ask my audience before preparing the report.");
  const pending = reply.getByRole("region", { name: "A question for you" });
  await button(pending, "Add details").click({ timeout: 15_000 });
  const draft = "The first reviewers will be project leads.";
  await pending.getByRole("textbox").fill(draft);
  if (isMobile) await page.getByRole("tab", { name: "Canvas", exact: true }).click();
  else await button(page, "Open canvas").click();
  await page.getByRole("tab", { name: "Activity", exact: true }).click();
  const panel = page.locator("#canvas-panel-trace");
  await expect(panel).toContainText("Who will read the report?");
  await expect(panel).not.toContainText(draft);
  await button(panel, "Go to question").click();
  await expect(pending).toBeInViewport();
  await expect(pending.getByRole("textbox")).toHaveValue(draft);
  await expect(pending.locator(".agent-question-prompt:focus, textarea:focus")).toHaveCount(1);
  await button(pending, "Answer and continue").click();
  await expect(button(reply, "More")).toBeVisible({ timeout: 15_000 });
  await button(page, "Back to activity").click();
  await expect(panel.locator('[data-event="input.answered"]')).toContainText(draft, { useInnerText: true });
  await expect(button(panel, "Go to question")).toHaveCount(0);
});
