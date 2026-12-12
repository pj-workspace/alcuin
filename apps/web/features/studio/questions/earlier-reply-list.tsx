"use client";

import { useDeferredValue, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronRight, Search, X } from "lucide-react";
import type { MessageReferencePart } from "@alcuin/contracts";
import { useI18n } from "@/shared/lib/i18n";
import { useAttachmentDialog } from "../attachments/use-attachment-dialog";
import { replyExcerptPreview } from "../citations/portable-citations";
import { useQuoteViewport } from "../use-quote-viewport";
import type { EarlierReply } from "./earlier-reply-options";
import { searchEarlierReplies, type EarlierReplyMatch } from "./earlier-reply-search";
import styles from "./earlier-reply-quote.module.css";

const pageSize = 24;
export type ReplyChoice = Pick<EarlierReplyMatch, "reply" | "range"> & {
  query: string; index: number; scroll: number; limit: number;
};

type Props = {
  trigger: HTMLButtonElement;
  replies: EarlierReply[];
  part?: MessageReferencePart | null;
  previous: ReplyChoice | null;
  select(choice: ReplyChoice): void;
  finish(): void;
};

function Excerpt({ before, match, after }: EarlierReplyMatch["preview"]) {
  return <>{before}{match && <mark>{match}</mark>}{after}</>;
}

// Only format the first page of summaries. An explicit search always uses
// the full stored text, even when the selected quote is far below this preview.
function summary(reply: EarlierReply, part: Props["part"], zh: boolean): EarlierReplyMatch {
  const prefix = (value: string) => value.trimStart().slice(0, 420).replace(/[\uD800-\uDBFF]$/u, "");
  const plain = (value: string) => ({ before: "", match: "", after: value });
  const body = part?.run_id === reply.runId ? part.excerpt : reply.assistantText;
  return {
    reply,
    prompt: plain(prefix(reply.input) || reply.webQuery || reply.attachments[0]?.name || (zh ? "此前的提问" : "Earlier question")),
    preview: plain(replyExcerptPreview(prefix(body)).replace(/\[\[cite:[a-zA-Z0-9_-]*(?:\]\]|\]?$)/g, zh ? "[引用]" : "[Citation]")),
  };
}

export function EarlierReplyList({ trigger, replies, part, previous, select, finish }: Props) {
  const zh = useI18n().locale === "zh";
  const id = useId();
  const { dialog, close, closing } = useAttachmentDialog(trigger, finish);
  useQuoteViewport(dialog);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [query, setQuery] = useState(previous?.query ?? "");
  const [cursor, setCursor] = useState(previous?.index ?? 0);
  const nextPage = useRef<number | null>(null);
  const [limit, setLimit] = useState(previous?.limit ?? pageSize);
  const phrase = useDeferredValue(query.trim());
  const stale = phrase !== query.trim();
  const results = useMemo(() => {
    if (phrase) return searchEarlierReplies(replies, phrase, zh, limit + 1);
    return replies.slice(0, limit + 1).map(reply => summary(reply, part, zh));
  }, [replies, phrase, limit, part, zh]);
  const more = results.length > limit;
  const rows = more ? results.slice(0, limit) : results;
  const active = Math.min(cursor, rows.length - 1);
  const search = replies.length > 1 || replies[0].assistantText.length > 160 || replies[0].input.length > 80;
  const count = rows.length + (more ? "+" : "");
  const status = phrase
    ? zh ? count + " 处匹配" : count + (rows.length === 1 ? " match" : " matches")
    : zh ? replies.length + " 条回复" : replies.length + (replies.length === 1 ? " reply" : " replies");

  useLayoutEffect(() => {
    if (previous && list.current) {
      list.current.scrollTop = previous.scroll;
      list.current.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
    } else if (window.matchMedia("(pointer: fine)").matches) input.current?.focus({ preventScroll: true });
  }, [previous]);

  useLayoutEffect(() => {
    if (nextPage.current === null || stale) return;
    const row = list.current?.querySelector<HTMLElement>('[data-index="' + nextPage.current + '"]');
    nextPage.current = null;
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [limit, stale]);

  function change(value: string) {
    nextPage.current = null;
    setQuery(value);
    setCursor(0);
    setLimit(pageSize);
    if (list.current) list.current.scrollTop = 0;
  }
  function open(index: number) {
    if (stale || closing || !rows[index]) return;
    const { reply, range } = rows[index];
    select({ reply, range, index, query, limit, scroll: list.current?.scrollTop ?? 0 });
  }
  function keys(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && query) {
      event.preventDefault();
      event.stopPropagation();
      change("");
      input.current?.focus({ preventScroll: true });
      return;
    }
    const searching = event.target === input.current;
    if (!searching && !list.current?.contains(event.target as Node)) return;
    if (event.key === "Enter" && searching) {
      event.preventDefault();
      if (!event.repeat) open(active);
    }
    if (stale || !rows.length || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    event.preventDefault();
    const index = (active + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
    setCursor(index);
    const row = list.current?.querySelector<HTMLElement>('[data-index="' + index + '"]');
    if (!searching) row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={id}
    data-closing={closing || undefined} data-searchable={search || undefined} onKeyDown={keys}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header>
      <h2 id={id}>{zh ? "选择上文" : "Choose an earlier reply"}</h2>
      <button type="button" onClick={close}>{zh ? "取消" : "Cancel"}</button>
    </header>
    {search && <div className={styles.search}>
      <Search size={16} aria-hidden />
      <input ref={input} type="search" aria-label={zh ? "搜索上文" : "Search earlier messages"}
        placeholder={zh ? "搜索提问或回复" : "Search questions or replies"}
        maxLength={160} autoComplete="off" spellCheck={false} enterKeyHint="go" value={query}
        aria-controls={id + "-list"} aria-activedescendant={active >= 0 && !stale ? id + "-" + active : undefined}
        onChange={event => change(event.target.value)} />
      <span aria-live="polite">{stale ? "" : status}</span>
      {query && <button type="button" aria-label={zh ? "清空搜索" : "Clear search"}
        onClick={() => { change(""); input.current?.focus(); }}><X size={16} aria-hidden /></button>}
    </div>}
    <ol id={id + "-list"} ref={list} aria-labelledby={id} role="listbox" aria-busy={stale}>
      {rows.map(({ reply, prompt, preview, range }, index) => {
        const current = part?.run_id === reply.runId && (!range || (part.start <= range.start && part.end >= range.end));
        return <li role="presentation" key={reply.runId + "-" + (range?.start ?? "summary")}>
          <button type="button" role="option" id={id + "-" + index} data-earlier-reply={reply.runId}
            data-index={index} aria-current={current || undefined} aria-selected={active === index}
            tabIndex={active === index ? 0 : -1} onFocus={() => setCursor(index)} onClick={() => open(index)}>
            <span>
              <bdi>{current && <strong>{zh ? "当前引用" : "Current quote"}</strong>}<Excerpt {...prompt} /></bdi>
              <bdi><Excerpt {...preview} /></bdi>
            </span>
            <ChevronRight size={16} aria-hidden />
          </button>
        </li>;
      })}
    </ol>
    {!rows.length && <div className={styles.empty}>
      {zh ? "没有找到匹配的上文，试试更短的关键词。" : "No matches. Try a shorter phrase."}
    </div>}
    {more && <button type="button" className={styles.more} disabled={stale} onClick={() => {
      nextPage.current = limit;
      setLimit(value => value + pageSize);
    }}>
      {zh ? "显示更多" : "Show more"}
    </button>}
  </dialog>;
}
