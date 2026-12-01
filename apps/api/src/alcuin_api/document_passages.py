"""Locate a quote in stored extraction text, preserving source character offsets."""

from __future__ import annotations

import re
import unicodedata
from collections import deque
from collections.abc import Iterator
from typing import Any

from pydantic import BaseModel, Field, field_validator

from alcuin_core.contracts import (
    PASSAGE_CONTEXT_CHARS as CONTEXT_CHARS,
    PASSAGE_MATCH_CHARS as MAX_QUOTE_CHARS,
    PASSAGE_SOURCE_CHARS as MAX_SOURCE_CHARS,
)


class PassageRequest(BaseModel):
    quote: str = Field(min_length=1, max_length=MAX_QUOTE_CHARS)
    occurrence: int = Field(default=1, ge=1, strict=True)

    @field_validator("quote")
    @classmethod
    def require_visible_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Quote must contain non-whitespace text")
        return value


class PassageResult(BaseModel):
    start: int | None = None
    end: int | None = None
    total: int = 0
    occurrence: int | None = None
    before: str = ""
    match: str = ""
    after: str = ""
    page_start: int | None = None
    page_end: int | None = None


class PassageSourcePage(BaseModel):
    text: str
    start: int
    end: int
    total: int


def passage_source_page(source: str, start: int) -> PassageSourcePage:
    if not 0 <= start <= len(source):
        raise ValueError("Page offset is outside the extracted text")
    end = min(len(source), start + 2000)
    if end < len(source):
        for separator in ("\n\n", "\n"):
            split = source.rfind(separator, start, end)
            if split >= start:
                end = split + len(separator)
                break
    return PassageSourcePage(text=source[start:end], start=start, end=end, total=len(source))


def _page_at(spans: Any, offset: int) -> tuple[int, int, int] | None:
    if isinstance(spans, (list, tuple)):
        for span in spans:
            if (isinstance(span, (list, tuple)) and len(span) == 3
                    and all(type(value) is int for value in span)):
                number, start, end = span
                if number >= 1 and 0 <= start <= offset < end:
                    return number, start, end
    return None


_WHITESPACE = re.compile(r"\s+")
# PDF extraction may indent or pad a visual line with spaces (including ideographic spaces).
_SINGLE_LINE_BREAK = re.compile(r"[ \t\u3000]*(?:\r\n?|\n)[ \t\u3000]*")


def _is_han(char: str) -> bool:
    return char == "〇" or unicodedata.name(char, "").startswith(
        ("CJK UNIFIED IDEOGRAPH-", "CJK COMPATIBILITY IDEOGRAPH-")
    )


def _search_chars(text: str, pdf: bool) -> Iterator[tuple[int, str]]:
    cursor = 0
    for whitespace in _WHITESPACE.finditer(text):
        start, end = whitespace.span()
        for index in range(cursor, start):
            yield index, text[index]
        if not (
            pdf and start > 0 and end < len(text)
            and _is_han(text[start - 1]) and _is_han(text[end])
            and _SINGLE_LINE_BREAK.fullmatch(text, start, end)
        ):
            yield start, " "
        cursor = end
    for index in range(cursor, len(text)):
        yield index, text[index]


def locate_passage(
    source: str, request: PassageRequest, page_spans: Any = None, *, pdf: bool = False
) -> PassageResult:
    pattern = "".join(char for _, char in _search_chars(request.quote.strip(), pdf))
    # KMP counts overlapping matches in linear time even for repetitive text.
    prefix = [0] * len(pattern)
    length = 0
    for index in range(1, len(pattern)):
        while length and pattern[index] != pattern[length]:
            length = prefix[length - 1]
        if pattern[index] == pattern[length]:
            length += 1
        prefix[index] = length

    offsets: deque[int] = deque(maxlen=len(pattern))
    total = length = 0
    selected = None
    for index, char in _search_chars(source, pdf):
        offsets.append(index)
        while length and char != pattern[length]:
            length = prefix[length - 1]
        if char == pattern[length]:
            length += 1
        if length == len(pattern):
            total += 1
            if total == request.occurrence:
                selected = offsets[0], index + 1
            length = prefix[length - 1]

    if not total:
        return PassageResult()
    if selected is None:
        raise ValueError("Occurrence exceeds the number of matching passages")
    start, end = selected
    return PassageResult(
        total=total, occurrence=request.occurrence,
        **passage_excerpt(source, start, end, page_spans, pdf=pdf),
    )


def citation_excerpt_offset(match: str) -> int:
    """Keep a visible citation even if a long selection starts with blank lines."""
    return 0 if match[:1200].strip() else len(match) - len(match.lstrip())


def passage_excerpt(source: str, start: int, end: int, page_spans: Any = None, *, pdf: bool = False) -> dict:
    if not 0 <= start < end <= len(source):
        raise ValueError("Passage range is outside the extracted text")
    match = source[start:end]
    if len(match) > MAX_QUOTE_CHARS:
        normalized = []
        for _, char in _search_chars(match, pdf):
            if len(normalized) == MAX_QUOTE_CHARS:
                raise ValueError("Passage exceeds the quoted text limit")
            normalized.append(char)
        match = "".join(normalized)
    if not match.strip():
        raise ValueError("Passage must contain visible text")
    first_page = _page_at(page_spans, start)
    last_page = _page_at(page_spans, end - 1)
    context_start = first_page[1] if first_page else 0
    context_end = last_page[2] if last_page else len(source)
    return dict(
        start=start, end=end,
        before=source[max(context_start, start - CONTEXT_CHARS):start],
        match=match,
        after=source[end:min(context_end, end + CONTEXT_CHARS)],
        page_start=first_page[0] if first_page else None,
        page_end=last_page[0] if last_page else None,
    )
