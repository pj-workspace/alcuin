import { randomUUID } from "node:crypto";
import { expect, test, type Locator } from "@playwright/test";
import type { ExecutionEvent, Run, Thread } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

test("keeps source 1 scoped to its reply when adding evidence from a comparison", async ({ page, request, isMobile }, info) => {
  test.setTimeout(90_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const activate = (control: Locator) => isMobile ? control.tap() : control.click();
  const agent = await request.post(api + "/studio/chat-agent", { headers });
  expect(agent.ok()).toBe(true);
  const created = await request.post(api + "/threads", { headers, data: {
    agent_id: (await agent.json()).id, title: label("Compare web sources", "对比网页来源"),
  } });
  expect(created.ok()).toBe(true);
  const thread: Thread = await created.json();
  expect(thread.workspace_id).toBe("ws_demo");
  const runsUrl = api + "/threads/" + thread.id + "/runs";

  async function seed(input: string, query: string, title: string, revises?: string) {
    const accepted = await request.post(runsUrl, { headers, data: {
      input, web_query: query, revises_run_id: revises,
    } });
    expect(accepted.status()).toBe(202);
    const run: Run = await accepted.json();
    expect(run).toMatchObject({ workspace_id: thread.workspace_id, thread_id: thread.id });
    const read = async () => {
      const result = await request.get(api + "/runs/" + run.id, { headers });
      expect(result.ok()).toBe(true);
      return result.json() as Promise<Run & { events: ExecutionEvent[] }>;
    };
    await expect.poll(async () => (await read()).status, { timeout: 30_000 }).toBe("completed");
    const citations = (await read()).events.filter(event => event.type === "citation.created");
    expect(citations).toHaveLength(1);
    expect(citations[0]).toMatchObject({ run_id: run.id, payload: { label: title } });
    return citations[0];
  }
  const query = "City Archives Saturday CA-" + randomUUID().slice(0, 8).toUpperCase();
  const original = await seed(label("When does the archive open?", "档案馆几点开放？"), query, "City Archives visiting hours");
  const revised = await seed(label("What does Alcuin offer?", "Alcuin 有哪些功能？"), "Alcuin agent platform", "Alcuin agent platform", original.run_id);
  expect(revised.id).not.toBe(original.id);
  expect(revised.run_id).not.toBe(original.run_id);

  const posts: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(req.url())) posts.push(req.url());
  });
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  await page.goto("/studio?thread=" + thread.id);
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  const draft = label("Quote the original bulletin.", "请摘录原公告。");
  await editor.fill(draft);
  const name = label("Compare replies", "对比回答");
  const turn = page.locator(`.conversation-turn[data-run-id="${revised.run_id}"]`);
  await activate(turn.getByRole("button", { name, exact: true }));
  const comparison = page.getByRole("dialog", { name, exact: true });
  const evidence = page.getByRole("dialog").and(page.locator(".citation-preview"));
  async function inspect(panel: string, source: ExecutionEvent) {
    const marker = comparison.getByRole("region", { name: panel, exact: true }).locator(".citation-inline").first();
    await expect(marker.locator(".citation-reference-number")).toHaveText("1");
    await expect(marker).toHaveAttribute("data-citation-event", source.id);
    await activate(marker);
    await expect(evidence).toContainText(source.payload.label);
    await expect(evidence.locator(".citation-excerpt")).toHaveText(source.payload.snippet);
  }
  await inspect(label("New reply", "新回答"), revised);
  await page.keyboard.press("Escape");
  await expect(evidence).toBeHidden();
  await expect(comparison).toBeVisible();
  const originalName = label("Original reply", "原回答");
  if (isMobile) await activate(comparison.getByRole("tab", { name: originalName }));
  await inspect(originalName, original);
  await page.screenshot({ path: info.outputPath("original-evidence.png"), animations: "disabled", scale: "css" });
  await activate(evidence.getByRole("button", { name: label("Add to question", "加入提问") }));
  await expect(comparison).toBeHidden();
  await expect(evidence).toBeHidden();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(draft);
  const review = page.getByRole("button", { name: label("Review question sources", "查看提问来源") });
  await expect(review).toContainText(original.payload.label);
  await expect(review).not.toContainText(revised.payload.label);
  await page.screenshot({ path: info.outputPath("draft-with-source.png"), animations: "disabled", scale: "css" });
  expect(posts).toEqual([]);

  const receipt = page.waitForResponse(r => r.url() === runsUrl && r.request().method() === "POST");
  await activate(page.getByRole("button", { name: label("Send message", "发送消息"), exact: true }));
  const accepted = await receipt;
  expect(accepted.status()).toBe(202);
  expect(posts).toEqual([runsUrl]);
  expect(await accepted.request().headerValue("X-Alcuin-Workspace")).toBe(thread.workspace_id);
  expect(accepted.request().postDataJSON()).toMatchObject({
    input: draft, citation_references: [{ run_id: original.run_id, event_id: original.id }],
  });
});
