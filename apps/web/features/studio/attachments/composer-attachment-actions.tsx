"use client";

import { Quote, ScanText } from "lucide-react";
import { useI18n } from "@/shared/lib/i18n";

type Props = {
  hasDocuments: boolean;
  canTranscribeImages: boolean;
  disabled: boolean;
  onChoose: (instruction: string) => void;
};

export function ComposerAttachmentActions({ hasDocuments, canTranscribeImages, disabled, onChoose }: Props) {
  const { locale } = useI18n();
  if (!hasDocuments && !canTranscribeImages) return null;
  const zh = locale === "zh";
  return <div className="composer-source-actions">
    {hasDocuments && <button type="button" className="button secondary" disabled={disabled} onClick={() => onChoose(zh
      ? "请根据附件回答我的问题。如果没有具体问题，请提炼关键结论。每条结论注明文件名，并在下方用引用块逐字摘录一小段依据。材料没有说明的地方，请指出。"
      : "Answer my question using the attached files, or summarize their key findings if I haven’t asked a question. Under each finding, name the file and put a short, exact passage in a blockquote. Point out anything the files leave open."
    )}><Quote size={14} aria-hidden="true" />{zh ? "引用原文" : "Quote sources"}</button>}
    {canTranscribeImages && <button type="button" className="button secondary" disabled={disabled} onClick={() => onChoose(zh
      ? "请按图片分别抄录可见文字，保留原有段落和顺序。无法辨认的文字标注为［不清晰］，不确定的读法标注为［不确定］。"
      : "Transcribe the visible text from each image separately, preserving paragraph breaks and reading order. Mark unreadable text as [illegible] and uncertain readings as [uncertain]."
    )}><ScanText size={14} aria-hidden="true" />{zh ? "提取图片文字" : "Extract text"}</button>}
  </div>;
}
