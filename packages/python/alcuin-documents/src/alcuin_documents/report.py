"""Compose independently scoped step replies into a single editable report."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from io import BytesIO
from itertools import count
import re
from typing import Any, Literal
import unicodedata

from docx import Document
from markdown_it import MarkdownIt
from markdown_it.token import Token

from .export import (
    MAX_EXPORT_CHARS,
    DocumentExportError,
    Locale,
    _CITATION,
    _Citations,
    _clean,
    _configure,
    _escape,
    _markdown_body,
    _markdown_sources,
    _markdown_tokens,
    _render_blocks,
)


@dataclass(frozen=True)
class TaskReportSection:
    """A selected step's original zero-based position and authorized reply snapshot."""

    ordinal: int
    title: str
    content: str
    citations: Sequence[Mapping[str, Any]]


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
    if (
        len(title) > 500
        or any(len(section.title) > 500 for section in sections)
        or sum(len(section.content) for section in sections) > MAX_EXPORT_CHARS
    ):
        raise DocumentExportError("Task report exceeds the document export size limit")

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
        step = section.ordinal + 1
        name = _plain_title(section.title)
        heading = f"第 {step} 步" if chinese else f"Step {step}"
        if name:
            heading += " · " + name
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
