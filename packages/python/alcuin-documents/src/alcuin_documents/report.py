"""Compose independently scoped step replies into a single editable report."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from io import BytesIO
from itertools import count
import re
from typing import Any, Literal
import unicodedata

from docx import Document
from docx.document import Document as DocumentObject
from markdown_it import MarkdownIt
from markdown_it.token import Token

from .export import (
    MAX_EXPORT_CHARS,
    DocumentExportError,
    Locale,
    _CITATION,
    _Citations,
    _add_text,
    _clean,
    _configure,
    _escape,
    _markdown_body,
    _markdown_sources,
    _markdown_tokens,
    _render_blocks,
)


_STATUS_LABELS = {
    "answered": ("已回答", "Answered"),
    "skipped": ("已跳过", "Skipped"),
    "approved": ("已允许，执行结果未确认", "Approved, execution outcome unconfirmed"),
    "denied": ("已拒绝", "Denied"),
    "succeeded": ("执行成功", "Execution succeeded"),
    "failed": ("执行失败", "Execution failed"),
}
_MAX_RECEIPTS = 128
_MAX_FIELD_CHARS = 32_000


@dataclass(frozen=True)
class TaskReportReceipt:
    """Authorized plain text for one question or action, optionally timestamped in UTC."""

    status: Literal["answered", "skipped", "approved", "denied", "succeeded", "failed"]
    prompt: str
    answer: str | None = None
    at: str | None = None


@dataclass(frozen=True)
class TaskReportSection:
    """A selected step's original zero-based position and authorized reply snapshot."""

    ordinal: int
    title: str
    content: str
    citations: Sequence[Mapping[str, Any]]
    receipts: Sequence[TaskReportReceipt] = ()


def _plain_title(value: str) -> str:
    # Preserve literal punctuation in user-supplied titles, including * and <...>.
    value = " ".join(_CITATION.sub("", _clean(value)).split())
    if "](" in value:
        tokens = MarkdownIt("commonmark").parseInline(value)[0]
        value = "".join(
            token.content
            for token in tokens.children or []
            if token.type in {"text", "code_inline", "image"}
        )
    value = re.sub(
        r"<?(?:[a-z][a-z0-9+.-]*://|alcuin-citation:)[^\s>]*>?", "", value, flags=re.I
    )
    value = "".join(
        " " if unicodedata.category(c) in {"Cc", "Cf"} else c for c in value
    )
    return " ".join(value.split())


def _heading(value: str) -> str:
    return _escape(value).replace("#", r"\#").replace("&", "&amp;")


def _receipt_time(value: str | None) -> str:
    if value is None:
        return ""
    if (
        not isinstance(value, str)
        or len(value) > 40
        or not re.fullmatch(
            r"[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|\+00:00)",
            value,
        )
    ):
        raise DocumentExportError("Invalid task report receipt time")
    try:
        instant = datetime.fromisoformat(value)
    except ValueError as exc:
        raise DocumentExportError("Invalid task report receipt time") from exc
    return instant.strftime("%Y-%m-%d %H:%M:%S UTC")


def _receipt_text(value: str) -> str:
    if not isinstance(value, str) or len(value) > _MAX_FIELD_CHARS:
        raise DocumentExportError(
            "Invalid task report receipt text or size limit exceeded"
        )
    value = _clean(value).replace("\r\n", "\n").replace("\r", "\n")
    value = "".join(
        c for c in value if c in "\n\t" or unicodedata.category(c) not in {"Cc", "Cf"}
    )
    if not value.strip():
        raise DocumentExportError("Missing task report receipt text")
    return value


def _validated_receipts(
    sections: Sequence[TaskReportSection], remaining: int
) -> list[tuple[TaskReportSection, list[TaskReportReceipt]]]:
    groups = []
    available = _MAX_RECEIPTS
    for section in sections:
        records = section.receipts
        if not isinstance(records, Sequence) or isinstance(records, (str, bytes)):
            raise DocumentExportError("Invalid task report receipts")
        available -= len(records)
        if available < 0:
            raise DocumentExportError("Too many task report receipts")
        cleaned = []
        for record in records:
            if (
                not isinstance(record, TaskReportReceipt)
                or not isinstance(record.status, str)
                or record.status not in _STATUS_LABELS
                or (record.status == "answered") != (record.answer is not None)
            ):
                raise DocumentExportError("Invalid task report receipt")
            prompt = _receipt_text(record.prompt)
            answer = _receipt_text(record.answer) if record.answer is not None else None
            at = _receipt_time(record.at)
            remaining -= (
                len(record.prompt) + len(record.answer or "") + len(record.at or "")
            )
            if remaining < 0:
                raise DocumentExportError(
                    "Task report exceeds the document export size limit"
                )
            cleaned.append(TaskReportReceipt(record.status, prompt, answer, at))
        if cleaned:
            groups.append((section, cleaned))
    return sorted(groups, key=lambda group: group[0].ordinal)


def _literal_markdown(value: str) -> str:
    # Hard breaks keep multi-line answers in one paragraph. Also neutralize
    # bare URLs and email addresses recognized by extended Markdown readers.
    lines = []
    for line in value.split("\n"):
        escaped = re.sub(r"([\\`*_{}\[\]<>!|&:#=+~$.@)-])", r"\\\1", line)
        escaped = re.sub(
            r"^[ \t]+", lambda m: "".join(f"&#{ord(c)};" for c in m[0]), escaped
        )
        lines.append(escaped or "&#32;")
    return "  \n".join(lines)


def _append_receipts(
    document: DocumentObject | None,
    parts: list[str],
    groups: list[tuple[TaskReportSection, list[TaskReportReceipt]]],
    chinese: bool,
) -> None:
    label = "回答与决定" if chinese else "Answers and decisions"
    if document is None:
        parts.append("## " + label)
    else:
        document.add_heading(label, level=1)
    for section, records in groups:
        heading = _step_heading(section.ordinal, _plain_title(section.title), chinese)
        if document is None:
            parts.append("### " + _heading(heading))
        else:
            document.add_heading(heading, level=2)
        for record in records:
            status = _STATUS_LABELS[record.status][0 if chinese else 1]
            stamp = " · " + record.at if record.at else ""
            if document is None:
                parts.append(f"**{status}**{stamp}")
            else:
                paragraph = document.add_paragraph()
                paragraph.paragraph_format.keep_with_next = True
                _add_text(paragraph, status, bold=True)
                if stamp:
                    _add_text(paragraph, stamp, italic=True)
            question = record.status in ("answered", "skipped")
            prompt_label = (
                ("问题" if chinese else "Question")
                if question
                else ("操作" if chinese else "Action")
            )
            fields = [(prompt_label, record.prompt)]
            if record.answer:
                fields.append(("回答" if chinese else "Answer", record.answer))
            for field, text in fields:
                separator = "：" if chinese else ": "
                if document is None:
                    parts.append(f"**{field}**{separator}{_literal_markdown(text)}")
                else:
                    paragraph = document.add_paragraph()
                    _add_text(paragraph, field + separator, bold=True)
                    _add_text(paragraph, text)


def _step_heading(ordinal: int, name: str, chinese: bool) -> str:
    step = ordinal + 1
    heading = f"第 {step} 步" if chinese else f"Step {step}"
    return heading + " · " + name if name else heading


def _section_body(
    content: str, tokens: list[Token], titles: set[str], markdown: bool
) -> str:
    """Nest top-level reply headings beneath the step, preserving literal blocks."""
    lines = content.splitlines(keepends=True) if markdown else []
    if (
        tokens
        and tokens[0].type == "heading_open"
        and tokens[1].content.strip() in titles
    ):
        if lines and tokens[0].map:
            start, end = tokens[0].map
            lines[start:end] = [""] * (end - start)
        del tokens[:3]

    headings = [
        (token, tokens[i + 1])
        for i, token in enumerate(tokens)
        if token.type == "heading_open" and token.level == 0
    ]
    base = min((int(token.tag[1]) for token, _ in headings), default=1)
    for token, inline in headings:
        level = int(token.tag[1]) - base + 2
        if markdown and token.map:
            start, end = token.map
            prefix = "#" * min(level + 1, 6)
            # A Setext heading can span several lines.
            lines[start] = prefix + " " + " ".join(inline.content.splitlines()) + "\n"
            lines[start + 1 : end] = [""] * (end - start - 1)
        else:
            token.tag = f"h{min(level, 6)}"
    if markdown and tokens and tokens[-1].type == "fence":
        fence = tokens[-1]
        if (
            fence.map
            and fence.map[1] - fence.map[0] == len(fence.content.splitlines()) + 1
        ):
            # An unfinished fence must not consume the next step or the sources.
            lines.append(("" if content.endswith("\n") else "\n") + fence.markup + "\n")
    return "".join(lines)


def export_task_report(
    *,
    title: str,
    sections: Sequence[TaskReportSection],
    locale: Locale,
    output_format: Literal["docx", "md"],
) -> bytes:
    """Export ordered snapshots. Callers authorize each step and filter its citations."""
    if (
        not sections
        or locale not in ("zh", "en")
        or output_format not in ("md", "docx")
    ):
        raise DocumentExportError("Invalid task report request")
    remaining = MAX_EXPORT_CHARS - sum(len(section.content) for section in sections)
    if (
        len(title) > 500
        or any(len(section.title) > 500 for section in sections)
        or remaining < 0
    ):
        raise DocumentExportError("Task report exceeds the document export size limit")

    groups = _validated_receipts(sections, remaining)
    chinese = locale == "zh"
    title = _plain_title(title) or ("任务报告" if chinese else "Task report")
    markdown = output_format == "md"
    document = None
    parts: list[str] = []
    if markdown:
        parts.append("# " + _heading(title))
    else:
        document = Document()
        _configure(document)
        document.core_properties.title = title[:255]
        document.core_properties.author = "Alcuin"
        document.add_heading(title, level=0)

    numbers = count(1)
    sources: list[_Citations] = []
    blocks = 0
    for section in sections:
        name = _plain_title(section.title)
        heading = _step_heading(section.ordinal, name, chinese)
        registry = _Citations(section.citations, locale, report_numbers=numbers)
        content = _clean(section.content).replace("\r\n", "\n").replace("\r", "\n")
        tokens = _markdown_tokens(content)
        blocks += len(tokens)
        if blocks > 50_000:
            raise DocumentExportError(
                "Task report has too many document blocks to export"
            )
        body = _section_body(content, tokens, {name, title, heading}, markdown)
        if document is None:
            parts.append("## " + _heading(heading))
            rendered = _markdown_body(body, registry, standalone_links=True).strip("\n")
            if rendered:
                parts.append(rendered)
        else:
            document.add_heading(heading, level=1)
            _render_blocks(document, tokens, registry)
        if registry.used:
            sources.append(registry)

    if groups:
        _append_receipts(document, parts, groups, chinese)
    if sources:
        label = "引用来源" if chinese else "Sources"
        if document is None:
            parts.append("## " + label)
            parts.append("\n".join(_markdown_sources(reg, chinese) for reg in sources))
        else:
            document.add_heading(label, level=1)
            for registry in sources:
                registry.append_sources(document, heading=False)
    if document is None:
        return ("\n\n".join(parts) + "\n").encode("utf-8")
    target = BytesIO()
    document.save(target)
    return target.getvalue()
