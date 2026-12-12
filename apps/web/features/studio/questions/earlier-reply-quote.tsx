"use client";

import type { MessageReferencePart } from "@alcuin/contracts";
import { Quote } from "lucide-react";
import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { CorrectionSources } from "../approvals/correction-sources";
import { EarlierReplyList, type ReplyChoice } from "./earlier-reply-list";
import { collectCitationSources } from "../citations/citation-model";
import { ReplyQuotePicker, replyQuoteLimit } from "../reply-quote-picker";
import { earlierReplyOptions, type EarlierReply } from "./earlier-reply-options";
import type { QuestionDraftScope } from "./question-draft";
import type { QuestionRecord } from "./question-model";
import { verifyAnswerPassage } from "./verify-answer-passage";
import styles from "./earlier-reply-quote.module.css";

type Props = {
  scope: QuestionDraftScope;
  record: QuestionRecord;
  part?: MessageReferencePart | null;
  disabled: boolean;
  onPick(part: MessageReferencePart): boolean;
};

export function EarlierReplyQuote(props: Props) {
  const { scope, record } = props;
  const turns = useContext(CorrectionSources);
  const replies = useMemo(() => earlierReplyOptions(turns, scope.runId), [turns, scope.runId]);
  if (!replies.length || record.taskId || record.state !== "pending" || record.id !== scope.inputId) return null;
  const key = JSON.stringify([scope.workspaceId, scope.threadId, scope.runId, scope.inputId, record.question, record.options, props.disabled]);
  return <QuoteAction key={key} {...props} replies={replies} />;
}

function QuoteAction({ scope, disabled, part, onPick, replies }: Props & { replies: EarlierReply[] }) {
  const zh = useI18n().locale === "zh";
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const [choice, setChoice] = useState<ReplyChoice | null>(null);
  const [browsing, setBrowsing] = useState(true);
  const selected = !browsing && choice?.reply;
  const active = selected && replies.some(reply =>
    reply.runId === selected.runId && reply.assistantText === selected.assistantText);
  const label = part ? (zh ? "更换引用" : "Change quote") : (zh ? "引用上文" : "Quote earlier reply");

  function finish() {
    flushSync(() => {
      setTrigger(null);
      setChoice(null);
      setBrowsing(true);
    });
    trigger?.focus({ preventScroll: true });
  }

  return <>
    <button className={styles.trigger} type="button" disabled={disabled} aria-haspopup="dialog"
      onClick={event => setTrigger(event.currentTarget)}>
      <Quote size={14} aria-hidden />{label}
    </button>
    {trigger && !disabled && createPortal(active && choice
      ? <Passage reply={choice.reply} threadId={scope.threadId} part={part} onPick={onPick} finish={finish}
          choice={choice} onBack={() => setBrowsing(true)} />
      : <EarlierReplyList trigger={trigger} replies={replies} part={part} previous={choice}
          select={next => { setChoice(next); setBrowsing(false); }} finish={finish} />, document.body)}
  </>;
}

function Passage({ reply, threadId, part, onPick, finish, onBack, choice }: Pick<Props, "part" | "onPick"> & {
  reply: EarlierReply; threadId: string; finish(): void; onBack: () => void; choice: ReplyChoice;
}) {
  const zh = useI18n().locale === "zh";
  const request = useRef<AbortController | null>(null);
  const [initialRange] = useState(() => {
    if (choice.range) return choice.range;
    if (!part || part.run_id !== reply.runId) return undefined;
    return [...reply.assistantText].slice(part.start, part.end).join("") === part.excerpt
      ? { start: part.start, end: part.end } : { start: 0, end: 0 };
  });
  const sources = useMemo(() => collectCitationSources(reply.events.filter(event => event.run_id === reply.runId)), [reply]);
  useLayoutEffect(() => () => request.current?.abort(), [reply, threadId, part]);

  async function confirm({ start, end }: { start: number; end: number }) {
    const points = [...reply.assistantText];
    const expected = points.slice(start, end).join("");
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > points.length ||
      end <= start || end - start > replyQuoteLimit || !expected.trim()) {
      throw new Error(zh ? "请重新选择原文。" : "Select the original text again.");
    }
    const controller = new AbortController();
    request.current = controller;
    const verified = await verifyAnswerPassage({
      thread_id: threadId, run_id: reply.runId, role: "assistant", start, end,
    }, expected, controller.signal, zh);
    controller.signal.throwIfAborted();
    if (!onPick(verified)) {
      throw new Error(zh ? "未能添加引用，请返回提问检查草稿。" : "Couldn’t add the quote. Return to the question and check your draft.");
    }
  }
  return <ReplyQuotePicker text={reply.assistantText} sources={sources} answer={part ? "replace" : "attach"}
    initialRange={initialRange} initialQuery={choice.range ? choice.query.trim() : undefined} onBack={onBack}
    onAbort={() => request.current?.abort()} onFinish={finish} onConfirm={confirm} />;
}
