"use client";

import { createContext, use } from "react";
import { noAnswerUpdates } from "./answer-history";

export const AnswerHistoryContext = createContext(noAnswerUpdates);

const revision = { zh: ["原回答", "新回答"], en: ["Original reply", "New reply"] } as const;
const clarification = { zh: ["较早的回复", "较新的回复"], en: ["Earlier reply", "Later reply"] } as const;

export function replyPairLabels(fromAnswers: boolean, zh: boolean) {
  return (fromAnswers ? clarification : revision)[zh ? "zh" : "en"];
}

// Two selected updates can both be later than the original. Keep their relative
// labels all the way from comparison to the sent message and its source reader.
export function useReplyPairLabels(laterRun: string | undefined, zh: boolean) {
  if (!laterRun) return;
  const history = use(AnswerHistoryContext);
  for (const update of history.values()) {
    if (update.numbers.has(laterRun)) return replyPairLabels(true, zh);
  }
  return replyPairLabels(false, zh);
}
