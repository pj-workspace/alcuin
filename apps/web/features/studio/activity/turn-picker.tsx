"use client";

import { ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronRight, ListFilter, Search, X } from "lucide-react";
import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { statusLabel, useI18n } from "@/shared/lib/i18n";
import type { ConversationTurn } from "../thread-session-reducer";
import { activityExchanges } from "./activity-model";
import styles from "./turn-picker.module.css";

type TurnPickerProps = {
  turns: ConversationTurn[];
  index: number;
  onSelect(index: number): void;
};

function question(turn: ConversationTurn, zh: boolean) {
  return (turn.confirmedInput ?? turn.input).trim() || turn.webQuery?.trim()
    || turn.attachments.map(file => file.name).join(zh ? "、" : ", ")
    || turn.taskStep?.title.trim() || (zh ? "本轮对话" : "Conversation turn");
}

const timeOptions = { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" } as const;
const timeFormats = {
  zh: new Intl.DateTimeFormat("zh-CN", timeOptions),
  en: new Intl.DateTimeFormat("en", timeOptions),
};

function Match({ text, term }: { text: string; term: string }) {
  const start = term ? text.toLowerCase().indexOf(term) : -1;
  if (start < 0) return text;
  const before = Array.from(text.slice(0, start));
  return <>{before.length > 18 && "…"}{before.slice(-18).join("")}<mark>{text.slice(start, start + term.length)}</mark>{text.slice(start + term.length)}</>;
}

function TurnLabel({ turn, latest, excerpt, term = "" }: {
  turn: ConversationTurn; latest: boolean; excerpt?: string; term?: string;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const timestamp = Date.parse(turn.createdAt);
  const label = question(turn, zh);
  return <span className={styles.label}>
    <span className={styles.question} dir="auto" title={label}><Match text={label} term={term} /></span>
    {excerpt && <span className={styles.excerpt} dir="auto"><Match text={excerpt} term={term} /></span>}
    <span className={styles.meta}>
      {latest && <span className={styles.latest}>{zh ? "最新" : "Latest"}</span>}
      {Number.isFinite(timestamp) && <time dateTime={turn.createdAt}>
        {timeFormats[locale].format(timestamp)}
      </time>}
      <span>{turn.status === "submitting" ? (zh ? "正在发送" : "Sending") : statusLabel(turn.status, locale)}</span>
    </span>
  </span>;
}

export function TurnPicker({ turns, index, onSelect }: TurnPickerProps) {
  const zh = useI18n().locale === "zh";
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const turn = turns[index];
  if (!turn) return null;
  const label = <TurnLabel turn={turn} latest={turns.length > 1 && index === turns.length - 1} />;
  function close() {
    setOpen(false);
    toggle.current?.focus();
  }
  function select(next: number) {
    if (open || next === 0 || next === turns.length - 1) close();
    if (next !== index) onSelect(next);
  }

  return <div className={styles.picker} onKeyDown={event => {
    if (open && event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }}>
    {turns.length === 1 ? label : <>
      <div className={styles.bar}>
        <button type="button" ref={toggle} className={styles.toggle} aria-label={zh ? "选择轮次" : "Choose turn"}
          aria-describedby={id} aria-expanded={open} aria-controls={open ? id + "-list" : undefined}
          onClick={() => setOpen(!open)}>
          <span id={id} className={styles.current} aria-live="polite">{label}</span>
          <ChevronDown size={15} aria-hidden />
        </button>
        <button type="button" aria-label={zh ? "上一轮" : "Earlier turn"} disabled={index === 0}
          onClick={() => select(index - 1)}><ChevronLeft size={17} aria-hidden /></button>
        <button type="button" aria-label={zh ? "下一轮" : "Later turn"} disabled={index === turns.length - 1}
          onClick={() => select(index + 1)}><ChevronRight size={17} aria-hidden /></button>
      </div>
      {open && <TurnList id={id + "-list"} turns={turns} index={index} onSelect={select} onClose={close} />}
    </>}
  </div>;
}

function TurnList({ id, turns, index, onSelect, onClose }: TurnPickerProps & { id: string; onClose(): void }) {
  const zh = useI18n().locale === "zh";
  const [query, setQuery] = useState("");
  const [filtered, setFiltered] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const rows = useMemo(() => turns.map((turn, position) => ({
    turn, position, text: question(turn, zh).toLowerCase(), exchanges: activityExchanges(turn),
    interactive: turn.events.some(event => event.run_id === turn.runId
      && (event.type.startsWith("input.") || event.type.startsWith("approval."))),
  })).reverse(), [turns, zh]);
  const term = query.trim().toLowerCase();
  const results = rows.flatMap<{ turn: ConversationTurn; position: number; excerpt?: string }>(row => {
    if (filtered && !row.interactive) return [];
    if (row.text.includes(term)) return [row];
    const excerpt = row.exchanges.find(text => text.toLowerCase().includes(term));
    return excerpt ? [{ ...row, excerpt }] : [];
  });

  function navigate(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    const fromSearch = event.target === search.current;
    if (fromSearch && event.key === "Enter" && results.length) {
      event.preventDefault();
      onSelect(results[0].position);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = Array.from(list.current?.querySelectorAll("button") ?? []);
    const current = buttons.findIndex(button => button === event.target);
    if (!fromSearch && current === -1) return;
    event.preventDefault();
    const next = event.key === "ArrowDown" ? current + 1 : fromSearch ? buttons.length - 1 : current - 1;
    (buttons[next] ?? search.current)?.focus();
  }

  return <div id={id} className={styles.menu} onKeyDown={navigate}>
    <div className={styles.bar}>
      <button type="button" aria-label={zh ? "返回" : "Back"} onClick={onClose}><ArrowLeft size={16} aria-hidden /></button>
      <div className={styles.search}>
        <Search size={15} aria-hidden />
        <input ref={search} type="search" autoFocus value={query} onChange={event => setQuery(event.target.value)}
          placeholder={zh ? "搜索提问、回答或调整" : "Search questions, answers or changes"} aria-label={zh ? "搜索轮次" : "Search turns"} />
        {query && <button type="button" aria-label={zh ? "清空搜索" : "Clear search"}
          onClick={() => { setQuery(""); search.current?.focus(); }}><X size={15} aria-hidden /></button>}
      </div>
    </div>
    <button type="button" className={styles.filter} aria-pressed={filtered} onClick={() => setFiltered(!filtered)}>
      <ListFilter size={15} aria-hidden />{zh ? "提问与确认" : "Questions and confirmations"}
    </button>
    <ol ref={list} className={styles.results} aria-label={zh ? "对话轮次" : "Conversation turns"}>
      {results.map(({ turn, position, excerpt }) => <li key={turn.runId}>
        <button type="button" aria-current={position === index || undefined} onClick={() => onSelect(position)}>
          <TurnLabel turn={turn} latest={position === turns.length - 1} term={term} excerpt={excerpt} />
          {position === index && <Check size={16} aria-hidden />}
        </button>
      </li>)}
    </ol>
    {!results.length && <p role="status">{zh ? "没有符合条件的轮次" : "No matching turns"}</p>}
  </div>;
}
