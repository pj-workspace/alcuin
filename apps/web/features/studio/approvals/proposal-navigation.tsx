"use client";

import { Check, CircleAlert, CircleHelp, CircleMinus, Clock3 } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { useI18n } from "@/shared/lib/i18n";
import type { ApprovalRecord } from "./approval-model";
import styles from "./proposal-navigation.module.css";

const outcomes = {
  pending: [Clock3, "待确认", "Pending"],
  approved: [Clock3, "等结果", "Awaiting result"],
  denied: [CircleMinus, "已拒绝", "Declined"],
  succeeded: [Check, "已执行", "Completed"],
  failed: [CircleAlert, "执行失败", "Failed"],
  unavailable: [CircleHelp, "未确认", "Unconfirmed"],
} as const;

export function ProposalState({ record }: { record: ApprovalRecord }) {
  const [Icon, zh, en] = outcomes[record.state];
  const { locale } = useI18n();
  return <span className={styles.outcome} data-proposal-state={record.state}>
    <Icon size={13} aria-hidden />{locale === "zh" ? zh : en}
  </span>;
}

export function ProposalNavigation({ series, selected, panelId, onSelect }: {
  series: ApprovalRecord[];
  selected: number;
  panelId: string;
  onSelect(index: number): void;
}) {
  const zh = useI18n().locale === "zh";
  const tablist = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = tablist.current;
    const tab = list?.children[selected];
    if (list && tab instanceof HTMLElement && list.scrollWidth > list.clientWidth) {
      // Reveal the active tab within this strip without scrolling the conversation behind the sheet.
      const offset = tab.offsetLeft - (list.clientWidth - tab.offsetWidth) / 2;
      list.scrollTo({ left: offset, behavior: "instant" });
    }
  }, [selected, series.length]);

  return <div ref={tablist} role="tablist" aria-label={zh ? "提议与执行结果" : "Proposals and outcomes"} className={styles.tabs}
    onKeyDown={event => {
      const last = series.length - 1;
      const index = event.key === "Home" ? 0 : event.key === "End" ? last
        : event.key === "ArrowLeft" ? (selected || series.length) - 1
        : event.key === "ArrowRight" ? (selected + 1) % series.length : null;
      if (index === null) return;
      event.preventDefault();
      onSelect(index);
      const tab = event.currentTarget.children[index];
      if (tab instanceof HTMLElement) tab.focus({ preventScroll: true });
    }}>
    {series.map((record, index) => <button type="button" role="tab" key={record.id}
      id={panelId + "-tab-" + index} aria-selected={selected === index} aria-controls={panelId}
      tabIndex={selected === index ? 0 : -1} onClick={() => onSelect(index)}>
      <span>{index === 0 ? (zh ? "最初提议" : "Original") : (zh ? `第 ${index} 次调整` : `Change ${index}`)}</span>
      <ProposalState record={record} />
    </button>)}
  </div>;
}
