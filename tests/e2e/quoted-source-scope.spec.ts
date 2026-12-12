import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Run, Thread, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

test("traces a quoted reply across chats without offering to add its web source to the other chat", async ({ page, request }) => {
  test.setTimeout(90_000);
  const agent = await request.post(api + "/studio/chat-agent", { headers });
  expect(agent.ok()).toBe(true);
  const agentId = (await agent.json()).id;
  async function createChat(title: string) {
    const response = await request.post(api + "/threads", { headers, data: { agent_id: agentId, title } });
    expect(response.ok()).toBe(true);
    const thread: Thread = await response.json();
    expect(thread.workspace_id).toBe("ws_demo");
    return thread.id;
  }
  async function run(threadId: string, data: Record<string, unknown>) {
    const response = await request.post(api + "/threads/" + threadId + "/runs", { headers, data });
    expect(response.status()).toBe(202);
    const accepted: Run = await response.json();
    await expect.poll(async () => {
      const read = await request.get(api + "/runs/" + accepted.id, { headers });
      expect(read.ok()).toBe(true);
      return (await read.json()).status;
    }, { timeout: 30_000 }).toBe("completed");
    return accepted.id;
  }

  const original = await createChat("Archive hours");
  const question = "When does the archive open on Saturday?";
  const sourceRun = await run(original, {
    input: question, web_query: "City Archives Saturday CA-" + randomUUID().slice(0, 8).toUpperCase(),
  });
  const read = await request.get(api + "/threads/" + original, { headers });
  expect(read.ok()).toBe(true);
  const messages: ThreadMessage[] = (await read.json()).messages;
  const answer = messages.find(message => message.run_id === sourceRun && message.role === "assistant");
  const excerpt = answer?.parts.flatMap(part => part.type === "text" ? [part.text] : []).join("") ?? "";
  expect(excerpt).toContain("[[cite:s1]]");

  const other = await createChat("Plan a visit");
  expect(other).not.toBe(original);
  const pointer = { thread_id: original, run_id: sourceRun, role: "assistant", start: 0, end: [...excerpt].length };
  const followup = await run(other, { input: "Can I visit on Saturday?", message_references: [pointer] });
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=" + other);
  await page.locator(`.conversation-turn[data-run-id="${followup}"] .agent-turn .citation-inline`).click();
  const parent = page.locator("dialog.citation-preview");
  const sources = parent.getByRole("group", { name: "Cited in this passage", exact: true });
  const source = sources.getByRole("button", { name: /City Archives visiting hours/ });
  await expect(source).toBeVisible();
  await expect(parent.getByRole("button", { name: "Ask about this excerpt", exact: true })).toHaveCount(0);
  await source.click();
  const origin = page.locator("dialog.citation-origin-dialog");
  await expect(origin.locator(".citation-origin-question dd")).toHaveText(question);
  await expect(origin).toContainText("City Archives visiting hours");
  await expect(origin.getByRole("link", { name: "Open original" })).toHaveAttribute("href", "https://archive.example.org/visiting-hours");
  await expect(origin.getByRole("button", { name: "Add to question" })).toHaveCount(0);
  await origin.getByRole("button", { name: "Go back" }).click();
  await expect(origin).toBeHidden();
  await expect(source).toBeFocused();
  await parent.getByRole("link", { name: "Open original message" }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === original &&
    url.searchParams.get("run") === sourceRun && url.searchParams.get("speaker") === "assistant" &&
    url.searchParams.get("start") === "0" && url.searchParams.get("end") === String(pointer.end));
});
