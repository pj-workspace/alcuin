"""Editable DOCX export of text Artifacts, without loading external resources."""

from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping, Sequence
from io import BytesIO
import json
import re
from typing import Any, Literal
from urllib.parse import quote, urlsplit

from docx import Document
from docx.document import Document as DocumentObject
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor
from docx.text.paragraph import Paragraph
from markdown_it import MarkdownIt
from markdown_it.rules_inline import autolink, image, link
from markdown_it.rules_inline.state_inline import StateInline
from markdown_it.token import Token


DOCX_MEDIA_TYPE = (
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
)
MAX_EXPORT_CHARS = 1_000_000
_CITATION = re.compile(r"\[\[cite:([A-Za-z0-9][A-Za-z0-9._:-]{0,199})\]\]")
_STUDIO_MARKER = re.compile(r"\[\[cite:([A-Za-z0-9_-]{1,128})\]\]")
_CITATION_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,199}")
_PRIVATE_LOCATORS = ("answer://", "attachment://", "conversation://", "knowledge://")
_CITATION_LINKS = ("alcuin-citation:", "#alcuin-citation-")
Locale = Literal["en", "zh"]
_INVALID_XML = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")


class DocumentExportError(ValueError):
    """The Artifact cannot be exported through the supported text document path."""


def citation_markers_in_range(content: str, start: int, end: int) -> list[dict]:
    """Locate complete Studio prose markers in a selection, relative to its code points."""
    if not 0 <= start < end <= len(content) or content.find("[[cite:", start, end) < 0:
        return []

    def capture(state: StateInline, silent: bool) -> bool:
        if silent or state.linkLevel:
            return False
        match = _STUDIO_MARKER.match(state.src, state.pos, state.posMax)
        if not match:
            return False
        # The inner [cite:id] can itself be a shortcut reference.
        if f"CITE:{match[1].upper()}" in state.env.get("references", {}):
            return False
        token = state.push("alcuin_citation", "", 0)
        token.meta["offset"] = state.pos
        state.pos = match.end()
        return True

    parser = MarkdownIt("commonmark")
    # Give real links (including [[cite:id]](url)) priority. Image alt text is
    # parsed separately into nested children, which we intentionally never visit.
    parser.inline.ruler.after("link", "alcuin_citation", capture)
    lines = [0, *(m.end() for m in re.finditer(r"\r\n?|\n", content)), len(content)]
    result = []
    for block in parser.parse(content):
        if block.type != "inline" or not block.map:
            continue
        left, right = block.map
        if lines[left] >= end or lines[right] <= start:
            continue
        offsets = {t.meta["offset"] for t in block.children or [] if t.type == "alcuin_citation"}
        if not offsets:
            continue
        # CommonMark strips block prefixes and normalizes newlines, but preserves
        # every marker spelling in inline source. Pair even the literal occurrences
        # so identical IDs inside and outside code map to the correct original span.
        original = _STUDIO_MARKER.finditer(content, lines[left], lines[right])
        for local, raw in zip(_STUDIO_MARKER.finditer(block.content), original):
            if local.start() in offsets and start <= raw.start() and raw.end() <= end:
                result.append({
                    "start": raw.start() - start,
                    "end": raw.end() - start,
                    "citation_id": raw[1],
                })
    return result


def without_citation_markers(content: str) -> str:
    """Drop run-local prose markers from quoted Markdown while preserving literal examples."""
    if "[[cite:" not in content:
        return content
    return _rewrite_markdown_markers(content, lambda _identifier: "", None)


def _rewrite_markdown_markers(
    content: str, marker: Callable[[str], str], registry: _Citations | None,
    *, standalone_links: bool = False,
) -> str:
    def inline(value: str) -> str:
        # Let CommonMark identify actual text. A global substitution would corrupt
        # code, existing link destinations/labels, escaped syntax or HTML attributes.
        replacements: list[tuple[int, int, str]] = []
        state = StateInline(value, parser, environment, [])

        def capture(current: StateInline, silent: bool) -> bool:
            # Link-label lookahead must keep CommonMark's bracket nesting intact.
            if silent:
                return False
            match = _CITATION.match(current.src, current.pos, current.posMax)
            if match is None:
                return False
            if current is state and current.linkLevel == 0:
                replacements.append((match.start(), match.end(), marker(match[1])))
            token = current.push("text", "", 0)
            token.content = match.group()
            current.pos = match.end()
            return True

        def capture_link(rule):
            def parse(current: StateInline, silent: bool) -> bool:
                start, first_token = current.pos, len(current.tokens)
                if not rule(current, silent):
                    return False
                if registry is None or silent or current is not state or current.linkLevel:
                    return True
                # CommonMark owns link syntax, including reference lookups, titles,
                # nested emphasis and autolinks. Capture its original source span.
                token = next(t for t in current.tokens[first_token:] if t.type in {"link_open", "image"})
                href = token.attrGet("src" if rule is image else "href") or ""
                if href.lower().startswith((*_PRIVATE_LOCATORS, *_CITATION_LINKS)):
                    identifier = registry.link_id(href)
                    replacement = marker(identifier) if identifier else registry.unresolved_locator(href)
                    replacements.append((start, current.pos, replacement))
                else:
                    # Reference definitions are document-global in Markdown. Inline
                    # each step's own destinations before composing the report.
                    if standalone_links and token.meta.get("label"):
                        left = start + int(rule is image)
                        right = parser.helpers.parseLinkLabel(current, left) + 1
                        title = str(token.attrGet("title") or "").replace("&", "&amp;").replace('"', "&quot;")
                        suffix = f' "{title}"' if title else ""
                        replacements.append((right, current.pos, f"(<{href}>{suffix})"))
                    identifier = registry.link_id(href)
                    if identifier and rule is not image:
                        replacements.append((current.pos, current.pos, " " + marker(identifier)))
                return True
            return parse

        parser.inline.ruler.at("link", capture_link(link))
        parser.inline.ruler.at("autolink", capture_link(autolink))
        parser.inline.ruler.at("image", capture_link(image))
        parser.inline.ruler.at("alcuin_citation", capture)
        parser.inline.tokenize(state)
        parts: list[str] = []
        cursor = 0
        for start, end, replacement in replacements:
            parts.extend((value[cursor:start], replacement))
            cursor = end
        parts.append(value[cursor:])
        return "".join(parts)

    lines = content.splitlines(keepends=True)
    parser = MarkdownIt("commonmark", {"inline_definitions": True, "store_labels": standalone_links})
    environment: dict[str, Any] = {}
    blocks = parser.parse(content, environment)
    parser.inline.ruler.before("link", "alcuin_citation", lambda _state, _silent: False)
    parts: list[str] = []
    cursor = 0
    for token in blocks:
        skip_definition = registry is not None and token.type == "definition" and (
            standalone_links or token.meta["url"].lower().startswith((*_PRIVATE_LOCATORS, *_CITATION_LINKS))
        )
        if not token.map or (token.type != "inline" and not skip_definition):
            continue
        start, end = token.map
        if start < cursor:
            continue
        parts.append("".join(lines[cursor:start]))
        if not skip_definition:
            parts.append(inline("".join(lines[start:end])))
        cursor = end
    parts.append("".join(lines[cursor:]))
    return "".join(parts)


def export_artifact_markdown(
    content: str, *, citations: Sequence[Mapping[str, Any]] = (),
    locale: Locale | None = None, incomplete_notice: str | None = None,
) -> str:
    """Keep Markdown source intact while making exact evidence markers portable."""
    if len(content) > MAX_EXPORT_CHARS:
        raise DocumentExportError("Artifact exceeds the document export limit")
    registry = _Citations(citations, locale)

    result = _markdown_body(content, registry)
    if incomplete_notice:
        result = f"> {_escape(incomplete_notice)}\n\n" + result
    if not registry.used:
        return result
    chinese = locale == "zh" if locale else bool(re.search(r"[\u4e00-\u9fff]", content))
    heading = "引用来源" if chinese else "Sources"
    return result.rstrip() + f"\n\n## {heading}\n\n" + _markdown_sources(registry, chinese) + "\n"


def _escape(value: object) -> str:
    single_line = re.sub(r"\s+", " ", _clean(value)).strip()
    return re.sub(r"([\\`*_{}\[\]<>])", r"\\\1", single_line)


def _markdown_body(content: str, registry: _Citations, *, standalone_links: bool = False) -> str:
    def marker(identifier: str) -> str:
        record = registry.records.get(identifier)
        if record is None:
            return registry.unresolved(identifier)
        number = registry.use(identifier)
        href = _source_url(record)
        if href:
            return f"[{number}](<{quote(href, safe='/:?&=#@!$%()*+,;[]')}>)"
        return f"[{number}]"

    return _rewrite_markdown_markers(content, marker, registry, standalone_links=standalone_links)


def _markdown_sources(registry: _Citations, chinese: bool) -> str:
    references = []
    include_excerpts = registry.has_used_reference()
    for identifier in registry.used_ids():
        record = registry.records[identifier]
        private_label = _private_source_label(record, chinese)
        if private_label:
            references.append(f"- [{registry.numbers[identifier]}] {private_label}")
            continue
        label = _escape(record.get("label") or record.get("title") or identifier)
        quoted_source = _is_attachment(record) or _is_conversation(record) or _is_knowledge(record)
        href = _source_url(record)
        details = _source_details(record, chinese, registry.locale)
        if details:
            label += " · " + _escape(details)
        reference = f"- [{registry.numbers[identifier]}] {label}"
        if href:
            reference += f" — <{quote(href, safe='/:?&=#@!$%()*+,;[]')}>"
        retrieved_at = record.get("retrieved_at")
        if retrieved_at:
            reference += f" · {_escape(retrieved_at)}"
        snippet = record.get("snippet")
        if (quoted_source or include_excerpts) and isinstance(snippet, str) and snippet.strip():
            escape_line = _quoted_excerpt_line if quoted_source else _escape
            quotation = "\n".join(f"  > {escape_line(line)}" for line in snippet.splitlines())
            reference += "\n\n" + quotation + "\n"
        references.append(reference)
    return "\n".join(references)


def _quoted_excerpt_line(line: str) -> str:
    """Render the saved text literally inside a Markdown blockquote."""
    text = re.sub(r"([\\`*_{}\[\]<>!|])", r"\\\1", _clean(line))
    text = re.sub(r"&(?=#?[A-Za-z0-9]+;)", r"\\&", text)
    text = re.sub(r"^([#=+~-])", r"\\\1", text)
    text = re.sub(r"^(\d{1,9})([.)])(?=\s|$)", r"\1\\\2", text)
    # Literal indentation and trailing spaces must not become code or a hard break.
    return re.sub(r"^[ \t]+|[ \t]+$", lambda m: "".join(f"&#{ord(c)};" for c in m[0]), text)


def _private_source_label(record: Mapping[str, Any], chinese: bool) -> str | None:
    metadata = record.get("metadata")
    locator = str(record.get("locator") or record.get("url") or "")
    kind = metadata.get("kind") if isinstance(metadata, Mapping) else None
    # A damaged snapshot must never turn a quoted AI reply into a user
    # confirmation, an exportable conversation excerpt, or a public URL.
    if (record.get("source") == "answer_quote" or kind == "answer_quote"
            or locator.lower().startswith("conversation://answer-quote/")):
        return "回答时引用的 AI 回复" if chinese else "AI reply quoted with the answer"
    if kind == "human_answer" or locator.lower().startswith("answer:"):
        return "已确认的回答" if chinese else "Confirmed answer"
    return None


def _is_attachment(record: Mapping[str, Any]) -> bool:
    metadata = record.get("metadata")
    locator = str(record.get("locator") or record.get("url") or "")
    return (isinstance(metadata, Mapping) and metadata.get("kind") == "attachment"
            or locator.lower().startswith("attachment:"))


def _is_conversation(record: Mapping[str, Any]) -> bool:
    metadata = record.get("metadata")
    locator = str(record.get("locator") or record.get("url") or "")
    return (isinstance(metadata, Mapping) and metadata.get("kind") == "conversation_message"
            or locator.lower().startswith("conversation:"))


def _conversation_details(record: Mapping[str, Any], *, zh: bool) -> str:
    metadata = record.get("metadata")
    if not isinstance(metadata, Mapping):
        return ""
    roles = {"user": "用户" if zh else "User", "assistant": "助手" if zh else "Assistant"}
    role = roles.get(str(metadata.get("role")), "")
    date = metadata.get("message_created_at")
    return " · ".join(value for value in (role, date) if isinstance(value, str) and value)


def _is_knowledge(record: Mapping[str, Any]) -> bool:
    metadata = record.get("metadata")
    return (isinstance(metadata, Mapping) and metadata.get("kind") == "knowledge"
            or str(record.get("locator") or "").lower().startswith("knowledge://"))


def _source_url(record: Mapping[str, Any]) -> str | None:
    if _private_source_label(record, chinese=False) or _is_attachment(record) or _is_conversation(record):
        return None
    locator = record.get("locator") or record.get("url")
    if _is_knowledge(record):
        metadata = record.get("metadata")
        locator = metadata.get("source_uri") if isinstance(metadata, Mapping) else None
    href = _safe_link(str(locator or ""))
    return href if href and href.lower().startswith(("https://", "http://")) else None


def _locator_key(value: str) -> str | tuple[str, str, int | None, str, str] | None:
    if value.lower().startswith(_PRIVATE_LOCATORS):
        return value
    safe = _safe_link(value)
    if not safe:
        return None
    parsed = urlsplit(safe)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return None
    try:
        port = parsed.port
    except ValueError:
        return None
    if port == (443 if parsed.scheme == "https" else 80):
        port = None
    # A fragment identifies a passage on the same page; the query can identify a different document.
    return parsed.scheme, parsed.hostname, port, parsed.path or "/", parsed.query


def _source_details(record: Mapping[str, Any], chinese: bool, locale: Locale | None) -> str:
    if _is_conversation(record):
        return _conversation_details(record, zh=chinese)
    metadata = record.get("metadata")
    meta = metadata if isinstance(metadata, Mapping) else {}
    first = meta.get("page_start") or meta.get("page_number") or meta.get("page") or record.get("page")
    last = meta.get("page_end")
    if type(first) is not int or first < 1:
        return ""
    multiple = type(last) is int and last > first
    pages = f"{first}–{last}" if multiple else str(first)
    if locale == "zh":
        return f"第 {pages} 页"
    return ("pp. " if multiple else "p. ") + pages


def _clean(value: object) -> str:
    return _INVALID_XML.sub("", str(value or ""))


def _safe_link(value: str) -> str | None:
    value = value.strip()
    if any(ord(character) < 32 for character in value):
        return None
    try:
        url = urlsplit(value)
        if (
            url.scheme in {"http", "https"}
            and url.hostname
            and not url.username
            and not url.password
        ):
            return value
        if url.scheme == "mailto" and url.path and "@" in url.path:
            return value
    except ValueError:
        pass
    return None


def _set_font(properties, *, monospace: bool = False) -> None:
    fonts = properties.find(qn("w:rFonts"))
    if fonts is None:
        fonts = OxmlElement("w:rFonts")
        properties.insert(0, fonts)
    # Theme font attributes take precedence over explicit faces in Word/LibreOffice.
    for attribute in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):
        fonts.attrib.pop(qn(f"w:{attribute}"), None)
    fonts.set(qn("w:ascii"), "Consolas" if monospace else "Arial")
    fonts.set(qn("w:hAnsi"), "Consolas" if monospace else "Arial")
    fonts.set(qn("w:eastAsia"), "Noto Sans CJK SC")


def _configure(document: DocumentObject) -> None:
    section = document.sections[0]
    section.page_width = Inches(8.5)
    section.page_height = Inches(11)
    section.top_margin = section.bottom_margin = Inches(0.85)
    section.left_margin = section.right_margin = Inches(1)
    normal = document.styles["Normal"]
    normal.font.name = "Arial"
    normal.font.size = Pt(11)
    normal.font.color.rgb = RGBColor.from_string("222222")
    normal.paragraph_format.line_spacing = 1.2
    normal.paragraph_format.space_after = Pt(8)
    _set_font(normal.element.get_or_add_rPr())
    for name, size in (
        ("Title", 26),
        ("Heading 1", 19),
        ("Heading 2", 15),
        ("Heading 3", 12),
    ):
        style = document.styles[name]
        style.font.size = Pt(size)
        style.font.bold = True
        style.font.underline = False
        style.font.color.rgb = RGBColor(0, 0, 0)
        paragraph_properties = style.element.get_or_add_pPr()
        for border in list(paragraph_properties.findall(qn("w:pBdr"))):
            paragraph_properties.remove(border)
        style.paragraph_format.space_before = Pt(16 if name != "Title" else 0)
        style.paragraph_format.space_after = Pt(7)
        style.paragraph_format.keep_with_next = True
        _set_font(style.element.get_or_add_rPr())
    for level in range(4, 10):
        style = document.styles[f"Heading {level}"]
        style.font.color.rgb = RGBColor(0, 0, 0)
        _set_font(style.element.get_or_add_rPr())


def _add_text(
    paragraph: Paragraph,
    text: str,
    *,
    bold=False,
    italic=False,
    strike=False,
    code=False,
) -> None:
    run = paragraph.add_run(_clean(text))
    run.bold = bold
    run.italic = italic
    run.font.strike = strike
    _set_font(run._r.get_or_add_rPr(), monospace=code)
    if code:
        run.font.size = Pt(9)
        shading = OxmlElement("w:shd")
        shading.set(qn("w:fill"), "F1F2F4")
        run._r.get_or_add_rPr().append(shading)


def _hyperlink(
    paragraph: Paragraph, label: str, href: str, *, bold=False, italic=False
) -> None:
    safe = _safe_link(href)
    if safe is None:
        _add_text(paragraph, label, bold=bold, italic=italic)
        return
    from docx.opc.constants import RELATIONSHIP_TYPE

    relation = paragraph.part.relate_to(
        safe, RELATIONSHIP_TYPE.HYPERLINK, is_external=True
    )
    link = OxmlElement("w:hyperlink")
    link.set(qn("r:id"), relation)
    run = OxmlElement("w:r")
    properties = OxmlElement("w:rPr")
    _set_font(properties)
    color = OxmlElement("w:color")
    color.set(qn("w:val"), "2451D1")
    properties.append(color)
    if bold:
        properties.append(OxmlElement("w:b"))
    if italic:
        properties.append(OxmlElement("w:i"))
    run.append(properties)
    text = OxmlElement("w:t")
    text.set(qn("xml:space"), "preserve")
    text.text = _clean(label)
    run.append(text)
    link.append(run)
    paragraph._p.append(link)


class _Citations:
    def __init__(
        self, records: Sequence[Mapping[str, Any]], locale: Locale | None = None,
        *, report_numbers: Iterator[int] | None = None,
    ) -> None:
        self.locale = locale
        self.report_numbers = report_numbers
        self.records: dict[str, Mapping[str, Any]] = {}
        self.used: set[str] = set()
        self.ambiguous: set[str] = set()
        self.numbers: dict[str, int] = {}
        for record in records:
            identifier = record.get("citation_id")
            if not isinstance(identifier, str) or not _CITATION_ID.fullmatch(
                identifier
            ):
                continue
            self.numbers.setdefault(identifier, len(self.numbers) + 1)
            if identifier in self.ambiguous:
                continue
            previous = self.records.get(identifier)
            if previous is not None and previous != record:
                # Conflicting duplicate IDs are not evidence. Identical event
                # replay is harmless, but choosing the first conflicting source
                # would confidently attribute a claim to an arbitrary document.
                self.ambiguous.add(identifier)
                self.records.pop(identifier)
            else:
                self.records[identifier] = record

        self.locator_ids: dict[str | tuple[str, str, int | None, str, str], list[str]] = {}
        for identifier, record in self.records.items():
            locator = str(record.get("locator") or record.get("url") or "")
            key = _locator_key(locator)
            if key is not None:
                self.locator_ids.setdefault(key, []).append(identifier)

    def use(self, identifier: str) -> int:
        if self.report_numbers is not None and identifier not in self.used:
            self.numbers[identifier] = next(self.report_numbers)
        self.used.add(identifier)
        return self.numbers[identifier]

    def used_ids(self) -> list[str]:
        return sorted(self.used, key=self.numbers.__getitem__)

    def has_used_reference(self) -> bool:
        return any(
            self.records[key].get("source_run_id") and self.records[key].get("source_event_id")
            for key in self.used
        )

    def _locator_ids(self, href: str) -> list[str]:
        key = _locator_key(href)
        return self.locator_ids.get(key, []) if key is not None else []

    def link_id(self, href: str) -> str | None:
        for prefix in _CITATION_LINKS:
            if href.lower().startswith(prefix):
                identifier = href[len(prefix):]
                return identifier if _CITATION_ID.fullmatch(identifier) else None
        matches = self._locator_ids(href)
        return matches[0] if len(matches) == 1 else None

    def unresolved_locator(self, href: str) -> str:
        return self.unresolved("", ambiguous=len(self._locator_ids(href)) > 1)

    def unresolved(self, identifier: str, *, ambiguous: bool = False) -> str:
        ambiguous = ambiguous or identifier in self.ambiguous
        if self.locale == "en":
            reason = "Ambiguous source" if ambiguous else "Source unavailable"
        else:
            reason = "来源不明确" if ambiguous else "来源未提供"
        return f"[{reason}: {identifier}]" if identifier else f"[{reason}]"

    def word_marker(self, paragraph: Paragraph, identifier: str) -> None:
        if identifier not in self.records:
            _add_text(paragraph, self.unresolved(identifier))
            return
        number = self.use(identifier)
        link = OxmlElement("w:hyperlink")
        link.set(qn("w:anchor"), f"AlcuinSource_{number}")
        run = paragraph.add_run(f"[{number}]")
        run.font.color.rgb = RGBColor.from_string("2451D1")
        run.font.superscript = True
        link.append(run._r)
        paragraph._p.append(link)

    def resolve(self, text: str) -> str:
        def citation(match: re.Match[str]) -> str:
            identifier = match.group(1)
            if identifier not in self.records:
                return self.unresolved(identifier)
            return f"[{self.use(identifier)}]"

        return _CITATION.sub(citation, text)

    def append_sources(self, document: DocumentObject, *, heading: bool = True) -> None:
        if not self.used:
            return
        chinese = any(re.search(r"[\u4e00-\u9fff]", str(record.get("label", "")))
                      for record in self.records.values())
        if self.locale:
            chinese = self.locale == "zh"
        if heading:
            document.add_heading("引用来源" if chinese else "Sources", level=1)
        include_excerpts = self.has_used_reference()
        for identifier in self.used_ids():
            number = self.numbers[identifier]
            record = self.records[identifier]
            private_label = _private_source_label(record, chinese)
            label = private_label or str(
                record.get("label")
                or record.get("title")
                or record.get("source")
                or identifier
            )
            paragraph = document.add_paragraph()
            start = OxmlElement("w:bookmarkStart")
            start.set(qn("w:id"), str(number))
            start.set(qn("w:name"), f"AlcuinSource_{number}")
            paragraph._p.append(start)
            _add_text(paragraph, f"[{number}] {label}")
            end = OxmlElement("w:bookmarkEnd")
            end.set(qn("w:id"), str(number))
            paragraph._p.append(end)
            if private_label:
                continue
            quoted_source = _is_attachment(record) or _is_conversation(record) or _is_knowledge(record)
            details = _source_details(record, chinese, self.locale)
            if details:
                _add_text(paragraph, " · " + details)
            href = _source_url(record)
            if href:
                paragraph.add_run(" — ")
                _hyperlink(paragraph, href, href)
            if record.get("retrieved_at"):
                _add_text(paragraph, f" · {record['retrieved_at']}")
            snippet = record.get("snippet")
            if (quoted_source or include_excerpts) and isinstance(snippet, str) and snippet.strip():
                _add_text(document.add_paragraph(style="Quote" if quoted_source else None), snippet)


def _inline(
    paragraph: Paragraph, tokens: Sequence[Token], citations: _Citations
) -> None:
    bold = italic = strike = False
    href: str | None = None
    for token in tokens:
        if token.type in {"strong_open", "strong_close"}:
            bold = token.type.endswith("open")
        elif token.type in {"em_open", "em_close"}:
            italic = token.type.endswith("open")
        elif token.type in {"s_open", "s_close"}:
            strike = token.type.endswith("open")
        elif token.type == "link_open":
            href = token.attrGet("href") or ""
            if href.lower().startswith((*_CITATION_LINKS, *_PRIVATE_LOCATORS)):
                identifier = citations.link_id(href)
                if identifier:
                    citations.word_marker(paragraph, identifier)
                else:
                    _add_text(paragraph, citations.unresolved_locator(href))
        elif token.type == "link_close":
            if href and not href.lower().startswith((*_CITATION_LINKS, *_PRIVATE_LOCATORS)):
                identifier = citations.link_id(href)
                if identifier:
                    _add_text(paragraph, " ")
                    citations.word_marker(paragraph, identifier)
            href = None
        elif href is not None and href.lower().startswith((*_CITATION_LINKS, *_PRIVATE_LOCATORS)):
            continue
        elif token.type == "alcuin_citation":
            citations.word_marker(paragraph, token.content)
        elif token.type in {"softbreak", "hardbreak"}:
            paragraph.add_run().add_break()
        elif token.type == "image":
            # Preserve the description as editable text; never fetch remote media.
            src = token.attrGet("src") or ""
            if src.lower().startswith((*_CITATION_LINKS, *_PRIVATE_LOCATORS)):
                identifier = citations.link_id(src)
                if identifier:
                    citations.word_marker(paragraph, identifier)
                else:
                    _add_text(paragraph, citations.unresolved_locator(src))
            else:
                _add_text(paragraph, f"[Image: {token.content}]", italic=True)
        elif token.type in {"text", "code_inline", "html_inline"}:
            text = token.content
            if href is not None:
                _hyperlink(paragraph, text, href, bold=bold, italic=italic)
            else:
                _add_text(
                    paragraph,
                    text,
                    bold=bold,
                    italic=italic,
                    strike=strike,
                    code=token.type == "code_inline",
                )


def _numbering(
    document: DocumentObject, *, ordered: bool, depth: int, start: int
) -> int:
    root = document.part.numbering_part.element
    abstract_ids = [
        int(node.get(qn("w:abstractNumId")))
        for node in root.findall(qn("w:abstractNum"))
    ]
    abstract_id = max(abstract_ids, default=-1) + 1
    abstract = OxmlElement("w:abstractNum")
    abstract.set(qn("w:abstractNumId"), str(abstract_id))
    level = OxmlElement("w:lvl")
    level.set(qn("w:ilvl"), "0")
    for tag, value in (
        ("start", str(start)),
        ("numFmt", "decimal" if ordered else "bullet"),
        ("lvlText", "%1." if ordered else "•"),
    ):
        item = OxmlElement(f"w:{tag}")
        item.set(qn("w:val"), value)
        level.append(item)
    properties = OxmlElement("w:pPr")
    indent = OxmlElement("w:ind")
    indent.set(qn("w:left"), str(360 * depth))
    indent.set(qn("w:hanging"), "240")
    properties.append(indent)
    level.append(properties)
    abstract.append(level)
    root.append(abstract)
    return int(root.add_num(abstract_id).numId)


def _apply_number(paragraph: Paragraph, number_id: int) -> None:
    properties = paragraph._p.get_or_add_pPr()
    number = OxmlElement("w:numPr")
    for tag, value in (("ilvl", "0"), ("numId", str(number_id))):
        item = OxmlElement(f"w:{tag}")
        item.set(qn("w:val"), value)
        number.append(item)
    properties.append(number)
    paragraph.paragraph_format.space_after = Pt(4)


def _table(
    document: DocumentObject, tokens: Sequence[Token], citations: _Citations
) -> None:
    rows: list[list[list[Token]]] = []
    row: list[list[Token]] = []
    for token in tokens:
        if token.type == "tr_open":
            row = []
        elif token.type in {"th_open", "td_open"}:
            row.append([])
        elif token.type == "inline" and row:
            row[-1].extend(token.children or [])
        elif token.type == "tr_close":
            rows.append(row)
    if not rows:
        return
    columns = max(len(row) for row in rows)
    if columns > 40 or len(rows) * columns > 20_000:
        raise DocumentExportError("Artifact table exceeds the Word export size limit")
    table = document.add_table(rows=len(rows), cols=columns)
    table.autofit = False
    weights = []
    for column_index in range(columns):
        lengths = [
            sum(len(token.content) for token in row[column_index])
            for row in rows
            if column_index < len(row)
        ]
        weights.append(max(10, min(60, sum(lengths) / max(1, len(lengths)))))
    for column, weight in zip(table.columns, weights, strict=True):
        column.width = Inches(6.5 * weight / sum(weights))
    properties = table._tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        item = OxmlElement(f"w:{edge}")
        for name, value in (("val", "single"), ("sz", "4"), ("color", "D9D9D9")):
            item.set(qn(f"w:{name}"), value)
        borders.append(item)
    properties.append(borders)
    margins = OxmlElement("w:tblCellMar")
    for edge in ("top", "left", "bottom", "right"):
        item = OxmlElement(f"w:{edge}")
        item.set(qn("w:w"), "100" if edge in {"top", "bottom"} else "120")
        item.set(qn("w:type"), "dxa")
        margins.append(item)
    properties.append(margins)
    table.rows[0]._tr.get_or_add_trPr().append(OxmlElement("w:tblHeader"))
    for row_index, row in enumerate(rows):
        for column_index, cell_tokens in enumerate(row):
            cell = table.cell(row_index, column_index)
            cell.width = table.columns[column_index].width
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            paragraph = cell.paragraphs[0]
            paragraph.paragraph_format.space_after = Pt(0)
            _inline(paragraph, cell_tokens, citations)
            if row_index == 0:
                for run in paragraph.runs:
                    run.bold = True
                shading = OxmlElement("w:shd")
                shading.set(qn("w:fill"), "F3F4F6")
                cell._tc.get_or_add_tcPr().append(shading)
    spacer = document.add_paragraph()
    spacer.paragraph_format.space_after = Pt(3)
    spacer.paragraph_format.space_before = Pt(0)
    spacer.paragraph_format.line_spacing = Pt(3)


def _word_citation(state: StateInline, silent: bool) -> bool:
    if state.linkLevel or silent:
        return False
    match = _CITATION.match(state.src, state.pos, state.posMax)
    if not match:
        return False
    state.push("alcuin_citation", "", 0).content = match[1]
    state.pos = match.end()
    return True


def _markdown_tokens(content: str) -> list[Token]:
    parser = (
        MarkdownIt("commonmark", {"html": True})
        .enable("table")
        .enable("strikethrough")
    )
    parser.inline.ruler.before("link", "alcuin_citation", _word_citation)
    return parser.parse(content)


def _markdown(
    document: DocumentObject, content: str, citations: _Citations, *, title: str
) -> None:
    tokens = _markdown_tokens(content)
    if (
        len(tokens) >= 3
        and tokens[0].type == "heading_open"
        and tokens[0].tag == "h1"
        and tokens[1].type == "inline"
        and tokens[1].content.strip() == title.strip()
        and tokens[2].type == "heading_close"
    ):
        tokens = tokens[3:]
    if len(tokens) > 50_000:
        raise DocumentExportError("Artifact has too many document blocks to export")
    _render_blocks(document, tokens, citations)


def _render_blocks(document: DocumentObject, tokens: Sequence[Token], citations: _Citations) -> None:
    paragraph: Paragraph | None = None
    lists: list[dict[str, Any]] = []
    quote_depth = 0
    index = 0
    while index < len(tokens):
        token = tokens[index]
        if token.type in {"bullet_list_open", "ordered_list_open"}:
            lists.append(
                {
                    "number_id": _numbering(
                        document,
                        ordered=token.type == "ordered_list_open",
                        depth=len(lists) + 1,
                        start=int(token.attrGet("start") or 1),
                    ),
                    "pending": False,
                }
            )
        elif token.type in {"bullet_list_close", "ordered_list_close"}:
            lists.pop()
        elif token.type == "list_item_open":
            lists[-1]["pending"] = True
        elif token.type == "blockquote_open":
            quote_depth += 1
        elif token.type == "blockquote_close":
            quote_depth -= 1
        elif token.type in {"paragraph_open", "heading_open"}:
            paragraph = (
                document.add_heading(level=min(int(token.tag[1:]), 6))
                if token.type == "heading_open"
                else document.add_paragraph()
            )
            if lists:
                if lists[-1]["pending"]:
                    _apply_number(paragraph, lists[-1]["number_id"])
                    lists[-1]["pending"] = False
                else:
                    paragraph.paragraph_format.left_indent = Inches(0.25 * len(lists))
            if quote_depth:
                paragraph.paragraph_format.left_indent = Inches(0.3 * quote_depth)
        elif token.type == "inline" and paragraph is not None:
            _inline(paragraph, token.children or [], citations)
        elif token.type in {"paragraph_close", "heading_close"}:
            paragraph = None
        elif token.type in {"fence", "code_block"}:
            code = document.add_paragraph()
            _add_text(code, token.content.rstrip("\n"), code=True)
            code.paragraph_format.line_spacing = 1.05
            code.paragraph_format.space_before = Pt(6)
            code.paragraph_format.space_after = Pt(10)
        elif token.type == "table_open":
            end = index + 1
            while end < len(tokens) and tokens[end].type != "table_close":
                end += 1
            _table(document, tokens[index + 1 : end], citations)
            index = end
        elif token.type == "html_block":
            _add_text(document.add_paragraph(), token.content.rstrip("\n"))
        elif token.type == "hr":
            document.add_paragraph("―" * 24)
        index += 1


def export_artifact_docx(
    *,
    title: str,
    content: str,
    media_type: str = "text/markdown",
    citations: Sequence[Mapping[str, Any]] = (),
    locale: Locale | None = None,
    incomplete_notice: str | None = None,
) -> bytes:
    """Export editable text, headings, lists, tables and links using current-Run citations.

    ``citations`` must already be scoped to the Artifact's Run by the caller. The
    exporter resolves exact citation IDs only and never guesses references by position.
    HTML has a separate download path and is deliberately rejected here.
    """
    if media_type not in {"text/markdown", "text/plain", "application/json"}:
        raise DocumentExportError("This artifact type does not support Word export")
    if len(content) > MAX_EXPORT_CHARS or len(title) > 500:
        raise DocumentExportError("Artifact exceeds the Word export size limit")
    document = Document()
    _configure(document)
    document.core_properties.title = _clean(title)[:255]
    document.core_properties.author = "Alcuin"
    document.add_heading(_clean(title) or "Untitled", level=0)
    if incomplete_notice:
        document.add_paragraph(_clean(incomplete_notice), style="Subtitle")
    source_map = _Citations(citations, locale)
    content = _clean(content)
    if media_type == "text/markdown":
        _markdown(document, content, source_map, title=title)
    elif media_type == "application/json":
        try:
            content = json.dumps(json.loads(content), ensure_ascii=False, indent=2)
        except (ValueError, RecursionError) as exc:
            raise DocumentExportError("Artifact content is not valid JSON") from exc
        _add_text(document.add_paragraph(), content, code=True)
    else:
        for line in content.split("\n"):
            _add_text(document.add_paragraph(), source_map.resolve(line))
    source_map.append_sources(document)
    target = BytesIO()
    document.save(target)
    return target.getvalue()
