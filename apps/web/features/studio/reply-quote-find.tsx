import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { createReplyRangeFinder } from "./reply-text-search";
import styles from "./reply-quote-picker.module.css";

type Props = {
  text: string;
  input: RefObject<HTMLInputElement | null>;
  zh: boolean;
  initialQuery?: string;
  start: number;
  end: number;
  disabled: boolean;
  selectMatch(range: { start: number; end: number }): void;
  close(): void;
};

export function ReplyQuoteFind({ text, input, zh, initialQuery, start, end, disabled, selectMatch, close }: Props) {
  const find = useMemo(() => createReplyRangeFinder(text), [text]);
  const [{ query, matches }, setSearch] = useState(() => ({
    query: initialQuery ?? "", matches: find(initialQuery ?? ""),
  }));
  // Keep the chosen occurrence when a sentence contains the phrase twice.
  const [anchor, setAnchor] = useState(start);
  const position = anchor >= start && anchor < end ? anchor : start;
  const index = matches.findIndex(match => match.start >= position);
  const atMatch = index >= 0 && matches[index].end <= end;
  useLayoutEffect(() => {
    // A result from the earlier-reply list already selected its text. Don't
    // summon the keyboard or reset it to the first hit on that path.
    if (!initialQuery) input.current?.focus({ preventScroll: true });
  }, [input, initialQuery]);

  function move(delta: number) {
    if (!matches.length || disabled) return;
    const next = (index < 0 ? 0 : index) + (delta > 0 && !atMatch ? 0 : delta);
    const hit = matches[(next + matches.length) % matches.length];
    setAnchor(hit.start);
    selectMatch(hit);
  }

  return <div className={styles.find} onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "Enter" && event.target === input.current) {
      event.preventDefault();
      event.stopPropagation();
      move(event.shiftKey ? -1 : 1);
    }
  }}>
    <Search size={16} aria-hidden />
    <input ref={input} value={query} type="search" disabled={disabled} maxLength={160} autoComplete="off"
      spellCheck={false} enterKeyHint="next" aria-label={zh ? "查找回复内容" : "Find in reply"}
      placeholder={zh ? "查找回复内容" : "Find in reply"}
      onChange={event => {
        const value = event.target.value;
        const hits = find(value);
        setSearch({ query: value, matches: hits });
        setAnchor(hits[0]?.start ?? 0);
        if (value.trim()) selectMatch(hits[0] ?? { start: 0, end: 0 });
      }} />
    <span aria-live="polite">{!query.trim() ? null : matches.length
      ? (atMatch ? index + 1 + " / " : "") + matches.length
      : zh ? "无匹配" : "No matches"}</span>
    <button type="button" disabled={disabled || !matches.length} onClick={() => move(-1)}
      aria-label={zh ? "上一处" : "Previous match"}><ChevronUp size={18} aria-hidden /></button>
    <button type="button" disabled={disabled || !matches.length} onClick={() => move(1)}
      aria-label={zh ? "下一处" : "Next match"}><ChevronDown size={18} aria-hidden /></button>
    <button type="button" disabled={disabled} onClick={close} aria-label={zh ? "关闭查找" : "Close find"}>
      <X size={16} aria-hidden />
    </button>
  </div>;
}
