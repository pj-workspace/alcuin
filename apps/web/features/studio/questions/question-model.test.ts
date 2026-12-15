import assert from "node:assert/strict";
import test from "node:test";
import type { ExecutionEvent } from "@alcuin/contracts";
import type { ConversationTurn } from "../thread-session-reducer.ts";
import { earlierReplyOptions } from "./earlier-reply-options.ts";
import { createReplyRangeFinder } from "../reply-text-search.ts";
import { searchEarlierReplies } from "./earlier-reply-search.ts";
import { questionRecords } from "./question-model.ts";

const required: ExecutionEvent = { id: "ev1", run_id: "run1", sequence: 2, timestamp: "2026-09-22T00:00:00Z", type: "input.required", payload: { input_id: "inp1", question: "Audience?", options: ["Engineering", "Management"] } };
const answered: ExecutionEvent = { ...required, id: "ev2", sequence: 3, type: "input.answered", payload: { input_id: "inp1", answer: "Engineering", skip: false } };
test("only a waiting Run offers an answer; replayed frames do not duplicate questions", () => {
  assert.equal(questionRecords([required, required], "waiting_for_input").length, 1);
  assert.equal(questionRecords([required], "waiting_for_input")[0].state, "pending");
  for (const status of ["failed", "completed", "cancelled", "cancel_requested", "running"] as const) assert.equal(questionRecords([required], status)[0].state, "closed");
});
test("ordered records preserve answers and explicit skipping on refresh", () => {
  assert.equal(questionRecords([answered, required], "completed")[0].answer, "Engineering");
  assert.equal(questionRecords([required, { ...answered, payload: { ...answered.payload, skip: true, answer: "" } }], "running")[0].state, "skipped");
  assert.deepEqual(questionRecords([answered], "completed"), []);
});

test("only an answered chat question with the server flag loads the saved reply passage", () => {
  const saved = { ...answered, payload: { ...answered.payload, has_reply_reference: true } };
  assert.equal(questionRecords([saved, required], "completed")[0].hasReplyReference, true);
  for (const payload of [{ skip: true }, { has_reply_reference: "true" }, { has_reply_reference: undefined }]) {
    assert.equal(questionRecords([required, { ...saved, payload: { ...saved.payload, ...payload } }], "running")[0].hasReplyReference, false);
  }
  const task = { ...required, payload: { ...required.payload, task_id: "task" } };
  assert.equal(questionRecords([task, saved], "completed")[0].hasReplyReference, false);
});

test("answer options include only previously saved regular replies in reverse order", () => {
  const turn = (id: string, overrides: Partial<ConversationTurn> = {}): ConversationTurn => ({
    id, runId: id, input: "Question", assistantText: "Answer", events: [], attachments: [],
    createdAt: "", status: "completed", optimistic: false, hasSavedReply: true, ...overrides,
  });
  const taskStep = { task_id: "t", step_id: "s", ordinal: 1, title: "Step" };
  const turns = [
    turn("first"),
    turn("task", { taskStep }),
    turn("internal", { inputOrigin: "task_instruction" }),
    turn("embedded", { inputOrigin: "embed" }),
    turn("tool", { inputOrigin: "requested_tool" }),
    turn("direct", { events: [{ id: "e", run_id: "direct", sequence: 1, type: "run.started", timestamp: "",
      payload: { invocation: "requested_tool" } }] }),
    turn("cancelled", { status: "cancelled" }),
    turn("failed", { status: "failed" }),
    turn("optimistic", { optimistic: true }),
    turn("empty", { assistantText: "  " }),
    turn("unsaved", { hasSavedReply: false }),
    turn("pending", { status: "waiting_for_input" }),
    turn("recent", {
      hasSavedReply: undefined,
      events: [{ id: "e", run_id: "recent", sequence: 1, type: "run.completed", timestamp: "", payload: { output_message_id: "m" } }],
    }),
    turn("here", { status: "waiting_for_input" }),
    turn("later"),
  ];

  assert.deepEqual(earlierReplyOptions(turns, "here").map(item => item.runId), ["recent", "first"]);
  assert.deepEqual(earlierReplyOptions(turns, "missing"), []);
  assert.deepEqual(earlierReplyOptions(turns, "first"), []);
  assert.deepEqual(earlierReplyOptions(turns, "task"), []);
  assert.equal(turns[0].runId, "first");
});

function savedReply(runId: string, input: string, assistantText: string) {
  return { id: runId, runId, input, assistantText, events: [], attachments: [],
    createdAt: "", status: "completed" as const, optimistic: false, hasSavedReply: true };
}

test("reply search preserves turn order and selects each occurrence in saved code points", () => {
  const prefix = "🌱\r\n" + "开头".repeat(2500) + " ";
  const recent = savedReply("recent", "版本 v1.0?", prefix + "**V1.0**，稍后再用 `v1.0`。");
  const older = savedReply("older", "Earlier", "v1x0, v1.0");
  const matches = searchEarlierReplies([recent, older], " v1.0 ", true);
  assert.deepEqual(matches.map(item => item.reply.runId), ["recent", "recent", "older"]);
  assert.deepEqual(matches.map(item => item.preview.match), ["V1.0", "v1.0", "v1.0"]);
  assert.equal(matches[0].prompt.match, "v1.0");
  assert.ok(matches[0].preview.before.length < 40);
  const start = [...prefix].length + 2;
  assert.deepEqual(matches[0].range, { start, end: start + 4 });
  assert.equal(matches[1].range?.start, [...(prefix + "**V1.0**，稍后再用 `")].length);
  assert.deepEqual(matches[2].range, { start: 6, end: 10 });
});

test("a question-only hit has one contextual prompt and no proposed source range", () => {
  const reply = savedReply("a", "问题".repeat(300) + "🔍 查询 查询", "这是**答复**。");
  const matches = searchEarlierReplies([reply], "🔍 查询", true);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].prompt.match, "🔍 查询");
  assert.equal(matches[0].preview.after, "这是答复。");
  assert.equal(matches[0].range, undefined);
  assert.deepEqual(searchEarlierReplies([reply], "  ", false), []);
  assert.deepEqual(searchEarlierReplies([reply], "missing", false), []);
});

test("search balances crossed delimiters and retains original whitespace and emoji offsets", () => {
  const reply = savedReply("a", "示例", "😀 快速**部署**，**简单**配置\r\n🔎 `a+b?`");
  for (const [query, expected] of [["快速部署", "快速**部署**"], ["简单配置", "**简单**配置"],
    ["配置 🔎", "配置\r\n🔎"], ["🔎 a+b?", "🔎 `a+b?`"], ["a+b?", "a+b?"]]) {
    const [{ range, preview }] = searchEarlierReplies([reply], query, true);
    assert.equal(preview.match, query);
    assert.ok(range);
    assert.equal([...reply.assistantText].slice(range.start, range.end).join(""), expected);
  }
});

test("search excludes citation IDs, link destinations and code fence metadata, retaining literal code", () => {
  const reply = savedReply("a", "test", "正文[[cite:secret]] [标签](https://secret.invalid) https://secret.invalid\r\n\r\n" +
    "```secret\r\n[[cite:demo]]\r\n```");
  assert.deepEqual(searchEarlierReplies([reply], "secret", false), []);
  const [label] = searchEarlierReplies([reply], "标签", true);
  assert.doesNotMatch(JSON.stringify(label.preview), /secret|https/);
  const [code] = searchEarlierReplies([reply], "[[cite:demo]]", false);
  assert.ok(code.range);
  assert.equal([...reply.assistantText].slice(code.range.start, code.range.end).join(""), "[[cite:demo]]");
});

test("the picker and the earlier reply list find identical saved ranges across repeated searches", () => {
  const reply = savedReply("r", "", "🙂\r\n速度**提升**[[cite:secret]]，速度提升，速度`提升`。");
  const find = createReplyRangeFinder(reply.assistantText);
  for (const query of ["secret", "速度提升", "🙂", "", "提升", "速度提升"]) {
    const expected = searchEarlierReplies([reply], query, true).map(match => match.range);
    assert.deepEqual(find(query), expected);
  }
  assert.equal(find("速度提升").length, 3);
});

test("limiting search results preserves natural order even within a single long reply", () => {
  const replies = [savedReply("r1", "目标", "答复"), savedReply("r2", "", "目标".repeat(5000))];
  assert.deepEqual(searchEarlierReplies(replies, "目标", true, 0), []);
  assert.deepEqual(searchEarlierReplies(replies, "目标", true, 3).map(hit => hit.range),
    [undefined, { start: 0, end: 2 }, { start: 2, end: 4 }]);
});

test("two mentions in different sentences retain just the context of the chosen mention", () => {
  const reply = savedReply("r", "日程", "先确认日程。早上到钟楼西门。\n\n下午到钟楼东门。闭市后集合。");
  const rows = searchEarlierReplies([reply], "钟楼", true);
  assert.deepEqual(rows.map(({ preview: { before, match, after } }) => before + match + after),
    ["早上到钟楼西门。", "下午到钟楼东门。"]);
  const west = searchEarlierReplies([reply], "西门", true)[0].range;
  assert.ok(west);
  assert.equal([...reply.assistantText].slice(west.start, west.end).join(""), "西门");
});
