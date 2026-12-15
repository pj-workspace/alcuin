import assert from "node:assert/strict";
import test from "node:test";
import type { ExecutionEvent } from "@alcuin/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";

import { answerEntries, answerPosition, answerTitle, createAnswerHistorySelector, loadedAnswerSource, matchesAnswerSnapshot, matchesUpdate } from "../questions/answer-history.ts";
import { answerChangeForReply, answerInContext, answerUpdatePointers, latestAnswerUpdate } from "../questions/answer-update-model.ts";
import { optimisticTurn } from "../thread-session-reducer.ts";
import { quotedSources, verifiedQuoteMarkers } from "./quoted-sources.ts";
import { citationPageLabel, collectCitationSources, createCitationSourceSelector, receiptSource, remarkCitationMarkers, resolveCitationSource, safeSourceUrl, savedAnswer, scopeAnswerEvidence, type CitationMarkdownNode } from "./citation-model.ts";

test("web evidence identifies the original site while knowledge keeps its collection name", () => {
  const [web, knowledge] = collectCitationSources([
    citation(1, { locator: "https://docs.python.org/3/library/asyncio.html", source: "google cse" }),
    citation(2, { locator: "knowledge://manual/1", source: "Team manual", metadata: { kind: "knowledge", source_uri: "https://wiki.example/guide" } }),
  ]);
  assert.equal(web.publisher, "docs.python.org");
  assert.equal(web.title, "docs.python.org");
  assert.equal(knowledge.publisher, "Team manual");
});

function citation(sequence: number, payload: Record<string, unknown>): ExecutionEvent {
  return { id: `event-${sequence}`, type: "citation.created", run_id: "run-sources", sequence, timestamp: "2026-09-08T08:00:00Z", payload } as ExecutionEvent;
}

test("a quoted source requires an exact verified range, including Unicode and literal lookalikes", () => {
  const prefix = "📖 `[[cite:s1]]` ";
  const excerpt = prefix + "[[cite:s1]]";
  const pointer = { thread_id: "a", run_id: "run-sources", role: "assistant" as const, start: 8, end: 8 + [...excerpt].length };
  const marker = { start: [...prefix].length, end: [...excerpt].length, citation_id: "s1" };
  const context = {
    reference: { ...pointer, type: "message_reference" as const, created_at: "", thread_title: "A", excerpt },
    before: "", after: "", has_earlier: true, has_later: false, citation_markers: [marker],
  };
  assert.deepEqual(verifiedQuoteMarkers(pointer, excerpt, context), [marker]);
  assert.equal(verifiedQuoteMarkers({ ...pointer, thread_id: "b" }, excerpt, context), null);
  assert.equal(verifiedQuoteMarkers({ ...pointer, run_id: "other" }, excerpt, context), null);
  assert.equal(verifiedQuoteMarkers({ ...pointer, role: "user" }, excerpt, context), null);
  assert.equal(verifiedQuoteMarkers(pointer, excerpt.replace("📖", "书"), context), null);
  for (const markers of [undefined, [marker, marker], [{ ...marker, start: prefix.length }], [{ ...marker, citation_id: "s2" }]]) {
    assert.equal(verifiedQuoteMarkers(pointer, excerpt, { ...context, citation_markers: markers }), null);
  }
  const source = citation(1, { citation_id: "s1", locator: "https://archive.example" });
  const trace = quotedSources(excerpt, [marker], pointer.run_id, [source]);
  assert.equal(trace.links.size, 1);
  assert.equal(trace.links.get(prefix.length)?.eventId, source.id);
  assert.ok(trace.markdown.startsWith(prefix));
});

test("quoted evidence uses only cited sources in the original run, never competing IDs or human answers", () => {
  const marker = { start: 0, end: 11, citation_id: "s1" };
  const first = citation(1, { citation_id: "s1", locator: "https://archive.example/" });
  const second = citation(2, { citation_id: "s1", locator: "https://library.example/" });
  const unrelated = citation(3, { citation_id: "s2", locator: "https://another.example/" });
  const other = { ...second, run_id: "other-run" };
  const single = (events: ExecutionEvent[]) => quotedSources("[[cite:s1]]", [marker], first.run_id, events);
  const trace = quotedSources("[[cite:s1]] [[cite:s1]]", [marker, { ...marker, start: 12, end: 23 }], first.run_id,
    [first, unrelated, other]);
  assert.deepEqual(trace.sources.map(row => row.eventId), [first.id]);
  assert.equal(trace.links.size, 2);
  for (const items of [[first, second], [unrelated, other], [citation(4, { citation_id: "s1", locator: "answer://a/b/c" })]]) {
    assert.equal(single(items).sources.length, 0);
    assert.equal(single(items).missing, true);
  }
});

test("citation projection retains source identity while unrelated stream events grow", () => {
  const select = createCitationSourceSelector();
  const source = citation(1, { citation_id: "s1", label: "Source", locator: "https://example.com" });
  const initial = select([source]);
  const reasoning: ExecutionEvent = { ...source, id: "reasoning", sequence: 2, type: "reasoning.delta", payload: { delta: "Thinking" } };
  const message: ExecutionEvent = { ...reasoning, id: "message", sequence: 3, type: "message.delta", payload: { delta: "Answer" } };
  assert.equal(select([source, reasoning]), initial);
  assert.equal(select([source, reasoning, message], []), initial);
  assert.equal(select([source, reasoning, message])[0], initial[0]);
});

test("late citation metadata and event replacements invalidate the projection without mutating prior sources", () => {
  const select = createCitationSourceSelector();
  const first = citation(1, { citation_id: "s1", label: "Original", locator: "https://example.com" });
  const initial = select([first]);
  const corrected = { ...first, payload: { ...first.payload, label: "Corrected" } };
  const correction = select([corrected]);
  assert.equal(correction[0].title, "Corrected");
  assert.equal(initial[0].title, "Original");
  const history = citation(2, { citation_id: "s2", label: "History", locator: "https://example.com/history" });
  const enriched = select([corrected], [history]);
  assert.deepEqual(enriched, collectCitationSources([corrected, history]));
  assert.equal(resolveCitationSource("#alcuin-citation-s2", enriched)?.title, "History");
  assert.equal(select([corrected], [history]), enriched);
  assert.equal(select([corrected]).length, 1, "history from an earlier Run must be removable");
  const nextRun = { ...first, run_id: "another-run", payload: { ...first.payload, locator: "https://example.com/next" } };
  assert.equal(select([nextRun])[0].locator, "https://example.com/next");
  assert.deepEqual(select([]), []);
});

test("sources replay in persisted order with stable numbers, URL deduplication and explicit ID aliases", () => {
  const first = citation(3, { citation_id: "s1", label: "Official source", locator: "https://EXAMPLE.com/report#section", snippet: "The actual source text." });
  const duplicate = citation(8, { citation_id: "s3", label: "Duplicate search result", locator: "https://example.com/report#other" });
  const second = citation(5, { citation_id: "s2", label: "Another report", locator: "https://example.com/report?edition=2" });
  const sources = collectCitationSources([duplicate, second, first, first]);
  assert.equal(sources.length, 2);
  assert.deepEqual(sources.map((source) => source.number), [1, 2]);
  assert.deepEqual(sources[0].ids, ["s1", "s3"]);
  assert.equal(sources[0].snippet, "The actual source text.");
  assert.equal(resolveCitationSource("https://example.com/report#different", sources), sources[0]);
  assert.equal(resolveCitationSource("#alcuin-citation-s3", sources), sources[0]);
  assert.equal(resolveCitationSource("alcuin-citation:s2", sources), sources[1]);
});

test("distinct knowledge passages retain separate evidence and their original chunk location", () => {
  const sources = collectCitationSources([0, 1].map((chunk) => citation(chunk + 1, {
    citation_id: `s${chunk + 1}`,
    locator: `knowledge://knowledge-a/document-a#chunk-${chunk}`,
    label: "Handbook",
    snippet: `Passage ${chunk}`,
    metadata: { kind: "knowledge", source_id: "knowledge-a", document_id: "document-a", chunk_index: chunk, page_number: chunk + 3, source_uri: "https://example.com/handbook.pdf" },
  })));
  assert.equal(sources.length, 2);
  assert.equal(sources[0].chunkIndex, 0);
  assert.equal(sources[0].pageNumber, 3);
  assert.equal(sources[0].url, "https://example.com/handbook.pdf");
  assert.equal(resolveCitationSource("knowledge://knowledge-a/document-a#chunk-1", sources), sources[1]);
  assert.equal(resolveCitationSource("knowledge://knowledge-a/document-a#chunk-9", sources), null);
});

test("old source events remain browsable but never manufacture model references", () => {
  const sources = collectCitationSources([citation(1, { locator: "https://example.com", label: "Legacy citation" })]);
  assert.equal(sources.length, 1);
  assert.equal(resolveCitationSource("#alcuin-citation-s1", sources), null);
  assert.equal(resolveCitationSource("#1", sources), null);
  assert.equal(resolveCitationSource("https://unretrieved.example.com", sources), null);
  assert.equal(resolveCitationSource("https://example.com", sources), sources[0]);
});

test("duplicate IDs on different sources are ambiguous, not confidently assigned", () => {
  const sources = collectCitationSources([
    citation(1, { citation_id: "s1", locator: "https://example.com/a" }),
    citation(2, { citation_id: "s1", locator: "https://example.com/b" }),
  ]);
  assert.equal(resolveCitationSource("alcuin-citation:s1", sources), null);
  assert.equal(resolveCitationSource("https://example.com/a", sources), sources[0]);
});

test("unsafe URLs and credential-bearing links are never exposed as source navigation", () => {
  for (const value of ["javascript:alert(1)", "data:text/html,test", "file:///etc/passwd", "https://user:secret@example.com/path", "/relative", {}, null]) assert.equal(safeSourceUrl(value), null);
  assert.equal(safeSourceUrl("https://example.com/path"), "https://example.com/path");
  const [source] = collectCitationSources([citation(1, { locator: "knowledge://a/b#chunk-0", metadata: { source_uri: "javascript:alert(1)" } })]);
  assert.equal(source.url, null);
});

test("marker parsing supports streaming text and formatted paragraphs without modifying code or existing links", () => {
  const tree: CitationMarkdownNode = { type: "root", children: [
    { type: "paragraph", children: [
      { type: "text", value: "Confirmed [[cite:s1]] and [[cite:s2]]. Partial [[cite:s" },
      { type: "inlineCode", value: "[[cite:s3]]" },
      { type: "strong", children: [{ type: "text", value: "Bold [[cite:s4]]" }] },
      { type: "link", url: "https://example.com", children: [{ type: "text", value: "[[cite:s5]]" }] },
    ] },
    { type: "code", value: "[[cite:s6]]" },
  ] };
  remarkCitationMarkers()(tree);
  const paragraph = tree.children![0].children!;
  assert.equal(paragraph[1].url, "#alcuin-citation-s1");
  assert.equal(paragraph[3].url, "#alcuin-citation-s2");
  assert.equal(paragraph[4].value, ". Partial [[cite:s");
  assert.equal(paragraph[5].value, "[[cite:s3]]");
  assert.equal(paragraph[6].children![1].url, "#alcuin-citation-s4");
  assert.equal(paragraph[7].children![0].value, "[[cite:s5]]");
  assert.equal(tree.children![1].value, "[[cite:s6]]");
});

test("ordinary bracketed numbers and malicious pseudo-IDs stay literal", () => {
  const tree: CitationMarkdownNode = { type: "paragraph", children: [{ type: "text", value: "[1] (K1) [[cite:../secret]] [[cite:<script>]]" }] };
  remarkCitationMarkers()(tree);
  assert.equal(tree.children!.length, 1);
  assert.equal(tree.children![0].type, "text");
});

test("the actual Markdown renderer turns claim markers into source links but leaves sample code literal", () => {
  const html = renderToStaticMarkup(createElement(ReactMarkdown, {
    remarkPlugins: [remarkCitationMarkers],
  }, "The claim **has support** [[cite:s1]].\n\nExample: `[[cite:s2]]`\n\n```text\n[[cite:s3]]\n```"));
  assert.match(html, /<strong>has support<\/strong> <a href="#alcuin-citation-s1">s1<\/a>/);
  assert.match(html, /<code>\[\[cite:s2\]\]<\/code>/);
  assert.match(html, /<pre><code class="language-text">\[\[cite:s3\]\]/);
  assert.doesNotMatch(html, /href="#alcuin-citation-s[23]"/);
});

test("staging the displayed excerpt uses its own event when a duplicate supplies missing text", () => {
  const first = citation(1, { locator: "https://example.com/a", label: "Source", source_run_id: "older-run", source_event_id: "older-event" });
  const duplicate = citation(2, { locator: "https://example.com/a", snippet: "Saved excerpt", source_run_id: "older-run", source_event_id: "older-event", retrieved_at: "2026-09-01T12:00:00Z" });
  const [source] = collectCitationSources([first, duplicate]);
  assert.equal(source.snippet, "Saved excerpt");
  assert.equal(source.eventId, duplicate.id);
  assert.equal(source.runId, duplicate.run_id);
  assert.equal(source.retrievedAt, duplicate.payload.retrieved_at);
  assert.equal(source.reused, true);
});

test("different excerpts from one URL keep their own markers and event pointers", () => {
  const events = ["First excerpt", "Second excerpt", "Second excerpt"].map((snippet, i) =>
    citation(i + 1, { locator: "https://example.com/a", citation_id: `s${i + 1}`, snippet }));
  const sources = collectCitationSources(events);
  assert.equal(sources.length, 2);
  assert.equal(resolveCitationSource("alcuin-citation:s2", sources)?.eventId, events[1].id);
  assert.equal(resolveCitationSource("alcuin-citation:s3", sources)?.snippet, "Second excerpt");
  assert.equal(resolveCitationSource("https://example.com/a", sources), null);
});

test("identical text from distinct original retrievals resolves by marker while the bare URL stays ambiguous", () => {
  const locator = "https://example.com/policy";
  const base = { locator, snippet: "The policy is effective." };
  const first = citation(1, { ...base, citation_id: "s1", source_run_id: "prior", source_event_id: "original-1", retrieved_at: "2026-09-01T10:00:00Z" });
  const second = citation(2, { ...base, citation_id: "s2", source_run_id: "prior", source_event_id: "original-2", retrieved_at: "2026-09-07T10:00:00Z" });
  const fresh = citation(3, { ...base, citation_id: "s3" });
  const alias = citation(4, { ...second.payload, citation_id: "s4" });
  const rows = collectCitationSources([first, second, fresh, alias]);
  assert.equal(rows.length, 3);
  assert.equal(new Set(rows.map(row => row.key)).size, 3);
  for (const event of [first, second, fresh]) {
    const row = resolveCitationSource("alcuin-citation:" + event.payload.citation_id, rows);
    assert.equal(row?.eventId, event.id);
    assert.equal(row?.retrievedAt, event.payload.retrieved_at ?? event.timestamp);
  }
  assert.equal(resolveCitationSource("alcuin-citation:s4", rows)?.eventId, second.id);
  assert.equal(resolveCitationSource(locator, rows), null);
});

test("conversation files retain paragraph breaks, exact locators and recorded pages", () => {
  const locator = "attachment://file/passage/10-48";
  const snippet = "First paragraph.\n\nSecond paragraph.";
  const saved = { citation_id: "a1", label: "report.pdf", locator, snippet };
  const metadata = { kind: "attachment", source_uri: "https://example.org/file" };
  const [source] = collectCitationSources([citation(1, { ...saved, metadata: { ...metadata, page_number: 2, page_end: 4 } })]);
  assert.equal(source.kind, "attachment");
  assert.equal(source.title, "report.pdf");
  assert.equal(source.snippet, snippet);
  assert.equal(source.url, null);
  assert.equal(resolveCitationSource(locator, [source]), source);
  assert.equal(citationPageLabel(source, false), "Pages 2–4");
  assert.equal(citationPageLabel(source, true), "第 2–4 页");
  const [withoutPage] = collectCitationSources([citation(2, { ...saved, metadata })]);
  assert.equal(citationPageLabel(withoutPage, false), "");
});

test("an answer quote is an input pointer, never a copied excerpt or a website", () => {
  const metadata = { kind: "answer_quote", thread_id: "t", run_id: "run-sources", input_id: "提问" };
  const payload = { citation_id: "s2", source: "answer_quote", snippet: "", metadata,
    locator: "conversation://answer-quote/t/run-sources/" + encodeURIComponent(metadata.input_id) };
  const [quote] = collectCitationSources([citation(1, payload)]);
  assert.deepEqual(quote.quoteReference, { threadId: "t", runId: "run-sources", inputId: "提问" });
  assert.equal(scopeAnswerEvidence(quote, "t"), quote);
  for (const thread of [null, "elsewhere"]) {
    const hidden = scopeAnswerEvidence(quote, thread);
    assert.equal(hidden.quoteReference, undefined);
    assert.equal(hidden.locator, "");
  }
  for (const change of [
    { source: "tool" }, { tool: "search" }, { source_run_id: "outside" }, { locator: "https://example.org" },
    { locator: payload.locator + "%" }, { snippet: "private text" }, { citation_id: "bad" },
    { metadata: { ...metadata, role: "user" } }, { metadata: { ...metadata, input_id: "another" } },
    { metadata: { ...metadata, run_id: "other" }, locator: payload.locator.replace("run-sources", "other") },
  ]) {
    const [invalid] = collectCitationSources([citation(1, { ...payload, label: "private title", ...change })]);
    assert.equal(invalid.kind, "answer_quote");
    assert.equal(invalid.quoteReference, undefined);
    assert.equal(invalid.title, "");
    assert.equal(invalid.url, null);
    assert.equal(invalid.locator, "");
    assert.equal(invalid.snippet, null);
  }
  const collision = collectCitationSources([citation(1, payload), citation(2, { ...payload, source: "tool" })]);
  assert.equal(resolveCitationSource("alcuin-citation:s2", collision), null);
  const message = { kind: "conversation_message", thread_id: "answer-quote", run_id: "r", role: "assistant", start: 0, end: 2 };
  const [ordinary] = collectCitationSources([citation(3, { source: "conversation", metadata: message,
    locator: "conversation://answer-quote/r/assistant/0-2", snippet: "ok" })]);
  assert.equal(ordinary.kind, "conversation_message");
});

test("an original-message link requires the locator and persisted identities to agree", () => {
  const pointer = { thread_id: "thread-1", run_id: "run-2", role: "assistant", start: 9, end: 18 };
  const metadata = { ...pointer, kind: "conversation_message", message_created_at: "2026-08-01T09:00:00Z" };
  const payload = { source: "conversation", locator: "conversation://thread-1/run-2/assistant/9-18", metadata, snippet: " quoted  " };
  const [source] = collectCitationSources([citation(1, payload)]);
  assert.deepEqual(source.messageReference, pointer);
  assert.equal(source.snippet, " quoted  ");
  assert.equal(source.messageCreatedAt, metadata.message_created_at);
  for (const change of [{ role: "user" }, { thread_id: "other" }, { start: 8 }, { end: 9 }, { end: 2000 }]) {
    const [invalid] = collectCitationSources([citation(2, { ...payload, metadata: { ...metadata, ...change } })]);
    assert.equal(invalid.messageReference, undefined);
    assert.equal(invalid.url, null);
  }
});

test("only the last adjacent marker stays with literal Chinese closing punctuation", () => {
  const html = renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkCitationMarkers] },
    "原文[[cite:s1]][[cite:s6]]！”下一句。"));
  assert.match(html, /<a href="#alcuin-citation-s1">s1<\/a><span data-citation-suffix=""><a href="#alcuin-citation-s6">s6<\/a>！”<\/span>下一句。/);
});

test("confirmed answers retain source numbers and validate receipt identity before linking", () => {
  const metadata = { kind: "human_answer", thread_id: "thread", run_id: "original", input_id: "q1",
    question: "Which edition?", answered_at: "2026-12-03T04:00:00Z" };
  const payload = { locator: "answer://thread/original/q1", citation_id: "answer1", snippet: "  revised  ", metadata };
  const sources = collectCitationSources([citation(1, { locator: "https://example.com" }), citation(2, payload)]);
  const source = sources[1]!;
  assert.equal(source.number, 2);
  assert.equal(source.title, metadata.question);
  assert.equal(source.snippet, payload.snippet);
  assert.deepEqual(source.answerReference, { threadId: "thread", runId: "original", inputId: "q1",
    question: metadata.question, answeredAt: metadata.answered_at });
  assert.equal(scopeAnswerEvidence(source, "thread"), source);
  for (const scope of [null, "other-thread"]) {
    const hidden = scopeAnswerEvidence(source, scope);
    assert.equal(hidden.answerReference, undefined);
    assert.equal(hidden.snippet, null);
    assert.equal(hidden.title, "");
    assert.equal(hidden.number, source.number);
  }
  assert.equal(resolveCitationSource(payload.locator, sources), source);
  for (const invalid of [
    { ...payload, locator: "https://example.com" },
    { ...payload, locator: "answer://different/original/q1" },
    { ...payload, locator: "answer://thread/original/%" },
    { ...payload, metadata: { ...metadata, kind: "web" } },
    { ...payload, metadata: { ...metadata, answered_at: "invalid" } },
  ]) {
    const [row] = collectCitationSources([citation(1, invalid)]);
    assert.equal(row.kind, "human_answer");
    assert.equal(row.url, null);
    assert.equal(row.answerReference, undefined);
  }
});

test("an answer shortcut is bound to one matching receipt, even across Unicode excerpt boundaries", () => {
  const question = "Who is this for?";
  const answeredAt = "2026-12-01T00:12:00Z";
  const snippet = "答".repeat(1199) + "📚";
  const record = { id: "q1", question, options: [], state: "answered" as const, answer: snippet + "tail", answeredAt };
  const metadata = { kind: "human_answer", thread_id: "t", run_id: "run-sources", input_id: "q1", question, answered_at: answeredAt };
  const payload = { metadata, snippet, source: "human_answer", citation_id: "s1", locator: "answer://t/run-sources/q1" };
  const original = citation(2, payload);
  const match = receiptSource(record, [original], "t", "run-sources");
  assert.equal(match?.eventId, original.id);
  assert.equal(match?.answerReference?.truncated, true);
  assert.equal(match?.snippet, snippet);
  assert.equal(receiptSource({ ...record, answer: snippet }, [original], "t", "run-sources")?.answerReference?.truncated, undefined);
  for (const state of ["pending", "skipped", "closed"] as const) {
    assert.equal(receiptSource({ ...record, state }, [original], "t", "run-sources"), undefined);
  }
  for (const events of [[], [original, citation(3, payload)], [citation(2, { ...payload, tool: "external" })],
    [citation(2, { ...payload, snippet: "mismatch" })], [citation(2, { ...payload, source_run_id: "other" })],
    [citation(2, { ...payload, metadata: { ...metadata, question: "Different?" } })],
    [citation(2, { ...payload, metadata: { ...metadata, answered_at: "2026-12-02T00:12:00Z" } })]]) {
    assert.equal(receiptSource(record, events, "t", "run-sources"), undefined);
  }
  assert.equal(receiptSource(record, [original], "other", "run-sources"), undefined);
  assert.equal(receiptSource(record, [original], "t", "other"), undefined);
  const ref = { ...payload, type: "citation_reference" as const, run_id: "later", event_id: "e", label: question, retrieved_at: answeredAt };
  assert.equal(savedAnswer(ref, "t")?.runId, "run-sources");
  assert.equal(savedAnswer(ref, "other"), undefined);
  assert.equal(savedAnswer({ ...ref, source: "web" }, "t"), undefined);
  assert.equal(savedAnswer({ ...ref, locator: "answer://t/later/q1" }, "t"), undefined);
});

test("a reply can only point to the last accepted change at that time and its verified receipt", () => {
  const question = "Who is this for?";
  const answered_at = "2026-12-01T00:12:00Z";
  const metadata = { kind: "human_answer", thread_id: "t", run_id: "run-sources", input_id: "q1", question, answered_at };
  const original = citation(3, { metadata, snippet: "Original", source: "human_answer", citation_id: "s1", locator: "answer://t/run-sources/q1" });
  const events: ExecutionEvent[] = [
    { ...citation(1, { input_id: "q1", question }), type: "input.required" },
    { ...citation(2, { input_id: "q1", answer: "Original", answered_at }), type: "input.answered" },
    original,
  ];
  const source = { ...optimisticTurn("source", "Draft", []), events, runId: "run-sources", optimistic: false, status: "completed" as const };
  const target = { type: "answer_update" as const, run_id: "run-sources", input_id: "q1", event_id: original.id, question };
  const change = { ...source, runId: "a", confirmedInput: "First", answerUpdate: target, events: [] };
  const later = { ...change, runId: "b", confirmedInput: "Latest" };
  const turns = [source, change, { ...source, runId: "reply" }, later];
  const pointer = { run_id: "a", source_run_id: "run-sources", input_id: "q1" };
  const ctx: ExecutionEvent = { ...citation(1, { answer_updates: [pointer, pointer, { ...pointer, input_id: "other", text: "forged" }] }),
    type: "context.assembled", run_id: "reply" };
  assert.deepEqual(answerUpdatePointers(ctx), [pointer]);
  assert.equal(latestAnswerUpdate(turns, target)?.confirmedInput, "Latest");
  assert.deepEqual(answerInContext(turns, "t", "reply", pointer), { question, text: "First" });
  assert.equal(answerInContext(turns, "t", "b", pointer), undefined);
  assert.equal(answerInContext(turns, "t", "reply", { ...pointer, run_id: "b" }), undefined);
  assert.equal(answerInContext(turns, "other", "reply", pointer), undefined);
  assert.equal(answerInContext([{ ...source, events: [...events, original] }, change], "t", "a", pointer), undefined);
  assert.equal(latestAnswerUpdate([source, { ...change, confirmedInput: undefined }], target), undefined);
});

function answerFixture() {
  const question = "Who is this for?";
  const answered_at = "2026-12-01T00:12:00Z";
  const metadata = { kind: "human_answer", thread_id: "t", run_id: "run-sources", input_id: "q1", question, answered_at };
  const original = citation(3, { metadata, snippet: "Original", source: "human_answer", citation_id: "s1", locator: "answer://t/run-sources/q1" });
  const events: ExecutionEvent[] = [
    { ...citation(1, { input_id: "q1", question }), type: "input.required" },
    { ...citation(2, { input_id: "q1", answer: "Original", answered_at }), type: "input.answered" },
    original,
  ];
  const source = { ...optimisticTurn("source", "Draft", []), events, runId: "run-sources", optimistic: false, status: "completed" as const };
  const target = { type: "answer_update" as const, run_id: source.runId, input_id: "q1", event_id: original.id, question };
  const change = (id: string, text: string) => {
    const payload = { source: "human_answer", snippet: text, locator: "answer://t/" + id + "/q1", citation_id: "s1",
      metadata: { ...metadata, run_id: id, original_run_id: target.run_id, original_event_id: original.id } };
    const event = { ...citation(4, payload), run_id: id, id: "event-" + id };
    const snapshot = { ...payload, type: "citation_reference" as const, run_id: id, event_id: event.id, retrieved_at: answered_at, label: question };
    const answer = savedAnswer(snapshot, "t")!;
    const turn = { ...source, runId: id, answerUpdate: target, confirmedInput: text, events: [event] };
    return { answer, turn, snapshot };
  };
  const snapshot = { type: "citation_reference" as const, run_id: source.runId, event_id: original.id, metadata, label: question, citation_id: "s1",
    locator: "answer://t/run-sources/q1", source: "human_answer", snippet: "Original", retrieved_at: answered_at };
  return { change, source, original, target, snapshot };
}

test("a change applies both to the update's reply and to later replies explicitly given that answer", () => {
  const { change, source, target } = answerFixture();
  const first = change("a", "First").turn;
  const reply = { ...source, runId: "reply", events: [] };
  const latest = { ...change("b", "Second").turn, status: "failed" as const, createdAt: "2020-01-01T00:00:00Z" };
  const turns = [source, first, reply, latest];
  const pointer = { run_id: "a", source_run_id: source.runId, input_id: target.input_id };
  const select = createAnswerHistorySelector();
  const history = select("t", turns);
  const [, then, current] = answerEntries(history, "t", target);
  for (const id of ["a", "reply"]) {
    assert.deepEqual(answerChangeForReply(turns, "t", id, pointer, history), { target, then, latest: current });
  }
  const restored = [...turns, change("c", "First").turn];
  assert.equal(answerChangeForReply(restored, "t", "reply", pointer, select("t", restored)), undefined);
  assert.equal(answerChangeForReply(restored, "t", "b", { ...pointer, run_id: "b" }, select("t", restored))?.latest.text, "First");
});

test("a reply comparison rejects future or unrelated pointers, stale history and unverifiable updates", () => {
  const { change, source, target } = answerFixture();
  const first = change("a", "First").turn;
  const reply = { ...source, runId: "reply", events: [] };
  const latest = change("b", "Second").turn;
  const turns = [source, first, reply, latest];
  const pointer = { run_id: "a", source_run_id: source.runId, input_id: target.input_id };
  const select = createAnswerHistorySelector();
  const history = select("t", turns);
  for (const wrong of [{ run_id: "b" }, { input_id: "other" }, { source_run_id: "other" }]) {
    assert.equal(answerChangeForReply(turns, "t", "reply", { ...pointer, ...wrong }, history), undefined);
  }
  assert.equal(answerChangeForReply(turns, "other", "reply", pointer, history), undefined);
  assert.equal(answerChangeForReply(turns, "t", "b", pointer, history), undefined);
  for (const invalid of [
    [source, { ...first, confirmedInput: "Wrong" }, reply, latest],
    [source, first, reply, { ...latest, confirmedInput: "Wrong" }],
    [source, first, reply, { ...latest, events: [] }],
    [source, first, reply, { ...latest, confirmedInput: undefined }],
    [...turns, change("c", "Newest").turn],
  ]) {
    assert.equal(answerChangeForReply(invalid, "t", "reply", pointer, history), undefined);
  }
  const withoutReceipt = [...turns, { ...change("c", "Newest").turn, events: [] }];
  assert.equal(answerChangeForReply(withoutReceipt, "t", "reply", pointer, select("t", withoutReceipt)), undefined);
});

test("answer history binds each confirmed text to its own receipt and numbers earlier changes in conversation order", () => {
  const { change, source, target, snapshot } = answerFixture();
  const first = change("a", "First");
  const second = change("b", "Second");
  const latest = change("c", "Latest");
  const pending = { ...change("d", "Unsent").turn, confirmedInput: undefined };
  const select = createAnswerHistorySelector();
  const turns = [source, first.turn, { ...second.turn, events: [], createdAt: "2026-01-01T00:00:00Z" }, latest.turn, pending];
  const history = select("t", turns);
  const entries = answerEntries(history, "t", target);
  assert.deepEqual(entries.map(entry => [entry.runId, entry.text, entry.source?.eventId]), [
    [source.runId, "Original", target.event_id], ["a", "First", first.snapshot.event_id],
    ["b", "Second", undefined], ["c", "Latest", latest.snapshot.event_id],
  ]);
  assert.equal(select("t", turns.map(turn => ({ ...turn, assistantText: "streaming" }))), history);
  assert.equal(answerTitle(first.answer, history, true), "较早的更正 · 1");
  assert.equal(answerTitle(second.answer, history, true), "较早的更正 · 2");
  assert.equal(answerTitle(latest.answer, history, true), "最新回答");
  assert.equal(matchesAnswerSnapshot(snapshot, entries[0].source!), true);
  assert.equal(matchesUpdate(snapshot, entries[0].source!), false);
  assert.equal(matchesAnswerSnapshot({ ...snapshot, event_id: "wrong" }, entries[0].source!), false);
  assert.equal(matchesAnswerSnapshot({ ...snapshot, metadata: { ...snapshot.metadata,
    original_run_id: "other", original_event_id: "e" } }, entries[0].source!), false);
  const events = second.turn.events;
  const loaded = loadedAnswerSource("t", target, entries[2], events)!;
  assert.equal(matchesAnswerSnapshot(second.snapshot, loaded), true);
  assert.equal(matchesAnswerSnapshot(first.snapshot, loaded), false);
  assert.equal(entries[2].source, undefined);
  assert.equal(loadedAnswerSource("other", target, entries[2], events), undefined);
  assert.deepEqual(answerEntries(history, "other", target), []);
  for (const mismatch of [{ input_id: "other" }, { run_id: "other" }, { event_id: "other" }, { question: "Other?" }]) {
    const wrong = { ...target, ...mismatch };
    assert.deepEqual(answerEntries(history, "t", wrong), []);
    assert.equal(loadedAnswerSource("t", wrong, entries[2], events), undefined);
  }
  for (const invalid of [first.turn.events, [...events, ...events],
    [{ ...events[0], payload: { ...events[0].payload, tool: "external" } }]]) {
    assert.equal(loadedAnswerSource("t", target, entries[2], invalid), undefined);
  }
  assert.equal(loadedAnswerSource("t", target, { ...entries[2], text: "different" }, events), undefined);
});

test("history retains full answers when the original and update have identical truncated excerpts", () => {
  const { change, source, target } = answerFixture();
  const snippet = "📚".repeat(1200);
  const [required, answered, receipt] = source.events;
  const events = [required, { ...answered, payload: { ...answered.payload, answer: snippet + "original" } },
    { ...receipt, payload: { ...receipt.payload, snippet } }];
  const update = change("a", snippet);
  const history = createAnswerHistorySelector()("t", [{ ...source, events }, { ...update.turn, confirmedInput: snippet + "update" }]);
  const entries = answerEntries(history, "t", target);
  assert.deepEqual(entries.map(entry => entry.text), [snippet + "original", snippet + "update"]);
  assert.deepEqual(entries.map(entry => entry.source?.answerReference?.truncated), [true, true]);
  assert.equal(matchesAnswerSnapshot(update.snapshot, entries[1].source!), false);
  assert.equal(matchesAnswerSnapshot({ ...update.snapshot, metadata: { ...update.snapshot.metadata, truncated: true } }, entries[1].source!), true);
});

test("quote the exact saved change, distinguish earlier updates and never roll a missing source back", () => {
  const { change, source, target, original } = answerFixture();
  const events = source.events;
  const originalAnswer = collectCitationSources([original])[0].answerReference!;
  const first = change("a", "Intermediate");
  const last = change("b", "Latest");
  const select = createAnswerHistorySelector();
  const turns = [source, first.turn, { ...last.turn, status: "failed" as const }];
  const history = select("t", turns);
  assert.equal(answerTitle(originalAnswer, history, true), "原回答");
  assert.equal(answerTitle(first.answer, history, false), "Earlier update · 1");
  assert.equal(answerTitle(last.answer, history, false), "Latest answer");
  const latest = answerPosition(originalAnswer, history).latest!;
  assert.equal(latest.eventId, last.snapshot.event_id);
  assert.equal(matchesUpdate(last.snapshot, latest), true);
  for (const snapshot of [first.snapshot, { ...last.snapshot, snippet: "different" },
    { ...last.snapshot, event_id: first.snapshot.event_id },
    { ...last.snapshot, metadata: { ...last.snapshot.metadata, original_event_id: "other" } },
    { ...last.snapshot, metadata: { ...last.snapshot.metadata, answered_at: "2026-12-02T00:00:00Z" } }]) {
    assert.equal(matchesUpdate(snapshot, latest), false);
  }
  const requoted = savedAnswer({ ...last.snapshot, run_id: "other", event_id: "quote" }, "t")!;
  assert.equal(answerPosition(requoted, history).role, "latest");
  assert.equal(select("t", [...turns, optimisticTurn("id", "streaming", [])]), history);
  assert.equal(select("other", turns).size, 0);
  assert.equal(select("t", [{ ...source, events: events.slice(1) }, last.turn]).size, 0);
  assert.equal(select("t", [last.turn, source]).size, 0);
  assert.equal(select("t", [source, { ...last.turn, answerUpdate: { ...target, event_id: "forged" } }]).size, 0);
  const event = last.turn.events[0];
  for (const events of [[], [event, event], [first.turn.events[0]],
    [{ ...event, payload: { ...event.payload, source_event_id: original.id } }],
    [{ ...event, payload: { ...event.payload, snippet: "mismatch" } }]]) {
    const missing = select("t", [source, first.turn, { ...last.turn, events }]);
    assert.equal(answerPosition(originalAnswer, missing).role, "original");
    assert.equal(answerPosition(originalAnswer, missing).latest, undefined);
    assert.equal(answerPosition(first.answer, missing).role, "earlier");
  }
  for (const extra of [{ original_event_id: null }, { original_run_id: "b" }, { original_run_id: " " }, { original_event_id: "x/y" }]) {
    assert.equal(savedAnswer({ ...last.snapshot, metadata: { ...last.snapshot.metadata, ...extra } }, "t"), undefined);
  }
});
