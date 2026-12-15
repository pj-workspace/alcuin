"use client";

import { Check, ChevronRight, CircleAlert, CircleMinus, Clock3, History, ListChecks, ShieldCheck, X } from "lucide-react";
import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { useAttachmentDialog } from "../attachments/use-attachment-dialog";
import motion from "../attachments/attachment-dialog-motion.module.css";
import { actionFields, approvalPreviewTitle, type ApprovalRecord } from "./approval-model";
import { ProposalNavigation, ProposalState } from "./proposal-navigation";
import { ActionValue, ChangeSummary } from "./approval-changes";
import styles from "./approval-review.module.css";

export type ApprovalOrigin = { message: string } | { goal: string; step: string };
type Props = { record: ApprovalRecord; origin?: ApprovalOrigin };

export function ApprovalReview({ revisionIndex, ...props }: Props & { revisionIndex?: number }) {
  const zh = useI18n().locale === "zh";
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const pending = props.record.state === "pending";
  const title = pending ? (zh ? "核对请求" : "Review request") : (zh ? "操作记录" : "Action history");
  const Icon = pending ? ListChecks : History;
  return <>
    <button type="button" aria-haspopup="dialog" className={revisionIndex ? styles.result : styles.review}
      onClick={event => setTrigger(event.currentTarget)}>
      {revisionIndex ? <>
        {zh ? `第 ${revisionIndex} 次调整` : `Change ${revisionIndex}`}
        <ProposalState record={props.record} /><ChevronRight size={13} aria-hidden />
      </> : <><Icon aria-hidden size={15} />{title}</>}
    </button>
    {trigger && createPortal(<ReviewSheet {...props} trigger={trigger} onClose={() => setTrigger(null)} />, document.body)}
  </>;
}

function OriginalText({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const zh = useI18n().locale === "zh";
  const id = useId();
  const long = text.length > 220 || text.split("\n").length > 5;
  return <>
    <p id={id} className={styles.original} data-clamped={long && !expanded} dir="auto">{text}</p>
    {long && <button type="button" className={styles.more} aria-expanded={expanded} aria-controls={id}
      onClick={() => setExpanded(!expanded)}>
      {expanded ? (zh ? "收起" : "Show less") : (zh ? "查看全文" : "Show full text")}
    </button>}
  </>;
}

function Stamp({ date }: { date?: string }) {
  const { locale } = useI18n();
  if (!date || !Number.isFinite(Date.parse(date))) return null;
  const time = new Date(date);
  const lang = locale === "zh" ? "zh-CN" : "en-US";
  return <time dateTime={date} title={time.toLocaleString(lang)}>{time.toLocaleString(lang, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  })}</time>;
}

function ActionHistory({ record }: { record: ApprovalRecord }) {
  const { locale, t } = useI18n();
  const zh = locale === "zh";
  const allowed = record.decision === "approved";
  const Decision = allowed ? ShieldCheck : CircleMinus;
  const completed = record.state === "succeeded" || record.state === "failed";
  const Outcome = completed ? (record.state === "succeeded" ? Check : CircleAlert) : Clock3;
  return <ol className={styles.history} aria-label={zh ? "确认与执行" : "Decision and outcome"}>
    <li data-stage="request">
      <Clock3 aria-hidden size={16} />
      <span>{record.state === "pending" ? (zh ? "等待你确认" : "Waiting for you") : (zh ? "发起确认" : "Requested approval")}</span>
      <Stamp date={record.requestedAt} />
    </li>
    {record.decision && <li data-stage="decision">
      <Decision aria-hidden size={16} />
      <span>{allowed ? (zh ? "你允许了这一次操作" : "You allowed this once") : t("You declined this action")}</span>
      <Stamp date={record.decidedAt} />
      {record.note && <p dir="auto">{t("Your reason")} · {record.note}</p>}
      {record.correction && <p dir="auto">{t("Your change request")} · {record.correction}</p>}
    </li>}
    {record.state !== "denied" && record.state !== "pending" &&
      <li data-stage="outcome" data-outcome={record.state}>
        <Outcome aria-hidden size={16} />
        <span>{completed ? t(record.state === "succeeded" ? "Action completed" : "Action failed")
          : record.state === "approved" ? (zh ? "等待执行结果" : "Waiting for the outcome")
          : (zh ? "执行结果未确认" : "Outcome unconfirmed")}</span>
        {completed && <Stamp date={record.completedAt} />}
      </li>}
  </ol>;
}

function ReviewSheet({ record: initial, origin, trigger, onClose }: Props & {
  trigger: HTMLButtonElement; onClose(): void;
}) {
  const { locale, t } = useI18n();
  const zh = locale === "zh";
  const id = useId();
  const { dialog, closing, close } = useAttachmentDialog(trigger, onClose);
  const [choice, setChoice] = useState({ id: initial.id, direction: 0 });
  const series = initial.series;
  const selected = series?.findIndex(item => item.id === choice.id) ?? -1;
  const index = selected >= 0 ? selected : series?.findIndex(item => item.id === initial.id) ?? -1;
  const record = series?.[index] ?? initial;
  const panelId = id + "-proposal";
  const labels = record.labels?.[locale];
  const action = labels?.title || approvalPreviewTitle(record.title, record.tool) || t("Action details");
  const fields = actionFields(record, locale);
  const namedFields = fields.filter(field => field.label !== field.key && (record.revision || labels?.fields?.[field.key]));
  return <dialog ref={dialog} aria-labelledby={id} className={styles.sheet + " " + motion.dialog}
    data-closing={closing || undefined} data-approval-review={record.id} data-linked={series ? true : undefined}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}
    onKeyDown={event => event.stopPropagation()}>
    <div>
      <header>
        <h2 id={id}>{record.state === "pending" ? (zh ? "核对请求" : "Review request") : (zh ? "操作记录" : "Action history")}</h2>
        <button type="button" onClick={close} aria-label={zh ? "关闭" : "Close"}><X size={18} aria-hidden /></button>
      </header>
      {series && <ProposalNavigation series={series} selected={index} panelId={panelId}
        onSelect={next => {
          if (next !== index) setChoice({ id: series[next].id, direction: Math.sign(next - index) });
        }} />}
      <div key={record.id} className={styles.content} tabIndex={0} id={panelId}
        role={series ? "tabpanel" : undefined} aria-labelledby={series ? panelId + "-tab-" + index : undefined}
        data-direction={choice.direction}>
        {record.state !== "pending" && <ActionHistory record={record} />}
        <section>
          <h3>{t("Action details")}</h3>
          <p className={styles.action} dir="auto">{action}</p>
          {record.revision && <ChangeSummary revision={record.revision} fields={fields} />}
          {fields.length > 0 && <dl>
            {fields.map(field => <div key={field.key} data-change={field.change}>
              <dt>{field.label}</dt>
              <dd><ActionValue field={field} /></dd>
            </div>)}
          </dl>}
          {record.partial && <p className={styles.warning}><CircleAlert aria-hidden size={15} />
            {zh ? "部分操作内容无法显示。" : "Some action details are hidden."}</p>}
          {record.tool && <details className={styles.technical}>
            <summary><ChevronRight size={14} aria-hidden />{zh ? "工具信息" : "Tool information"}</summary>
            <p className={styles.tool}>{zh ? "工具" : "Tool"}<bdi>{record.tool}</bdi></p>
            {namedFields.map(field => <p key={field.key} className={styles.tool}>
              <bdi>{field.label}</bdi><code>{field.key}</code>
            </p>)}
          </details>}
        </section>
        {origin && "message" in origin ? <section>
          <h3>{zh ? "你的原话" : "Your message"}</h3>
          <OriginalText text={origin.message} />
          {record.revision && <>
            <h3>{record.correction ? (zh ? "上一次调整要求" : "Previous change request") : t("Your change request")}</h3>
            <OriginalText text={record.revision.instruction} />
          </>}
        </section> : origin && "goal" in origin ? <section>
          <h3>{zh ? "任务目标" : "Task goal"}</h3>
          <OriginalText text={origin.goal} />
          <h3>{zh ? "对应步骤" : "Task step"}</h3>
          <p dir="auto">{origin.step}</p>
        </section> : <section>
          <h3>{zh ? "请求来源" : "Request origin"}</h3>
          <p>{record.source === "form" ? (zh ? "由扩展表单发起" : "Submitted from an extension form")
            : record.source === "task" ? (zh ? "由任务步骤发起" : "Requested by a task step")
            : (zh ? "无法核对原消息" : "Original message unavailable")}</p>
        </section>}
        {record.revision && !(origin && "message" in origin) && <section>
          <h3>{t("Your change request")}</h3>
          <OriginalText text={record.revision.instruction} />
        </section>}
        {record.state === "pending" && <ActionHistory record={record} />}
      </div>
      <footer>
        <button type="button" onClick={close}>{initial.state === "pending"
          ? (zh ? "返回确认" : "Back to confirmation") : (zh ? "返回" : "Back")}</button>
      </footer>
    </div>
  </dialog>;
}
