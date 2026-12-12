# `alcuin-documents`

Provider-neutral, bounded parsing and editable document export.

The package recognizes and extracts text from UTF-8 TXT, Markdown, PDF, and DOCX files. It
does not index documents, access Workspaces, invoke models, or persist uploads. Callers inject
`DocumentLimits`, so conversation attachments and governed knowledge ingestion can enforce
different size, extraction, page, and DOCX expansion budgets without duplicating parser code.

PDFs are signature checked, encrypted PDFs are rejected, and page/text extraction is bounded.
DOCX parsing rejects invalid archives, oversized expanded content, missing document bodies, and
XML entity/DOCTYPE declarations. Embedded scripts, macros, relationships, and external resources
are never executed or resolved.

`export_artifact_docx(title=..., content=..., media_type=..., citations=...)` returns DOCX
bytes from Markdown, plain text, or valid JSON. It preserves editable headings, lists,
tables, code, and safe hyperlinks with Letter portrait layout and CJK font fallbacks.
Markdown images remain text descriptions; the exporter never fetches external resources.
HTML artifacts use a separate HTML download path and are rejected by this exporter.

Callers authorize the Artifact and provide only its own Run's citation registry. Exact
`[[cite:ID]]` markers resolve through `citation_id`, keeping registry numbering stable and
adding the used sources once. Unknown IDs stay visible as unavailable sources. Document
and chunk identifiers never imply a PDF page number. Size and table limits bound export
work; unsupported content raises `DocumentExportError`.

`export_artifact_markdown(content, citations=...)` preserves Markdown formatting and
literal code samples while replacing exact citation markers with portable links and a
source list. Knowledge locators stay readable metadata, not invented public links.
Unknown markers are explicitly unavailable. The API uses this path for Markdown
downloads; JSON exports remain literal code, not interpreted citation-bearing text.

DOCX visual verification requires a renderer with CJK fonts installed. Font declarations
in a DOCX do not embed font files. For local bundled LibreOffice QA, use a fontconfig
configuration that can see an installed CJK face (for example Heiti SC on macOS).

`export_task_report(title=..., sections=..., locale=..., output_format=...)` returns
editable DOCX or UTF-8 Markdown bytes (`docx` or `md`, locale `zh` or `en`). Callers
supply authorized, ordered `TaskReportSection(ordinal, title, content, citations)`
snapshots with reply privacy filtering already applied. The original zero-based
ordinal determines the displayed step number. Each step resolves citations only
against its own Run. Numbers follow first use across the report, with a single
localized list of cited sources and unique Word bookmarks.

An optional `receipts` sequence on each section adds an **Answers and decisions**
appendix before the sources. It groups records by original step number and keeps
their order within each step. Empty sections are omitted from the appendix.
With no records the appendix is absent. Callers must authorize and redact each
`TaskReportReceipt(status, prompt, answer=None, at=None)` before export.
Prompts and answers render as literal text without resolving citation markers.
Only `answered` requires and accepts a nonempty answer. Other statuses are
`skipped`, `denied`, `approved` (execution outcome unconfirmed), `succeeded`,
and `failed`. Optional ISO timestamps with seconds and a UTC suffix (`Z` or
`+00:00`) display to the second in UTC.

Reports accept at most 128 records total and 32,000 characters per prompt or
answer. Raw prompts, answers and timestamps share the 1,000,000-character
budget with the step replies. Invalid or oversized records raise
`DocumentExportError`.
