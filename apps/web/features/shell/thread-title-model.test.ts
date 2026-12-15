import assert from "node:assert/strict";
import test from "node:test";
import type { Thread } from "@alcuin/contracts";
import { groupChatHistory, mergeThreadTitle, threadTitleStatus, threadTitleText, threadTitleWatchAction } from "./thread-title-model.ts";

const thread = { id: "thr_1", workspace_id: "ws_1", agent_id: "agt_1", agent_version_id: "agv_1", title: "Working session", title_status: "pending", context: {}, created_at: "2026-09-12T00:00:00Z" } satisfies Thread;

test("legacy placeholders localize while explicit user titles stay intact", () => {
  assert.equal(threadTitleText(thread, "zh"), "新会话");
  assert.equal(threadTitleText(thread, "zh", "周末计划"), "周末计划");
  assert.equal(threadTitleText({ ...thread, display_title: "原有对话" }, "zh", "周末计划"), "原有对话");
  assert.equal(threadTitleText({ title: "Saved", title_status: "ready" }, "en", "Local plan"), "Saved");
  assert.equal(threadTitleText({ title: "New agent thread" }, "en"), "New thread");
  assert.equal(threadTitleStatus({ title: "Working session", title_status: "ready" }), "ready");
  assert.equal(threadTitleText({ title: "Working session", title_status: "ready" }, "zh"), "Working session");
  assert.equal(threadTitleText({ ...thread, title_status: "generating" }, "zh"), "正在命名会话…");
});

test("late or cross-scope naming cannot overwrite a newer title or other Thread data", () => {
  const ready: Thread = { ...thread, title: "User-selected title", title_status: "ready", updated_at: "2026-09-12T00:00:03Z", context: { selected: true } };
  assert.equal(mergeThreadTitle(ready, { ...ready, id: "thr_2", title: "Wrong thread" }), ready);
  assert.equal(mergeThreadTitle(ready, { ...ready, workspace_id: "ws_2", title: "Wrong workspace" }), ready);
  assert.equal(mergeThreadTitle(ready, { ...ready, updated_at: "2026-09-12T00:00:02Z", title: "Stale title" }), ready);
  assert.equal(mergeThreadTitle(ready, { ...thread, updated_at: "2026-09-12T00:00:04Z" }), ready);
  const merged = mergeThreadTitle(thread, ready);
  assert.equal(merged.title, ready.title);
  assert.equal(merged.context, thread.context);
  const refreshed = mergeThreadTitle(ready, { ...ready, updated_at: "2026-09-12T00:00:05Z" });
  assert.equal(refreshed.updated_at, "2026-09-12T00:00:05Z");
  assert.equal(mergeThreadTitle(refreshed, { ...ready, title: "Outdated model title", updated_at: "2026-09-12T00:00:04Z" }), refreshed);
});

test("a crashed title lease is reclaimed after 32 seconds with time left to observe completion", () => {
  const watch = { status: "generating" as const, attempts: 24, elapsedMs: 21_450, recovered: false };
  assert.equal(threadTitleWatchAction(watch), "read");
  assert.equal(threadTitleWatchAction({ ...watch, elapsedMs: 31_999 }), "read");
  assert.equal(threadTitleWatchAction({ ...watch, elapsedMs: 32_000 }), "ensure");
  assert.equal(threadTitleWatchAction({ ...watch, elapsedMs: 32_001, recovered: true }), "read");
  assert.equal(threadTitleWatchAction({ ...watch, elapsedMs: 44_000, recovered: true }), "read");
  assert.equal(threadTitleWatchAction({ ...watch, status: "ready", elapsedMs: 44_000, recovered: true }), "stop");
  assert.equal(threadTitleWatchAction({ ...watch, elapsedMs: 54_999, recovered: true }), "read");
  assert.equal(threadTitleWatchAction({ ...watch, elapsedMs: 55_000, recovered: true }), "stop");
  assert.equal(threadTitleWatchAction({ ...watch, status: "pending", attempts: 4, elapsedMs: 1950 }), "stop");
});

test("a readable history label survives naming polls and gives way to the saved title", () => {
  const pending = { ...thread, display_title: "回顾发布计划" };
  assert.equal(threadTitleText(pending, "zh"), "回顾发布计划");
  const generating = mergeThreadTitle(pending, { ...thread, title_status: "generating" });
  assert.equal(threadTitleText(generating, "zh"), "回顾发布计划");
  const ready = mergeThreadTitle(generating, { ...thread, title_status: "ready", title: "周五发布交接" });
  assert.equal(threadTitleText(ready, "zh"), "周五发布交接");
  assert.equal(ready.display_title, undefined);
  assert.equal(mergeThreadTitle(ready, pending), ready);
});

test("history uses local calendar days, honors updated activity, and preserves the order within groups", () => {
  const day = (ordinal: number) => new Date(2026, 0, ordinal, 23, 50).toISOString();
  const at = (id: string, ordinal: number) => ({ ...thread, id, created_at: day(ordinal) });
  const rows = [at("old", 1), at("a", 8), { ...at("b", 1), updated_at: day(8) }, at("c", 2)];
  assert.deepEqual(groupChatHistory(rows, new Date(2026, 0, 8, 14)).map(group => [
    group.period, group.threads.map(item => item.id),
  ]), [["today", ["a", "b"]], ["week", ["c"]], ["earlier", ["old"]]]);
});

test("a new branch uses its source title until it has a title of its own", () => {
  const branch = { ...thread, branch_origin: { thread_id: "parent", run_id: "run", message_id: "msg", thread_title: "Night shift" } };
  assert.equal(threadTitleText(branch, "zh"), "从「Night shift」另开的对话");
  assert.equal(threadTitleText({ ...branch, title_status: "ready", title: "Another approach" }, "en"), "Another approach");
  assert.equal(threadTitleText({ ...branch, branch_origin: { ...branch.branch_origin, thread_title: null } }, "en"), "Branched conversation");
});
