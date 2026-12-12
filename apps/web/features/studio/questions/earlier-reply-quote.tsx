"use client";

import type { MessageReferencePart } from "@alcuin/contracts";
import { ChevronRight, Quote } from "lucide-react";
import { useContext, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { CorrectionSources } from "../approvals/correction-sources";
import { useAttachmentDialog } from "../attachments/use-attachment-dialog";
import { collectCitationSources } from "../citations/citation-model";
import { replyExcerptPreview } from "../citations/portable-citations";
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
  const [selected, setSelected] = useState<EarlierReply | null>(null);
  const active = selected && replies.some(reply =>
    reply.runId === selected.runId && reply.assistantText === selected.assistantText);
  const label = part ? (zh ? "更换引用" : "Change quote") : (zh ? "引用上文" : "Quote earlier reply");

  function finish() {
    flushSync(() => {
      setTrigger(null);
      setSelected(null);
    });
    trigger?.focus({ preventScroll: true });
  }

  return <>
    <button className={styles.trigger} type="button" disabled={disabled} aria-haspopup="dialog"
      onClick={event => setTrigger(event.currentTarget)}>
      <Quote size={14} aria-hidden />{label}
    </button>
    {trigger && !disabled && createPortal(active
      ? <Passage reply={selected} threadId={scope.threadId} part={part} onPick={onPick} finish={finish}
          onBack={replies.length > 1 ? () => setSelected(null) : undefined} />
      : <ReplyList trigger={trigger} replies={replies} part={part} select={setSelected} finish={finish} />, document.body)}
  </>;
}

// Bound Markdown parsing for long conversations. Only the list uses this
// preview; the picker always receives the untouched source text.
function replyPreview(text: string, zh: boolean) {
  const prefix = text.trimStart().slice(0, 420).replace(/[\uD800-\uDBFF]$/u, "");
  return replyExcerptPreview(prefix).replace(/\[\[cite:[a-zA-Z0-9_-]*(?:\]\]|\]?$)/g, zh ? "[引用]" : "[Citation]");
}

function ReplyList({ trigger, replies, part, select, finish }: Pick<Props, "part"> & {
  trigger: HTMLButtonElement; replies: EarlierReply[]; select(reply: EarlierReply): void; finish(): void;
}) {
  const zh = useI18n().locale === "zh";
  const id = useId();
  const { dialog, close, closing } = useAttachmentDialog(trigger, finish);
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={id} data-closing={closing || undefined}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header>
      <h2 id={id}>{zh ? "选择上文" : "Choose an earlier reply"}</h2>
      <button type="button" onClick={close}>{zh ? "取消" : "Cancel"}</button>
    </header>
    <ol>
      {replies.map(reply => <li key={reply.runId}>
        <button type="button" data-earlier-reply={reply.runId} aria-current={part?.run_id === reply.runId || undefined}
          onClick={() => { if (!closing) select(reply); }}>
          <span>
            <bdi>{part?.run_id === reply.runId && <strong>{zh ? "当前引用" : "Current quote"}</strong>}
              {reply.input.trim().slice(0, 160).replace(/[\uD800-\uDBFF]$/u, "") || reply.webQuery || reply.attachments[0]?.name ||
              (zh ? "此前的提问" : "Earlier question")}</bdi>
            <bdi>{replyPreview(part?.run_id === reply.runId ? part.excerpt : reply.assistantText, zh)}</bdi>
          </span>
          <ChevronRight size={16} aria-hidden />
        </button>
      </li>)}
    </ol>
  </dialog>;
}

function Passage({ reply, threadId, part, onPick, finish, onBack }: Pick<Props, "part" | "onPick"> & {
  reply: EarlierReply; threadId: string; finish(): void; onBack?: () => void;
}) {
  const zh = useI18n().locale === "zh";
  const request = useRef<AbortController | null>(null);
  const [initialRange] = useState(() => {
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
    initialRange={initialRange} onBack={onBack}
    onAbort={() => request.current?.abort()} onFinish={finish} onConfirm={confirm} />;
}
