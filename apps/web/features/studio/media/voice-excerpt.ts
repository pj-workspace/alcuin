import type { Locale } from "@/shared/lib/i18n";

export type VoiceExcerpt = {
  startedAt: string;
  model: string;
  turns: Array<{ position: number; role: "user" | "assistant"; text: string }>;
};

export type VoiceCallReview = VoiceExcerpt & { interruptedReply?: boolean };

export type ParkedVoiceTranscript = VoiceCallReview & {
  id: string;
  excludedPositions: number[];
};

export function interruptedReplyNote(locale: Locale) {
  return locale === "zh" ? "你打断的回复已从转写中略去。" : "Replies you interrupted are omitted from this transcript.";
}

export function voiceExcerptFile(excerpt: VoiceExcerpt, locale: Locale): File {
  const labels = locale === "zh"
    ? { title: "语音摘录", time: "通话开始时间", model: "语音模型", user: "你", assistant: "助手" }
    : { title: "Voice excerpt", time: "Call started", model: "Voice model", user: "You", assistant: "Assistant" };
  const instant = new Date(excerpt.startedAt);
  const utc = instant.toISOString().slice(0, 19).replace("T", " ");
  const fileName = `${labels.title} ${utc.replaceAll(":", "-")}Z.txt`;
  const header = [labels.title, `${labels.time} · ${utc} UTC`, `${labels.model} · ${excerpt.model}`].join("\n");
  const passages = excerpt.turns.map((turn) => {
    const quoted = turn.text.split(/\r\n|\r|\n/).map((line) => `  ${line}`).join("\n");
    return `${turn.position}. ${labels[turn.role]}\n${quoted}`;
  });
  return new File([[header, ...passages].join("\n\n") + "\n"], fileName, { type: "text/plain" });
}
