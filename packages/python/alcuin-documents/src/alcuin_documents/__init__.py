"""Bounded, provider-neutral document parsing contracts."""

from .parser import (
    DocumentLimits,
    DocumentParseError,
    DocumentParser,
    DocumentTooLargeError,
    FileDocumentParser,
    ParsedDocument,
    UnsupportedDocumentError,
)
from .export import (
    DOCX_MEDIA_TYPE,
    DocumentExportError,
    citation_markers_in_range,
    export_artifact_docx,
    export_artifact_markdown,
    without_citation_markers,
)
from .report import TaskReportReceipt, TaskReportSection, export_task_report

__all__ = [
    "TaskReportReceipt",
    "TaskReportSection",
    "export_task_report",
    "DOCX_MEDIA_TYPE",
    "DocumentExportError",
    "citation_markers_in_range",
    "export_artifact_docx",
    "export_artifact_markdown",
    "without_citation_markers",
    "DocumentLimits",
    "DocumentParseError",
    "DocumentParser",
    "DocumentTooLargeError",
    "FileDocumentParser",
    "ParsedDocument",
    "UnsupportedDocumentError",
]
