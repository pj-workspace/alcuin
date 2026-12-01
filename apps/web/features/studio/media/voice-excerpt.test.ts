import assert from "node:assert/strict";
import test from "node:test";
import { voiceExcerptFile } from "./voice-excerpt.ts";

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
