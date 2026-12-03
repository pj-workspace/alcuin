import { expect, test, type Page } from "@playwright/test";
import type { BootstrapPayload, ExecutionEvent } from "../../packages/contracts/src/index";

const threadId = "thr_recovery_fixture";
const runId = "run_recovery_fixture";
const question = "Summarize the synthetic handover.";
const partial = "The first observation is saved.";
const middle = " A second observation arrived offline.";
const suffix = " The review is complete.";
const timestamp = "2026-11-01T12:00:00Z";

function event(sequence: number, type: string, payload: Record<string, unknown>): ExecutionEvent {
  return { id: "evt_fixture_" + sequence, run_id: runId, sequence, type, payload, timestamp };
}

const initial = [event(1, "run.started", {}), event(2, "message.delta", { delta: partial })];
const missed = event(3, "message.delta", { delta: middle });
const ending = [event(4, "message.delta", { delta: suffix }), event(5, "run.completed", { status: "completed" })];

async function setup(page: Page, mobile: boolean, mode: "automatic" | "manual" | "history" | "hydrate" | "switch") {
  const writes: string[] = [];
  const streams: number[] = [];
  const wrongRunReads: string[] = [];
  let snapshots = 0;
  const historical = mode === "history" || mode === "hydrate";
  let accepted = historical;
  let threadReads = 0;
  let releaseSnapshot!: () => void;
  const snapshotGate = new Promise<void>(resolve => { releaseSnapshot = resolve; });
  let snapshotSettled = false;
  let available = false;
  let completed = false;
  const response = await page.request.get("http://localhost:8100/v1/bootstrap", { headers: { "X-Alcuin-Workspace": "ws_demo" } });
  expect(response.ok()).toBe(true);
  const data: BootstrapPayload = await response.json();
  const agent = data.agents.find(entry => entry.is_chat_default) ?? data.agents[0];
  const thread = () => ({
    id: threadId, workspace_id: "ws_demo", agent_id: agent.id, agent_version_id: agent.current_version_id,
    title: "Synthetic recovery conversation", title_status: "ready", context: {}, created_at: timestamp,
    updated_at: timestamp, last_message_sequence: historical ? 4 : accepted ? (completed ? 2 : 1) : 0,
  });
  const run = () => ({
    id: runId, workspace_id: "ws_demo", thread_id: threadId, agent_version_id: agent.current_version_id,
    status: historical ? "failed" : completed ? "completed" : "running", input: question,
    input_message_id: "msg_fixture_user", output_message_id: completed || historical ? "msg_fixture_assistant" : null,
    can_revise_question: true, created_at: timestamp, completed_at: completed || historical ? timestamp : null,
  });
  const laterId = "run_fixture_later";
  const later = () => ({ ...run(), id: laterId, status: "completed", input: "A later question",
    input_message_id: "msg_fixture_later_user", output_message_id: "msg_fixture_later_assistant",
    created_at: "2026-11-01T12:01:00Z" });
  const runs = () => historical ? [run(), later()] : accepted ? [run()] : [];
  const messages = () => (accepted ? [
    { id: "msg_fixture_user", sequence: 1, role: "user", status: "completed", text: question },
    ...(completed || historical ? [{ id: "msg_fixture_assistant", sequence: 2, role: "assistant",
      status: run().status, text: completed ? partial + middle + suffix : partial }] : []),
  ] : []).map(({ text, ...message }) => ({ ...message, workspace_id: "ws_demo", run_id: runId, thread_id: threadId,
    agent_version_id: agent.current_version_id, parts: [{ type: "text", text }], can_revise_question: true, created_at: timestamp }));
  const historyMessages = () => {
    const records = messages();
    if (!historical) return records;
    return [...records, ...records.map((message, i) => ({ ...message, id: "msg_fixture_later_" + message.role,
      run_id: laterId, created_at: later().created_at, sequence: i + 3, status: "completed",
      parts: [{ type: "text", text: i === 0 ? later().input : "A later reply." }] }))];
  };

  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), mobile ? "zh" : "en");
  await page.route("**/v1/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(3);
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: {
      "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "*",
    } });
    if (request.method() !== "GET") {
      writes.push(request.method() + " " + path);
      if (path === "/threads/" + threadId + "/runs" && request.method() === "POST" && !accepted) {
        accepted = true;
        return route.fulfill({ status: 202, json: run() });
      }
      return route.fulfill({ status: 409, json: { detail: "Unexpected write in synthetic fixture" } });
    }
    if (path === "/bootstrap") {
      return route.fulfill({ json: { ...data, threads: [thread()], runs: runs() } });
    }
    if (path === "/threads/" + threadId) {
      threadReads++;
      if (mode === "hydrate" && !available) return route.fulfill({ status: 503, json: { detail: "Temporarily unavailable" } });
      return route.fulfill({ json: { thread: thread(), runs: runs(), messages: historyMessages(), citation_events: [],
        failure_events: mode === "history" ? [event(3, "run.failed", { code: "provider_output_limit" })] : [] } });
    }
    if (path === "/threads/" + threadId + "/configuration") return route.fulfill({ json: {
      workspace_id: "ws_demo", thread_id: threadId, agent_version_id: agent.current_version_id,
      revision: 0, active_skill_version_ids: [], manual_rule_version_ids: [], created_at: timestamp, updated_at: timestamp,
    } });
    if (path === "/threads/" + threadId + "/messages") return route.fulfill({ json: historyMessages() });
    if (historical && path === "/runs/" + laterId) return route.fulfill({ json: { ...later(), events: [] } });
    if (path === "/runs/" + runId + "/events") {
      const cursor = Number(request.headers()["last-event-id"] ?? 0);
      streams.push(cursor);
      let events = initial;
      if (streams.length > 1) {
        if (!available || snapshots === 0) return route.fulfill({ status: 410, json: { detail: "Stream interrupted" } });
        completed = true;
        events = [missed, ...ending]; // Overlap at the durable cursor deliberately.
      }
      return route.fulfill({ contentType: "text/event-stream", body: events.map(e =>
        "id: " + e.sequence + "\nevent: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join("") });
    }
    if (path === "/runs/" + runId) {
      snapshots++;
      if (mode === "switch") {
        await snapshotGate;
        try {
          return await route.fulfill({ json: { ...run(), status: "completed", events: [...initial, missed, ...ending] } });
        } finally {
          snapshotSettled = true;
        }
      }
      if (mode === "manual" && !available) return route.fulfill({ status: 503, json: { detail: "Snapshot temporarily unavailable" } });
      const events = historical ? [...initial, event(3, "run.failed", { code: "provider_output_limit" })]
        : [...initial, missed, ...(completed ? ending : [])];
      return route.fulfill({ json: { ...run(), events } });
    }
    if (path.startsWith("/runs/") && !path.startsWith("/runs/" + runId + "/")) wrongRunReads.push(path);
    if (path.endsWith("/context") && path.startsWith("/runs/")) return route.fulfill({ status: 404, json: {} });
    if (/^\/(threads|runs|tasks)(\/|$)/.test(path)) return route.fulfill({ json: [] });
    return route.continue();
  });
  await page.goto("/studio?thread=" + threadId);
  return {
    input: page.getByRole("textbox", { name: mobile ? "消息输入" : "Message input", exact: true }),
    threadReads: () => threadReads, releaseSnapshot, snapshotSettled: () => snapshotSettled,
    writes, streams, wrongRunReads, snapshots: () => snapshots, restore: () => { available = true; },
  };
}

for (const mode of ["automatic", "manual"] as const) {
  test(mode + " reconnect recovers the same run and preserves unsent text", async ({ page, isMobile }) => {
    test.setTimeout(60_000);
    const fixture = await setup(page, isMobile, mode);
    await fixture.input.fill(question);
    await fixture.input.press("Enter");
    const turn = page.locator('.conversation-turn[data-run-id="' + runId + '"]');
    const answer = turn.locator(".assistant-output .markdown-content");
    await expect(answer).toContainText(partial);
    const draft = "Follow-up awaiting review.";
    await fixture.input.fill(draft);
    await expect(page.getByText(isMobile ? "正在重新连接…" : "Reconnecting…", { exact: false }).first()).toBeVisible();
    const reconnect = page.getByRole("button", { name: isMobile ? "重新连接" : "Reconnect", exact: true });
    if (mode === "manual") {
      await expect(page.getByText(isMobile ? "实时更新已断开" : "Live updates disconnected", { exact: false }).first()).toBeVisible({ timeout: 30_000 });
      await expect(reconnect).toBeVisible();
      await expect(answer).toHaveText(partial);
      await expect(fixture.input).toHaveValue(draft);
      await page.screenshot({ path: test.info().outputPath("reconnect.png"), animations: "disabled", scale: "css" });
      const previousSnapshots = fixture.snapshots();
      fixture.restore();
      await reconnect.click();
      await expect.poll(fixture.snapshots).toBeGreaterThan(previousSnapshots);
    } else {
      fixture.restore();
    }
    await expect(answer).toHaveText(partial + middle + suffix, { timeout: 20_000 });
    await expect(reconnect).toHaveCount(0);
    await expect(fixture.input).toHaveValue(draft);
    await expect(page.locator(".conversation-turn")).toHaveCount(1);
    expect(fixture.snapshots()).toBeGreaterThan(0);
    expect(fixture.streams.at(-1)).toBe(3);
    expect(fixture.writes).toEqual(["POST /threads/" + threadId + "/runs"]);
    expect(fixture.wrongRunReads).toEqual([]);
  });
}

test("a hydrated failed reply retains partial text and stages the original question for editing", async ({ page, isMobile }) => {
  const fixture = await setup(page, isMobile, "history");
  const turn = page.locator('.conversation-turn[data-run-id="' + runId + '"]');
  await expect(turn.locator(".assistant-output .markdown-content")).toHaveText(partial);
  const receipt = turn.locator(".run-failure-receipt");
  await expect(receipt).toContainText(isMobile ? "回复未完成" : "Reply incomplete");
  await expect(receipt).toContainText(isMobile ? "回复已达到长度上限。" : "The reply reached its length limit.");
  await receipt.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("interrupted-reply.png"), animations: "disabled", scale: "css" });
  await receipt.getByRole("button", { name: isMobile ? "改问后重试" : "Revise and retry", exact: true }).click();
  await expect(fixture.input).toHaveValue(question);
  await expect(page.getByRole("group", { name: isMobile ? "正在改问" : "Revising a question" })).toBeVisible();
  await expect(turn.locator(".assistant-output .markdown-content")).toHaveText(partial);
  expect(fixture.writes).toEqual([]);
  expect(fixture.streams).toEqual([]);
});

test("opening a temporarily unavailable thread preserves the draft and retries its history", async ({ page, isMobile }) => {
  const fixture = await setup(page, isMobile, "hydrate");
  await expect(page.getByText(isMobile ? "暂时无法打开对话" : /Couldn[’']t open this conversation/)).toBeVisible();
  const reload = page.getByRole("button", { name: isMobile ? "重新加载" : "Try again", exact: true });
  const draft = "Keep this draft while the conversation is unavailable.";
  await fixture.input.fill(draft);
  await fixture.input.press("Enter");
  await expect(fixture.input).toHaveValue(draft);
  await expect(reload).toBeVisible();
  const previousReads = fixture.threadReads();
  fixture.restore();
  await reload.click();
  await expect.poll(fixture.threadReads).toBeGreaterThan(previousReads);
  await expect(page.locator('.conversation-turn[data-run-id="' + runId + '"] .assistant-output')).toContainText(partial);
  await expect(page.locator(".run-failure-receipt")).toContainText(isMobile ? "部分回复" : "the part of the reply");
  await expect(reload).toBeHidden();
  await expect(fixture.input).toHaveValue(draft);
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === threadId);
  expect(fixture.writes).toEqual([]);
});

test("a delayed recovery response cannot populate a different conversation", async ({ page, isMobile }) => {
  const fixture = await setup(page, isMobile, "switch");
  try {
    await fixture.input.fill(question);
    await fixture.input.press("Enter");
    await expect(page.locator(".assistant-output")).toContainText(partial);
    await expect.poll(fixture.snapshots).toBeGreaterThan(0);
    if (isMobile) await page.getByRole("button", { name: "切换侧栏", exact: true }).first().click();
    await page.getByRole("button", { name: isMobile ? "新建对话" : "Start new chat", exact: true }).click();
    await expect(page).toHaveURL(url => url.searchParams.get("thread") === "new");
    const draft = "A separate conversation draft.";
    await fixture.input.fill(draft);
    fixture.releaseSnapshot();
    await expect.poll(fixture.snapshotSettled).toBe(true);
    await expect(page.locator(".conversation-turn")).toHaveCount(0);
    await expect(page.getByText(middle.trim(), { exact: false })).toBeHidden();
    await expect(fixture.input).toHaveValue(draft);
    expect(fixture.writes).toEqual(["POST /threads/" + threadId + "/runs"]);
  } finally {
    fixture.releaseSnapshot();
  }
});
