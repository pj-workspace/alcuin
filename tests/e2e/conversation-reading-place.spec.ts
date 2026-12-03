import { expect, test, type Page } from "@playwright/test";

const timestamp = "2026-09-08T12:00:00Z";
const history = { id: "thr_reading", workspace_id: "ws_demo", agent_id: "agt_reading", agent_version_id: "av_reading", title: "Reading discussion", title_status: "ready", context: {}, created_at: timestamp };
const other = { ...history, id: "thr_other", title: "Other discussion" };
const url = "/studio?thread=" + history.id;

async function installConversations(page: Page, pending = false) {
  const agent = { id: history.agent_id, is_chat_default: true, slug: "reader", workspace_id: history.workspace_id, name: "Reader",
    status: "published", current_version_id: history.agent_version_id, published_version_id: history.agent_version_id,
    version: 1, created_at: timestamp, updated_at: timestamp, description: "",
    definition: { schema_version: "1.0", identity: { name: "Reader", description: "", icon: "R" }, instructions: "", model: { provider: "deepseek", model: "fixture" }, extensions: [], tools: [], knowledge: [], skills: [], rules: [], runtime: { adapter: "langgraph", max_steps: 10 }, policies: { mutating_tools: "ask", external_side_effects: "ask" }, context_policy: {}, output_schema: {}, starter_prompts: [] } };
  const common = { workspace_id: history.workspace_id, thread_id: history.id, agent_version_id: history.agent_version_id };
  const runs = Array.from({ length: 15 }, (_, i) => {
    const createdAt = Date.parse(timestamp) + i * 60000;
    const waiting = pending && i === 14;
    return { ...common, id: "run_reading_" + i, status: waiting ? "waiting_for_input" : "completed",
      input: "Discuss chapter " + i, created_at: new Date(createdAt).toISOString(),
      completed_at: waiting ? null : new Date(createdAt + 1000).toISOString() };
  });
  const messages = runs.flatMap((run, i) => {
    const paragraphs = Array.from({ length: 8 }, (_, j) => `Chapter ${i}, paragraph ${j}. The reader can return to this exact passage.`);
    if (i === 2) paragraphs[1] += " [[cite:s1]]";
    return (i === 14 && pending ? [run.input] : [run.input, paragraphs.join("\n\n")]).map((text, j) => ({ ...common, created_at: run.created_at,
      id: `msg_reading_${i}_${j}`, role: j ? "assistant" : "user", run_id: run.id, status: "completed", sequence: i * 2 + j + 1, parts: [{ type: "text", text }] }));
  });
  const citation = { id: "ev_source", run_id: runs[2].id, timestamp, sequence: 1, type: "citation.created", payload: { citation_id: "s1", label: "Chapter guide", source: "Reader", locator: "https://example.com/chapter", snippet: "Chapter guide" } };
  const question = { id: "ev_question", run_id: runs[14].id, timestamp, sequence: 1, type: "input.required", payload: { input_id: "inp_chapter", question: "Which chapter next?", options: ["One", "Two"] } };
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== "GET") return route.abort();
    const json = (value: unknown) => route.fulfill({ json: value });
    if (path === "/v1/bootstrap") return json({ workspace: { id: history.workspace_id, name: "Studio", created_at: timestamp },
      agents: [agent], extensions: [], tools: [], knowledge_sources: [], threads: [history, other], runs: [] });
    if (path === "/v1/threads/" + history.id) return json({ thread: history, runs, messages, citation_events: [citation], input_events: pending ? [question] : [] });
    if (path === "/v1/threads/" + other.id) return json({ thread: other, runs: [], messages: [] });
    if (path.endsWith("/configuration")) return json({ ...common, thread_id: path.split("/")[3], revision: 1, active_skill_version_ids: [], manual_rule_version_ids: [], created_at: timestamp, updated_at: timestamp });
    if (path === "/v1/pending-requests") return json({ items: [], total: 0 });
    const run = runs.find(item => path === "/v1/runs/" + item.id);
    if (run) return json({ ...run, events: [citation, ...(pending ? [question] : [])].filter(event => event.run_id === run.id) });
    if (path.endsWith("/context")) return route.fulfill({ status: 404, json: {} });
    return json([]);
  });
}

async function switchThread(page: Page, thread: typeof history) {
  const row = page.getByRole("button", { name: thread.title, exact: true });
  if (!await row.isVisible()) await page.getByRole("button", { name: "Toggle sidebar" }).first().click();
  await row.click();
  await expect(page).toHaveURL(new RegExp("thread=" + thread.id));
}

async function readHistory(page: Page, pending = false) {
  await page.goto(url);
  const scroller = page.locator(".conversation-scroll");
  const passage = scroller.getByText("Chapter 7, paragraph 3.", { exact: false });
  await expect(passage).toBeAttached();
  const latest = pending ? page.locator('[data-question-id="inp_chapter"]') : scroller.getByText("Chapter 14, paragraph 7.", { exact: false });
  await expect(latest).toBeInViewport();
  const offset = () => passage.evaluate(node => node.getBoundingClientRect().top - node.closest(".conversation-scroll")!.getBoundingClientRect().top);
  const distance = await offset();
  const viewport = (await scroller.boundingBox())!;
  await page.mouse.move(viewport.x + 6, viewport.y + viewport.height / 2);
  await page.mouse.wheel(0, distance - viewport.height / 3);
  await expect(passage).toBeInViewport();
  if (!pending) await expect(page.getByRole("button", { name: "Back to latest" })).toBeVisible();
  return { passage, offset, saved: await offset() };
}

test("sidebar and reload restore the paragraph, and Back to latest clears the saved position", async ({ page }) => {
  await installConversations(page);
  const { passage, offset, saved } = await readHistory(page);
  await switchThread(page, other);
  await expect(passage).toHaveCount(0);
  await switchThread(page, history);
  await expect.poll(async () => Math.abs(await offset() - saved)).toBeLessThan(20);
  await page.reload();
  await expect.poll(async () => Math.abs(await offset() - saved)).toBeLessThan(20);
  await page.getByRole("button", { name: "Back to latest" }).click();
  const latest = page.getByText("Chapter 14, paragraph 7.", { exact: false });
  await expect(latest).toBeInViewport();
  await page.reload();
  await expect(latest).toBeInViewport();
  await expect(passage).not.toBeInViewport();
});

for (const [destination, params, selector] of [
  ["search result", "run=run_reading_1&speaker=user", '[data-run-id="run_reading_1"] .user-turn'],
  ["citation occurrence", "run=run_reading_2&speaker=assistant&cite=s1&occurrence=0", '[data-run-id="run_reading_2"] .markdown-content [data-citation-id="s1"]'],
  ["pending question", "run=run_reading_14&question=inp_chapter", '[data-question-id="inp_chapter"] .agent-question-prompt'],
]) {
  test(`an explicit ${destination} takes precedence over the saved paragraph`, async ({ page }) => {
    const pending = destination === "pending question";
    await installConversations(page, pending);
    const { passage, offset, saved } = await readHistory(page, pending);
    await switchThread(page, other);
    await switchThread(page, history);
    await expect.poll(async () => Math.abs(await offset() - saved)).toBeLessThan(20);
    await page.goto(url + "&" + params);
    await expect(page.locator(selector)).toBeFocused();
    await expect(page.locator(selector)).toBeInViewport();
    await expect(passage).not.toBeInViewport();
  });
}
