"use client";

import { ChevronRight, FileText, LoaderCircle } from "lucide-react";
import { useI18n } from "@/shared/lib/i18n";
import type { OpenTaskArtifact, TaskDocument } from "./task-artifact-model";

export type TaskDocumentListProps = {
  documents: TaskDocument[];
  openingArtifactId?: string | null;
  onOpenArtifact: OpenTaskArtifact;
};

export function TaskDocumentList({ documents, onOpenArtifact, openingArtifactId, stepTitles, showHeading = true }: TaskDocumentListProps & {
  showHeading?: boolean;
  stepTitles?: ReadonlyMap<string, string>;
}) {
  const { locale } = useI18n();
  if (!documents.length) return null;
  const action = locale === "zh" ? "阅读 / 编辑" : "Read / edit";
  const opening = locale === "zh" ? "正在打开…" : "Opening…";
  return <section className="task-documents">
    <h4 className={showHeading ? undefined : "visually-hidden"}>{locale === "zh" ? "生成的文档" : "Generated documents"}</h4>
    <ul className="task-evidence-list">{documents.map(doc => {
      const busy = openingArtifactId === doc.artifactId;
      const stepTitle = stepTitles?.get(doc.stepId);
      return <li key={JSON.stringify([doc.stepId, doc.artifactId])}>
        <button type="button" className="task-evidence-open task-artifact-open" aria-busy={busy}
          data-artifact-id={doc.artifactId} data-step-id={doc.stepId}
          onClick={event => onOpenArtifact(doc.artifactId, event.currentTarget)}>
          <span className="task-document-icon"><FileText size={16} aria-hidden /></span>
          <span className="task-evidence-copy">
            <strong>{doc.title || (locale === "zh" ? "文档" : "Document")}</strong>
            {stepTitle && <span>{stepTitle}</span>}
          </span>
          <span className="task-document-action">{busy ? opening : action}
            {busy ? <LoaderCircle className="task-document-spinner" size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
          </span>
        </button>
      </li>;
    })}</ul>
  </section>;
}
