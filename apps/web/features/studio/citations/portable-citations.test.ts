import assert from "node:assert/strict";
import test from "node:test";
import type { ExecutionEvent } from "@alcuin/contracts";
import { fromMarkdown } from "mdast-util-from-markdown";

import { collectCitationSources } from "./citation-model.ts";
import { reviewMarkers, reviewSelection } from "./citation-selection.ts";
import { correctionPassage } from "../reply-correction-preview.ts";
import { hasUnresolvedPortableCitations, portableCitationMarkdown, replyExcerptPreview, replyPickerSource, resolvePortableCitationMarkdown, stepReportPreview } from "./portable-citations.ts";

function event(sequence: number, payload: Record<string, unknown>): ExecutionEvent {
  return { id: `citation-${sequence}`, type: "citation.created", run_id: "run-copy", sequence, timestamp: "2026-09-08T08:00:00Z", payload } as ExecutionEvent;
}

const webSources = collectCitationSources([
  event(1, { citation_id: "s1", locator: "https://example.com/reports/annual_(2026)#summary", label: "Annual report" }),
  event(2, { citation_id: "s2", locator: "https://example.com/second", label: "Second source" }),
]);

test("a correction keeps the chosen occurrence through CRLF, emoji and citation label replacement", () => {
  const before = "📚 周六两点 [[cite:s1]]\r\n周日";
  const assistantText = before + "两点。";
  const turn = {
    id: "t", runId: "run-copy", hasSavedReply: true, status: "completed" as const, optimistic: false,
    assistantText, input: "开场时间", attachments: [], createdAt: "2026-09-08T08:00:00Z",
    events: [event(1, { citation_id: "s1", locator: "https://example.com/", label: "Schedule" })],
  };
  const start = [...before].length;
  const selection = { start, end: start + 2, excerpt: "两点" };
  assert.deepEqual(correctionPassage(turn, selection, true), {
    before: "📚 周六两点 [1]\n周日", excerpt: "两点", after: "。",
  });
  const clipped = [..."📚 周六两点 [["].length;
  assert.equal(correctionPassage(turn, { start: clipped, end: clipped + 4, excerpt: "cite" }, true), undefined);
  assert.equal(correctionPassage(turn, { ...selection, excerpt: "四点" }, true), undefined);
  assert.equal(correctionPassage({ ...turn, status: "cancelled" }, selection, true), undefined);
  assert.equal(correctionPassage({ ...turn, inputOrigin: "task_instruction" }, selection, true), undefined);
});

test("step report previews show only cited titles in reading order, never private excerpts", () => {
  const sources = [...webSources, { ...webSources[0], key: "answer", kind: "human_answer" as const, ids: ["s3"],
    title: "Private prompt", snippet: "User answer", locator: "answer://private", url: null }];
  const { markdown, cited } = stepReportPreview("**A** [[cite:s2]] [[cite:s3]] [[cite:s2]] `[[cite:s1]]` [[cite:missing]]", sources, true);
  assert.deepEqual(cited, [
    { title: "Second source", detail: "example.com", url: "https://example.com/second" },
    { title: "已确认的回答", detail: "", url: null },
  ]);
  assert.equal(markdown, "**A** \\[1\\] \\[2\\] \\[1\\] `[[cite:s1]]` （来源无法核对）");
});

test("quote selection maps whole citation numbers to saved Unicode offsets across repeated text", () => {
  const raw = "原🌙文\r\n甲[[cite:s2]]甲[[cite:s1]][[cite:s2]]";
  const { text, offsets } = replyPickerSource(raw, webSources, true);
  assert.equal(text, "原🌙文\n甲[2]甲[1][2]");
  assert.equal(offsets.length, text.length + 1);
  const first = text.indexOf("[2]");
  const second = text.indexOf("甲", first);
  assert.deepEqual(offsets.slice(first + 1, second), [-1, -1]);
  assert.equal([...raw].slice(offsets[first], offsets[second]).join(""), "[[cite:s2]]");
  assert.equal([...raw].slice(offsets[second], offsets[text.length]).join(""), "甲[[cite:s1]][[cite:s2]]");
  assert.equal(offsets[2], -1);
});

test("the picker never numbers an unresolved reference or converts literal code samples", () => {
  const literal = "`[[cite:s1]]` and \\[[cite:s1]]\n\n~~~\n[[cite:s2]]\n~~~";
  const raw = "[[cite:missing]]\n\n" + literal;
  assert.equal(replyPickerSource(raw, webSources, true).text, "[引用]\n\n" + literal);
  assert.equal(replyPickerSource(raw, [], false).text, "[Citation]\n\n" + literal);
  assert.equal(replyPickerSource(raw, [], false).offsets.at(-1), [...raw].length);
});

test("native markers become portable links without rewriting headings, lists, tables or surrounding formatting", () => {
  const input = "# Findings\n\n- **First** [[cite:s1]]\n- Second [[cite:s2]]\n\n| Item | Evidence |\n| --- | --- |\n| A | [[cite:s1]] |";
  const output = portableCitationMarkdown(input, webSources);
  assert.equal(output, input.replaceAll("[[cite:s1]]", "[1](<https://example.com/reports/annual_(2026)#summary>)").replaceAll("[[cite:s2]]", "[2](<https://example.com/second>)"));
  assert.doesNotMatch(output, /\[\[cite:/);
  assert.equal(hasUnresolvedPortableCitations(input, webSources), false);
  const parsed = fromMarkdown(portableCitationMarkdown("[[cite:s1]]", webSources));
  assert.equal(parsed.children[0].type, "paragraph");
  if (parsed.children[0].type === "paragraph") {
    assert.equal(parsed.children[0].children[0].type, "link");
    if (parsed.children[0].children[0].type === "link") assert.equal(parsed.children[0].children[0].url, webSources[0].url);
  }
});

test("inline and fenced code, escaped samples, images and authored links remain literal", () => {
  const input = [
    "`[[cite:s1]]`",
    "```md\n[[cite:s2]]\n[example](alcuin-citation:s1)\n```",
    "    [[cite:s3]]",
    "\\[[cite:s4]]",
    "[Literal [[cite:s5]]](https://example.com)",
    "![Image [[cite:s6]]](https://example.com/image.png)",
  ].join("\n\n");
  assert.equal(portableCitationMarkdown(input, []), input);
  assert.equal(hasUnresolvedPortableCitations(input, []), false);
});

test("unknown and ambiguous citations are explicit unverified text, never invented URLs", () => {
  assert.equal(portableCitationMarkdown("Claim [[cite:missing]].", webSources), "Claim (unverified source).");
  assert.equal(portableCitationMarkdown("结论 [[cite:s9]]。", [], "zh"), "结论 （引用来源未核验）。");
  assert.equal(hasUnresolvedPortableCitations("Claim [[cite:s9]]", webSources), true);
  const ambiguous = collectCitationSources([
    event(1, { citation_id: "s1", locator: "https://example.com/first" }),
    event(2, { citation_id: "s1", locator: "https://example.com/second" }),
  ]);
  assert.equal(portableCitationMarkdown("[[cite:s1]]", ambiguous), "(unverified source)");
  assert.equal(portableCitationMarkdown("[Quoted report](alcuin-citation:s99)", []), "Quoted report (unverified source)");
});

test("knowledge evidence without a public URL retains readable location and one honest saved excerpt", () => {
  const sources = collectCitationSources([
    event(1, { citation_id: "s1", label: "Operations handbook.pdf", locator: "knowledge://private-source/private-doc#chunk-2", snippet: "Actual retrieved passage.\nDo not *invent* full text.", metadata: { kind: "knowledge", document_id: "private-doc", source_id: "private-source", chunk_index: 2, page_number: 7 } }),
    event(2, { citation_id: "s2", locator: "knowledge://private-source/private-doc#chunk-2" }),
  ]);
  const output = portableCitationMarkdown("First [[cite:s1]]. Again [[cite:s2]].", sources, "zh");
  assert.match(output, /^First （来源 1）。?/);
  assert.match(output, /Again （来源 1）/);
  assert.equal(output.match(/来源 1: Operations handbook\.pdf/g)?.length, 1);
  assert.match(output, /知识库 · 页 7 · 片段 3/);
  assert.match(output, /> Actual retrieved passage\.\n> Do not \\\*invent\\\* full text\./);
  assert.doesNotMatch(output, /knowledge:\/\/|private-doc|private-source|\[\[cite:/);
});

test("custom and knowledge Markdown links resolve only their actual reference target", () => {
  const sources = collectCitationSources([
    event(1, { citation_id: "s1", locator: "https://example.com/first" }),
    event(2, { citation_id: "s2", locator: "knowledge://a/b#chunk-0", label: "Handbook", metadata: { kind: "knowledge", source_uri: "https://example.com/handbook.pdf", chunk_index: 0 } }),
  ]);
  const output = portableCitationMarkdown("See [the **report**](#alcuin-citation-s1) and [handbook](knowledge://a/b#chunk-0).", sources);
  assert.equal(output, "See [the report](<https://example.com/first>) and [handbook](<https://example.com/handbook.pdf>).");
  assert.equal(portableCitationMarkdown("[ordinary](https://example.com/first)", sources), "[ordinary](https://example.com/first)");
});

test("reference-style citations and nested definitions become portable without leaving internal URLs", () => {
  const input = "See [Report][r], and [s2].\n\n[r]: alcuin-citation:s1\n[s2]: #alcuin-citation-s2\n[unused]: https://example.com/unused";
  const output = portableCitationMarkdown(input, webSources);
  assert.match(output, /^See \[Report\]\(<https:\/\/example\.com\/reports\/annual_\(2026\)#summary>\), and \[2\]\(<https:\/\/example\.com\/second>\)\./);
  assert.doesNotMatch(output, /alcuin-citation|\[r\]:|\[s2\]:/);
  assert.match(output, /\[unused\]: https:\/\/example\.com\/unused/);
  const nested = portableCitationMarkdown("> [Report][r]\n>\n> [r]: alcuin-citation:s1", webSources);
  assert.match(nested, /^> \[Report\]\(<https:/);
  assert.doesNotMatch(nested, /alcuin-citation/);
});

test("unsafe evidence navigation never becomes a copied executable or credential-bearing link", () => {
  const sources = collectCitationSources([
    event(1, { citation_id: "s1", label: "Unsafe source", locator: "javascript:alert(1)", snippet: "Returned excerpt" }),
    event(2, { citation_id: "s2", label: "Private URL", locator: "https://name:password@example.com/path" }),
  ]);
  const output = portableCitationMarkdown("[[cite:s1]] [[cite:s2]]", sources);
  assert.doesNotMatch(output, /javascript:|https:\/\/name:password|alcuin-citation|\[\[cite:/);
  assert.match(output, /Source 1: Unsafe source/);
  assert.match(output, /Source 2: Private URL/);
});

test("copy resolves old sources lazily and never binds the same citation ID from a different Run", async () => {
  let requests = 0;
  const own = event(1, { citation_id: "s1", locator: "https://example.com/own" });
  const foreign = { ...event(2, { citation_id: "s1", locator: "https://example.com/foreign" }), run_id: "other-run" };
  const output = await resolvePortableCitationMarkdown({ content: "Claim [[cite:s1]]", events: [foreign], runId: "run-copy", loadSources: async (id) => { requests++; assert.equal(id, "run-copy"); return [foreign, own]; } });
  assert.equal(output, "Claim [1](<https://example.com/own>)");
  assert.equal(requests, 1);
  await resolvePortableCitationMarkdown({ content: "Claim [[cite:s1]]", events: [own, foreign], runId: "run-copy", loadSources: async () => { requests++; return []; } });
  assert.equal(requests, 1, "already available evidence must not trigger another network lookup");
});

test("history failure, missing Run identity and streaming without a loader keep unmatched references honest", async () => {
  const own = event(1, { citation_id: "s1", locator: "https://example.com/own" });
  assert.equal(await resolvePortableCitationMarkdown({ content: "[[cite:s1]]", events: [], runId: "run-copy", loadSources: async () => { throw new Error("Offline"); } }), "(unverified source)");
  assert.equal(await resolvePortableCitationMarkdown({ content: "[[cite:s1]]", events: [own], runId: null, loadSources: async () => { assert.fail("no Run means no source lookup"); } }), "(unverified source)");
  assert.equal(await resolvePortableCitationMarkdown({ content: "[[cite:s1]] [[cite:s2]]", events: [own], runId: "run-copy" }), "[1](<https://example.com/own>) (unverified source)");
});

test("responses without actual citation syntax never load historical evidence during copy", async () => {
  const content = "Ordinary text and `[[cite:s1]]` as an example.";
  assert.equal(await resolvePortableCitationMarkdown({ content, events: [], runId: "run-copy", loadSources: async () => { assert.fail("no reference requires no source lookup"); } }), content);
});

test("copied web excerpts retain each selected source number and original retrieval time", async () => {
  const locator = "https://example.com/report";
  const excerpts = ["First excerpt", "Second excerpt", "First excerpt"];
  const events = excerpts.map((snippet, index) => event(index + 1, {
    citation_id: `s${index + 1}`, locator, label: "Report", snippet,
    source_run_id: `old-${index + 1}`, source_event_id: `origin-${index + 1}`,
    retrieved_at: `2026-12-0${index + 1}T12:00:00Z`,
  }));
  const output = await resolvePortableCitationMarkdown({
    content: "Third [[cite:s3]], first [[cite:s1]], second [[cite:s2]].", events, runId: "run-copy",
  });
  assert.ok(output.startsWith(`Third [3](<${locator}>), first [1](<${locator}>), second [2](<${locator}>).`));
  excerpts.forEach((snippet, index) => {
    assert.ok(output.includes(`Source ${index + 1}: Report — example.com · 2026-12-0${index + 1}T12:00:00Z\n\n> ${snippet}`));
  });
});

test("conversation file references copy a single saved excerpt, filenames and recorded ranges", () => {
  const locator = "attachment://private-file-id/passage/10-58";
  const sources = collectCitationSources([event(1, {
    citation_id: "s1", locator, source: "attachment", label: "Report.pdf",
    snippet: "First paragraph.\n\nSecond paragraph.", metadata: { kind: "attachment", page_number: 3, page_end: 5 },
  })]);
  const content = `Claim [[cite:s1]], [report][r], <${locator}>.\n\n[r]: ${locator}`;
  const output = portableCitationMarkdown(content, sources);
  assert.match(output, /Claim \(source 1\), report \(source 1\), \(source 1\)/);
  assert.match(output, /Report.pdf — Conversation file · Pages 3–5\n\n> First paragraph\.\n> \n> Second paragraph\./);
  assert.equal(output.match(/Report.pdf/g)?.length, 1);
  assert.doesNotMatch(output, /attachment:\/\/|private-file-id/);
  assert.match(portableCitationMarkdown(content, sources, "zh"), /对话文件 · 第 3–5 页/);
  assert.equal(portableCitationMarkdown(`Example: \`${locator}\``, sources), `Example: \`${locator}\``);
});

test("unknown attachment links, conflicting event kinds and absent pages never invent evidence", () => {
  const locator = "attachment://private-id/passage/0-8";
  const sources = collectCitationSources([
    event(1, { citation_id: "s1", locator, label: "Public claim", metadata: { kind: "knowledge", source_uri: "https://example.com" } }),
    event(2, { citation_id: "s2", locator: "https://example.com/a", label: "Claimed file", metadata: { kind: "attachment" } }),
  ]);
  assert.equal(portableCitationMarkdown(`[[cite:s1]] [[cite:s2]] <${locator}>`, sources), "(unverified source) (unverified source) (unverified source)");
  assert.equal(portableCitationMarkdown(`[caption](${locator})`, [], "zh"), "caption （引用来源未核验）");
  const unknownPage = collectCitationSources([event(1, { citation_id: "s1", locator, label: "Scanned.pdf", snippet: "Text", metadata: { kind: "attachment" } })]);
  const output = portableCitationMarkdown("[[cite:s1]]", unknownPage);
  assert.match(output, /Scanned.pdf — Conversation file\n/);
  assert.doesNotMatch(output, /Page|private-id/);
});

test("attachment excerpts preserve Markdown punctuation as readable text, beside authored Markdown", () => {
  const snippet = "# Heading\n1. Ordered\n- Item\n+ Item\n---\n> Quote\n**literal** &amp;";
  const sources = collectCitationSources([event(1, {
    citation_id: "s1", locator: "attachment://file/passage/0-90", label: "Report.md", snippet, metadata: { kind: "attachment" },
  })]);
  for (const locale of ["en", "zh"] as const) {
    const output = portableCitationMarkdown("# Authored heading\n\n- Authored item [[cite:s1]]", sources, locale);
    assert.ok(output.includes(locale === "zh" ? "引用来源（已保存的摘录）" : "Sources (saved excerpts)"));
    const nodes = fromMarkdown(output).children;
    assert.equal(nodes[0].type, "heading");
    assert.equal(nodes[1].type, "list");
    const quote = nodes.at(-1);
    assert.ok(quote?.type === "blockquote");
    assert.equal(quote.children.length, 1);
    const paragraph = quote.children[0];
    assert.ok(paragraph.type === "paragraph");
    assert.deepEqual(paragraph.children.map(node => node.type === "text" ? node.value : node.type), [snippet]);
  }
});

test("two conversation excerpts copy as numbered literal text with original roles and times", async () => {
  const events = ["user", "assistant"].map((role, index) => {
    const n = index + 1;
    const snippet = index ? "1. [link](https://evil.example)" : "  <script> &amp;  ";
    return event(n, {
      citation_id: `s${n}`, source: "conversation", label: `Meeting ${n}`, snippet,
      locator: `conversation://thread-${n}/run-${n}/${role}/0-${snippet.length}`,
      metadata: { kind: "conversation_message", role, thread_id: `thread-${n}`, run_id: `run-${n}`,
        start: 0, end: snippet.length, message_created_at: `2026-12-0${n}T10:00:00Z` },
    });
  });
  const output = await resolvePortableCitationMarkdown({
    content: "Compare [[cite:s2]] with [[cite:s1]].", events: [], runId: "run-copy", loadSources: async () => events,
  });
  assert.ok(output.startsWith("Compare (source 2) with (source 1)."));
  assert.match(output, /Source 1: Meeting 1 — User · 2026-12-01T10:00:00Z/);
  assert.match(output, /Source 2: Meeting 2 — Assistant · 2026-12-02T10:00:00Z/);
  assert.doesNotMatch(output, /conversation:\/\/|thread-[12]|run-[12]/);
  const quotes = fromMarkdown(output).children.filter(node => node.type === "blockquote");
  assert.deepEqual(quotes.map(quote => quote.children.map(node => node.type === "paragraph"
    ? node.children.map(child => child.type === "text" ? child.value : child.type) : node.type)), [
    [["  <script> &amp;  "]], [["1. [link](https://evil.example)"]],
  ]);
});

test("confirmed answers copy only the original number and a neutral source note", () => {
  const locator = "answer://private-thread/private-run/private-id";
  const sources = collectCitationSources([
    event(1, { citation_id: "unused", locator: "https://example.org" }),
    event(2, { citation_id: "s2", locator, label: "private title", snippet: "private answer",
      metadata: { kind: "human_answer", thread_id: "private-thread", run_id: "private-run", input_id: "private-id", question: "private question", answered_at: "2026-12-03T11:00:00Z" } }),
  ]);
  const result = portableCitationMarkdown(`[[cite:s2]] [private answer](${locator})`, sources);
  assert.match(result, /Source 2: Confirmed answer/);
  assert.doesNotMatch(result, /private|answer:\/\//);
});

test("reply previews show readable prose without rebinding the old run’s source numbers", () => {
  assert.equal(replyExcerptPreview("**交接**\n\n确认时间。 [[cite:s1]]"), "交接 确认时间。");
  assert.equal(replyExcerptPreview("Show `[[cite:s1]]` in code."), "Show [[cite:s1]] in code.");
});

test("draft review maps citations on both sides of a quote without interpreting a clipped example", () => {
  const before = "[[cite:s1]]\r\n```\n🌒见[[cite:s2]]\n";
  const excerpt = "开放时间[[cite:s1]]";
  const after = "参阅[[cite:s2]]。";
  const start = [...before].length;
  const end = start + [...excerpt].length;
  const reference = { type: "message_reference" as const, thread_id: "t", thread_title: "Review", run_id: "run-copy",
    role: "assistant" as const, created_at: "", start: start + 81, end: end + 81, excerpt };
  const markers = [
    { start: start - 12, end: start - 1, citation_id: "s2" },
    { start: start + 4, end, citation_id: "s1" },
    { start: end + 2, end: end + 13, citation_id: "s2" },
  ];
  const context = { before, after, reference, has_earlier: true, has_later: false, context_markers: markers,
    citation_markers: [{ start: 4, end: 15, citation_id: "s1" }] };
  assert.deepEqual(reviewMarkers(reference, context), markers);
  assert.deepEqual(reviewMarkers(reference, { ...context, context_markers: undefined }), [markers[1]]);
  assert.equal(reviewMarkers({ ...reference, excerpt: "错误时间[[cite:s1]]" }, context), null);
  assert.equal(reviewMarkers(reference, { ...context, context_markers: [...markers].reverse() }), null);
  const user = { ...reference, role: "user" as const };
  assert.deepEqual(reviewMarkers(user, { ...context, reference: user }), []);
  const sources = [
    { ...event(0, { citation_id: "s1", locator: "https://other.example/" }), run_id: "another-reply" },
    event(1, { citation_id: "s1", locator: "https://example.com/" }),
    event(2, { citation_id: "s2", locator: "https://example.com/second" }),
  ];
  const selection = reviewSelection(context, markers, sources, true);
  const { text, initialStart, initialEnd, offsets } = selection;
  assert.equal(text, "[[cite:s1]]\n```\n🌒见[2]\n开放时间[1]参阅[2]。");
  assert.equal(text.slice(initialStart, initialEnd), "开放时间[1]");
  assert.deepEqual([offsets[initialStart], offsets[initialEnd]], [start, end]);
  assert.equal(offsets[initialEnd - 1], -1);
  assert.equal(selection.markers[1]?.source?.runId, "run-copy");
  assert.ok(reviewSelection(context, markers, [], true).text.endsWith("开放时间[引用]参阅[引用]。"));
});

test("a partial legacy marker cannot silently widen a selection in the review editor", () => {
  const text = "ab[[cite:s1]]ef";
  for (const [start, end, visible] of [[0, 5, "ab"], [6, 14, "e"], [4, 7, ""]] as const) {
    const reference = { type: "message_reference" as const, thread_id: "t", thread_title: "Review", run_id: "run-copy",
      role: "assistant" as const, created_at: "", start, end, excerpt: text.slice(start, end) };
    const context = { reference, before: text.slice(0, start), after: text.slice(end), has_earlier: false, has_later: false };
    const result = reviewSelection(context, [{ start: 2, end: 13, citation_id: "s1" }], [], false);
    assert.equal(result.splitMarker, true);
    assert.equal(result.text.slice(result.initialStart, result.initialEnd), visible);
  }
});

test("a quoted AI reply copies and previews as a private attribution even with conflicting source fields", () => {
  const locator = "conversation://answer-quote/private%2Fthread/private-run/private-input";
  const sources = [{ ...webSources[0], kind: "answer_quote" as const, locator,
    title: "private title", publisher: "private publisher", snippet: "private excerpt",
    url: "https://private.example", pageNumber: 7, retrievedAt: "private time", reused: true }];
  const content = `[[cite:s1]] [private label](${locator}) [private label](alcuin-citation:s1)`;
  assert.equal(portableCitationMarkdown(content, sources),
    "(source 1) (source 1) (source 1)\n\n---\n\nSources\n\nSource 1: AI reply quoted with the answer");
  assert.deepEqual(stepReportPreview(content, sources, true), {
    markdown: "\\[1\\] \\[1\\] \\[1\\]",
    cited: [{ title: "回答时引用的 AI 回复", detail: "", url: null }],
  });
  assert.equal(portableCitationMarkdown(`[private label](${locator}) ![private image](${locator})`, []),
    "(unverified source) (unverified source)");
});
