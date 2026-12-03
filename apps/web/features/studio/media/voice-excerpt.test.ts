import assert from "node:assert/strict";
import test from "node:test";
import { voiceDraftText, voiceExcerptFile, type VoiceExcerpt } from "./voice-excerpt.ts";

test("excerpt preserves speaker and original position across omissions and multiline speech", async () => {
  const file = voiceExcerptFile({
    startedAt: "2026-12-02T00:15:07+08:00",
    model: "negotiated-voice-model",
    turns: [
      { position: 2, role: "assistant", text: "保留原话。\r\n3. 你\n<em>测试</em>" },
      { position: 5, role: "user", text: "收到" },
    ],
  }, "zh");
  assert.equal(file.name, "语音摘录 2026-12-01 16-15-07Z.txt");
  assert.equal(file.type, "text/plain");
  assert.equal(await file.text(), [
    "语音摘录", "通话开始时间 · 2026-12-01 16:15:07 UTC", "语音模型 · negotiated-voice-model",
    "", "2. 助手", "  保留原话。", "  3. 你", "  <em>测试</em>", "", "5. 你", "  收到", "",
  ].join("\n"));
});

test("a reviewed source and draft share only the chosen wording and identify who corrected it", async () => {
  const excerpt: VoiceExcerpt = {
    startedAt: "2026-11-01T11:00:00Z", model: "voice-test",
    turns: [
      { position: 4, role: "assistant", text: "Old private spelling", correction: "Meet Lin at 3.\nAsk for Mei." },
      { position: 6, role: "user", text: "Confirmed." },
    ],
  };
  for (const locale of ["en", "zh"] as const) {
    const file = await voiceExcerptFile(excerpt, locale).text();
    const draft = voiceDraftText(excerpt.turns, locale);
    const assistant = locale === "zh" ? "助手 · 已由你校对" : "Assistant · Edited by you";
    assert.ok(file.includes("4. " + assistant + "\n  Meet Lin at 3.\n  Ask for Mei."));
    assert.ok(draft.startsWith(assistant + (locale === "zh" ? "：" : ": ") + "Meet Lin at 3.\nAsk for Mei."));
    assert.ok(file.includes(locale === "zh" ? "6. 你\n  Confirmed." : "6. You\n  Confirmed."));
    for (const output of [file, draft]) assert.ok(!output.includes("Old private spelling"));
  }
  assert.equal(excerpt.turns[0].text, "Old private spelling");
});

test("only a selected takeover adds a speaker annotation to the draft and source", async () => {
  const excerpt: VoiceExcerpt = {
    startedAt: "2026-12-02T01:00:00Z", model: "voice-test",
    turns: [
      { position: 1, role: "user", text: "Hello" },
      { position: 3, role: "user", text: "Wait", correction: "One moment", tookOverReply: true },
    ],
  };
  for (const locale of ["en", "zh"] as const) {
    const speaker = locale === "zh" ? "你" : "You";
    const marker = locale === "zh" ? "接话" : "Interrupted a reply";
    const corrected = locale === "zh" ? "已由你校对" : "Edited by you";
    const separator = locale === "zh" ? "：" : ": ";
    const annotated = [speaker, marker, corrected].join(" · ");
    const file = await voiceExcerptFile(excerpt, locale).text();
    assert.ok(file.endsWith(`1. ${speaker}\n  Hello\n\n3. ${annotated}\n  One moment\n`));
    assert.equal(voiceDraftText(excerpt.turns, locale), `${speaker}${separator}Hello\n${annotated}${separator}One moment`);
    const selected = excerpt.turns.slice(0, 1);
    assert.equal(voiceDraftText(selected, locale), speaker + separator + "Hello");
    assert.ok(!(await voiceExcerptFile({ ...excerpt, turns: selected }, locale).text()).includes(marker));
  }
});
