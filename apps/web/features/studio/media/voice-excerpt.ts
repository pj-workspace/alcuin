import type { Locale } from "@/shared/lib/i18n";

export type VoiceExcerpt = {
  startedAt: string;
  model: string;
  turns: Array<{ position: number; role: "user" | "assistant"; text: string; correction?: string; tookOverReply?: true }>;
};

export type VoiceCallReview = VoiceExcerpt & {
  interruptedReply?: boolean;
  highlightedPositions?: number[];
};

export function toggleVoiceHighlight<T extends VoiceCallReview>(review: T, position: number): T {
  if (!review.turns.some(turn => turn.position === position)) return review;
  const marked = new Set(review.highlightedPositions);
  if (!marked.delete(position)) marked.add(position);
  return { ...review, highlightedPositions: review.turns.filter(turn => marked.has(turn.position)).map(turn => turn.position) };
}

export type ParkedVoiceTranscript = VoiceCallReview & {
  id: string;
  excludedPositions: number[];
};

type VoiceTurn = VoiceExcerpt["turns"][number];

export function effectiveVoiceText(turn: VoiceTurn): string {
  return turn.correction ?? turn.text;
}

export function takeoverLabel(locale: Locale) {
  return locale === "zh" ? "接话" : "Interrupted a reply";
}

function reviewedSpeaker(turn: VoiceTurn, locale: Locale): string {
  let speaker = turn.role === "user" ? (locale === "zh" ? "你" : "You") : (locale === "zh" ? "助手" : "Assistant");
  if (turn.role === "user" && turn.tookOverReply) speaker += " · " + takeoverLabel(locale);
  if (turn.correction === undefined || turn.correction === turn.text) return speaker;
  return speaker + (locale === "zh" ? " · 已由你校对" : " · Edited by you");
}

export function voiceDraftText(turns: readonly VoiceTurn[], locale: Locale): string {
  const separator = locale === "zh" ? "：" : ": ";
  return turns.map(turn => reviewedSpeaker(turn, locale) + separator + effectiveVoiceText(turn)).join("\n");
}

export function interruptedReplyNote(locale: Locale) {
  return locale === "zh" ? "你打断的回复已从转写中略去。" : "Replies you interrupted are omitted from this transcript.";
}

export function voiceExcerptFile(excerpt: VoiceExcerpt, locale: Locale): File {
  const labels = locale === "zh"
    ? { title: "语音摘录", time: "通话开始时间", model: "语音模型" }
    : { title: "Voice excerpt", time: "Call started", model: "Voice model" };
  const instant = new Date(excerpt.startedAt);
  const utc = instant.toISOString().slice(0, 19).replace("T", " ");
  const fileName = `${labels.title} ${utc.replaceAll(":", "-")}Z.txt`;
  const header = [labels.title, `${labels.time} · ${utc} UTC`, `${labels.model} · ${excerpt.model}`].join("\n");
  const passages = excerpt.turns.map((turn) => {
    const quoted = effectiveVoiceText(turn).split(/\r\n|\r|\n/).map((line) => `  ${line}`).join("\n");
    return `${turn.position}. ${reviewedSpeaker(turn, locale)}\n${quoted}`;
  });
  return new File([[header, ...passages].join("\n\n") + "\n"], fileName, { type: "text/plain" });
}
