from __future__ import annotations

from io import BytesIO
from zipfile import ZipFile

from docx import Document
from docx.oxml.ns import qn
from lxml import etree
from markdown_it import MarkdownIt
import pytest

from alcuin_documents import DocumentExportError, export_artifact_docx
from alcuin_documents.export import MAX_EXPORT_CHARS, export_artifact_markdown


def test_markdown_export_keeps_format_and_portable_sources_without_touching_code():
    content = (
        "## 中文结论\n\n真实 [[cite:s2]] 与 [证据](alcuin-citation:s1)。"
        "未知 [[cite:s9]]，`[[cite:s1]]` 是示例。\n\n"
        "~~~text\n[[cite:s1]]\n~~~\n\n    [[cite:s1]]\n"
    )
    output = export_artifact_markdown(
        content,
        citations=[
            {
                "citation_id": "s1",
                "label": "来源一",
                "locator": "https://example.com/a",
            },
            {
                "citation_id": "s2",
                "label": "知识",
                "locator": "knowledge://document/chunk",
            },
        ],
    )
    assert "真实 [2] 与 [1](<https://example.com/a>)。" in output
    assert "[来源未提供: s9]" in output
    assert "`[[cite:s1]]`" in output
    assert "~~~text\n[[cite:s1]]\n~~~\n\n    [[cite:s1]]" in output
    assert "- [1] 来源一 — <https://example.com/a>" in output
    assert "- [2] 知识" in output and "knowledge://" not in output


def test_markdown_export_escapes_labels_and_refuses_unsafe_links():
    output = export_artifact_markdown(
        "[[cite:s1]]",
        citations=[
            {
                "citation_id": "s1",
                "label": "[bad](javascript:alert(1))",
                "locator": "javascript:alert(1)",
            },
        ],
    )
    assert "[1](" not in output
    assert r"\[bad\](javascript:alert(1))" in output
    literal = "``a ` [[cite:s1]]`` and `[[cite:s2]]`"
    assert export_artifact_markdown(literal) == literal


@pytest.mark.parametrize(
    "literal",
    [
        "`[[cite:s1]]` and ``code ` [[cite:s1]]``",
        "[Existing [[cite:s1]]](https://example.com/target)",
        "[Existing](https://example.com/?q=[[cite:s1]])",
        "![Example [[cite:s1]]](https://example.com/image.png)",
        '<span title="[[cite:s1]]">example</span>',
        r"\[[cite:s1]]",
        "~~~text\n[[cite:s1]]\n~~~",
        "    [[cite:s1]]",
    ],
)
def test_markdown_citations_preserve_literal_syntax_without_registering_sources(
    literal,
):
    record = {"citation_id": "s1", "label": "Source", "locator": "https://source.test"}
    assert export_artifact_markdown(literal, citations=[record]) == literal


def test_markdown_citations_respect_paragraph_boundaries_and_escaped_backticks():
    record = {"citation_id": "s1", "label": "Source", "locator": "https://source.test"}
    output = export_artifact_markdown(
        "` unmatched\n\nReal [[cite:s1]]\n\nend `\n\n"
        "\\`Real [[cite:s1]]` also [[cite:s1]]\n\n"
        "[Reference][ref]\n\n[ref]: https://example.com/?q=[[cite:s1]]\n",
        citations=[record],
    )
    assert "Real [1](<https://source.test>)" in output
    assert (
        "\\`Real [1](<https://source.test>)` also [1](<https://source.test>)" in output
    )
    assert "[ref]: https://example.com/?q=[[cite:s1]]" in output
    assert output.count("- [1] Source") == 1


def test_conflicting_ids_never_resolve_to_the_first_source_in_markdown_or_docx():
    first = {"citation_id": "s1", "label": "First", "locator": "https://first.test"}
    second = {"citation_id": "s1", "label": "Second", "locator": "https://second.test"}
    third = {"citation_id": "s2", "label": "Valid", "locator": "https://valid.test"}
    records = [first, second, first, third, third]
    content = "Conflicting [[cite:s1]], valid [[cite:s2]], unknown [[cite:s9]]."
    markdown = export_artifact_markdown(content, citations=records)
    _, _, xml = _export(content, citations=records)
    for output in [markdown, _text(xml)]:
        assert "[来源不明确: s1]" in output
        assert "[来源未提供: s9]" in output
        assert "[2] Valid" in output
        assert "First" not in output and "Second" not in output
        assert "first.test" not in output and "second.test" not in output
    assert markdown.count("- [2] Valid") == 1


def test_invalid_ids_are_not_coerced_or_matched_by_position():
    content = "[[cite:1]] [[cite:s1]] [[cite:S1]] [[cite:s1.extra]]"
    records = [
        {"citation_id": 1, "label": "Number"},
        {"id": "s1", "label": "Event alias"},
        {"citation_id": " s1 ", "label": "Whitespace alias"},
    ]
    markdown = export_artifact_markdown(content, citations=records)
    assert "来源未提供: 1" in markdown
    assert "来源未提供: s1" in markdown
    assert "来源未提供: S1" in markdown
    assert "来源未提供: s1.extra" in markdown
    assert "## Sources" not in markdown


def test_markdown_source_labels_cannot_inject_additional_blocks():
    output = export_artifact_markdown(
        "[[cite:s1]]",
        citations=[{"citation_id": "s1", "label": "Title\n\n# Injected\n- list"}],
    )
    assert "\n# Injected" not in output
    assert "- [1] Title # Injected - list" in output


def _export(content: str, **kwargs):
    data = export_artifact_docx(title="Alcuin 工作简报", content=content, **kwargs)
    archive = ZipFile(BytesIO(data))
    document = etree.fromstring(archive.read("word/document.xml"))
    return data, archive, document


def _text(xml) -> str:
    return "".join(xml.itertext())


def test_markdown_exports_editable_headings_numbered_lists_table_and_code() -> None:
    data, archive, xml = _export(
        "# 调研结论\n\n一段 **粗体**、*强调* 与 `code`。\n\n"
        "3. 收集材料\n4. 形成结论\n   - 引用来源\n\n"
        "| 项目 | 结果 |\n| --- | --- |\n| 文档 | 可编辑 |\n\n"
        "```python\nprint('hello')\n```"
    )
    doc = Document(BytesIO(data))
    assert any(
        paragraph.style.name == "Heading 1" and paragraph.text == "调研结论"
        for paragraph in doc.paragraphs
    )
    assert doc.tables[0].cell(1, 1).text == "可编辑"
    assert "print('hello')" in _text(xml)
    assert xml.findall(f".//{qn('w:numPr')}")
    assert xml.findall(f".//{qn('w:tblHeader')}")
    assert xml.findall(f".//{qn('w:tblCellMar')}")
    borders = xml.findall(f".//{qn('w:tblBorders')}/*")
    assert len(borders) == 6
    assert all(border.get(qn("w:color")) == "D9D9D9" for border in borders)
    numbering = etree.fromstring(archive.read("word/numbering.xml"))
    assert any(
        element.get(qn("w:val")) == "3"
        for element in numbering.findall(f".//{qn('w:start')}")
    )
    assert not any(name.startswith("word/media/") for name in archive.namelist())


def test_export_uses_letter_portrait_black_headings_and_cjk_font() -> None:
    _, archive, xml = _export("# 一级\n\n## 二级\n\n中文与English正文。")
    size = xml.find(f".//{qn('w:pgSz')}")
    assert size.get(qn("w:w")) == "12240"
    assert size.get(qn("w:h")) == "15840"
    assert any(
        font.get(qn("w:eastAsia")) == "Noto Sans CJK SC"
        for font in xml.findall(f".//{qn('w:rFonts')}")
    )
    styles = etree.fromstring(archive.read("word/styles.xml"))
    for identifier in ["Title", "Heading1", "Heading2", "Heading3"]:
        style = next(
            node
            for node in styles.findall(qn("w:style"))
            if node.get(qn("w:styleId")) == identifier
        )
        assert style.find(f"{qn('w:rPr')}/{qn('w:color')}").get(qn("w:val")) == "000000"
        assert style.find(f"{qn('w:pPr')}/{qn('w:pBdr')}") is None
        fonts = style.find(f"{qn('w:rPr')}/{qn('w:rFonts')}")
        assert not any("theme" in key.lower() for key in fonts.attrib)


def test_known_citations_keep_registry_numbering_dedupe_sources_and_show_unknowns() -> (
    None
):
    _, _, xml = _export(
        "先用第二来源 [[cite:s2]]，后用第一来源 [[cite:s1]]。重复 [[cite:s2]]；未知 [[cite:s9]]。",
        citations=[
            {
                "citation_id": "s1",
                "label": "来源一",
                "locator": "https://example.com/one",
            },
            {
                "citation_id": "s2",
                "label": "来源二",
                "locator": "https://example.com/two",
            },
            {
                "citation_id": "s3",
                "label": "未引用来源",
                "locator": "https://example.com/unused",
            },
        ],
    )
    text = _text(xml)
    assert (
        "先用第二来源 [2]，后用第一来源 [1]。重复 [2]；未知 [来源未提供: s9]。" in text
    )
    assert text.count("[1] 来源一") == 1
    assert text.count("[2] 来源二") == 1
    assert "未引用来源" not in text
    assert "[[cite:" not in text
    assert text.index("[1] 来源一") < text.index("[2] 来源二")


def test_citation_ids_never_fall_back_to_event_ids_or_guess_pdf_pages() -> None:
    _, _, xml = _export(
        "证据 [[cite:s1]] 与 [[cite:evt1]]。",
        citations=[
            {
                "citation_id": "s1",
                "label": "Manual.pdf",
                "metadata": {"chunk_index": 12, "document_id": "doc_1"},
            },
            {"id": "evt1", "label": "Unidentified event"},
        ],
    )
    text = _text(xml)
    assert "[来源未提供: evt1]" in text
    assert "p. 12" not in text
    assert "Manual.pdf" in text
    assert "Unidentified event" not in text


def test_external_images_are_not_loaded_and_only_safe_hyperlinks_are_created() -> None:
    _, archive, xml = _export(
        "[Public source](https://example.com/source)\n\n"
        "![Remote chart](https://example.com/image.png)\n\n"
        "[unsafe](file:///etc/passwd)\n\n<script>alert('x')</script>",
    )
    relationships = etree.fromstring(archive.read("word/_rels/document.xml.rels"))
    targets = [
        node.get("Target")
        for node in relationships
        if node.get("TargetMode") == "External"
    ]
    assert targets == ["https://example.com/source"]
    assert "[Image: Remote chart]" in _text(xml)
    assert "<script>alert('x')</script>" in _text(xml)
    assert not any(name.startswith("word/media/") for name in archive.namelist())


def test_docx_existing_link_label_is_not_rewritten_into_a_misdirected_citation():
    _, _, xml = _export(
        "[Existing [[cite:s1]]](https://other.test)",
        citations=[
            {"citation_id": "s1", "label": "Evidence", "locator": "https://source.test"}
        ],
    )
    assert "Existing [[cite:s1]]" in _text(xml)
    assert "Evidence" not in _text(xml)


def test_plain_text_does_not_turn_markdown_characters_into_formatting() -> None:
    data, _, xml = _export(
        "# Plain title\n**literal text** [[cite:s1]]", media_type="text/plain"
    )
    document = Document(BytesIO(data))
    assert document.paragraphs[1].text == "# Plain title"
    assert "**literal text** [来源未提供: s1]" in _text(xml)
    assert not any(
        paragraph.style.name == "Heading 1" for paragraph in document.paragraphs
    )


def test_json_exports_pretty_editable_content_and_rejects_invalid_json() -> None:
    _, _, xml = _export('{"name":"中文","items":[1,2]}', media_type="application/json")
    assert '"name": "中文"' in _text(xml)
    assert '"items": [' in _text(xml)
    with pytest.raises(DocumentExportError, match="not valid JSON"):
        _export("{bad json}", media_type="application/json")


def test_export_strips_xml_control_characters_and_enforces_supported_types_and_size() -> (
    None
):
    _, _, xml = _export("Safe\x00 content\x0b.\ud800")
    assert "Safe content." in _text(xml)
    with pytest.raises(DocumentExportError, match="does not support Word"):
        _export("<h1>HTML has a separate download path</h1>", media_type="text/html")
    with pytest.raises(DocumentExportError, match="size limit"):
        _export("x" * (MAX_EXPORT_CHARS + 1))


def test_matching_artifact_title_is_not_duplicated_in_document_body() -> None:
    _, _, xml = _export("# Alcuin 工作简报\n\nThe actual content.")
    assert _text(xml).count("Alcuin 工作简报") == 1


def test_selected_excerpts_at_shared_address_have_distinct_numbered_export_entries():
    locator = "https://example.test/report"
    citations = [
        {"citation_id": f"s{index}", "label": "Report", "locator": locator,
         "snippet": snippet, "source_run_id": f"old-{index}",
         "source_event_id": f"event-{index}", "retrieved_at": f"2026-12-0{index}T12:00:00Z"}
        for index, snippet in enumerate(["First excerpt", "Second excerpt", "First excerpt"], 1)
    ]
    content = "Third [[cite:s3]], first [[cite:s1]], second [[cite:s2]]."
    output = export_artifact_markdown(content, citations=citations)
    _, _, xml = _export(content, citations=citations)
    text = _text(xml)
    assert "Third [3], first [1], second [2]." in text
    for index, citation in enumerate(citations, 1):
        assert f"- [{index}] Report — <{locator}> · {citation['retrieved_at']}\n\n  > {citation['snippet']}" in output
        assert f"[{index}] Report — {locator} · {citation['retrieved_at']}{citation['snippet']}" in text


@pytest.mark.parametrize(("pages", "expected"), [
    ({"page_number": 3, "page_end": 3}, " · p. 3"),
    ({"page_number": 3, "page_end": 4}, " · pp. 3–4"),
    ({"chunk_index": 8}, ""),
])
def test_attachment_exports_use_recorded_file_pages_and_excerpt(pages, expected):
    locator = "attachment://att_internal/passage/80-94"
    content = (f"选段 [[cite:s1]] 与 [原文](alcuin-citation:s1)、[原件]({locator})。"
               "未知 [引用](alcuin-citation:s8) 和 [文件](attachment://att_secret/passage/2-6)。"
               "\n\n`[示例](alcuin-citation:s9)`\n\n~~~\n[[cite:s7]]\n~~~")
    record = {"citation_id": "s1", "label": "Report.pdf", "locator": locator,
              "metadata": {"kind": "attachment", **pages}, "snippet": "保存的摘录"}
    markdown = export_artifact_markdown(content, citations=[record])
    _, archive, xml = _export(content, citations=[record])
    for text in (markdown, _text(xml)):
        assert "选段 [1] 与 [1]、[1]。" in text
        assert "未知 [来源未提供: s8] 和 [来源未提供]。" in text
        assert f"[1] Report.pdf{expected}" in text
        assert "保存的摘录" in text and "p. 8" not in text
        assert "attachment://" not in text and "att_internal" not in text and "att_secret" not in text
        assert "[示例](alcuin-citation:s9)" in text and "[[cite:s7]]" in text
    assert b"attachment://" not in archive.read("word/_rels/document.xml.rels")


def test_portable_reference_definitions_autolinks_and_unknown_files():
    address = "attachment://att_registered/passage/4-9"
    unknown = "attachment://att_unknown/passage/1-6"
    code = f"`<{address}>`\n\n~~~md\n[example]: {unknown}\n~~~"
    content = (
        "文件 [**摘录**][file]、[file][]、[file]；"
        f"<{address}>，[*重复*](<{address}> \"title\")。\n\n"
        f"未登记 [失效][missing] 与 <{unknown}>。\n\n"
        f"[file]:\n  <{address}>\n  \"internal title\"\n[missing]: {unknown}\n"
        f"[unused]: {unknown}\n[external]: https://example.org\n\n{code}"
    )
    citation = {"citation_id": "s2", "label": "Report.pdf", "locator": address,
                "metadata": {"kind": "attachment"}, "snippet": "quote"}
    result = export_artifact_markdown(content, citations=[citation])
    assert "文件 [1]、[1]、[1]；[1]，[1]。" in result
    assert "未登记 [来源未提供] 与 [来源未提供]。" in result
    assert code in result and "[external]: https://example.org" in result
    assert "internal title" not in result
    assert "attachment://" not in result.replace(code, "")

def test_download_keeps_each_attachment_excerpt_line_as_literal_quoted_text():
    lines = ["# A  heading", "- text", "1. first", "2) next", "> nested",
             "    indented *text*  ", "===", "---", "&copy; [label](https://example.org)"]
    snippet = "\n".join(lines)
    record = {"citation_id": "s1", "label": "notes.md", "snippet": snippet,
              "metadata": {"kind": "attachment"}, "locator": "attachment://private/passage/1-120"}
    body = "# Actual heading\n\nSee [[cite:s1]]."
    output = export_artifact_markdown(body, citations=[record])
    assert output.startswith("# Actual heading\n\nSee [1].")
    blocks = MarkdownIt("commonmark").parse(output)
    start = next(i for i, token in enumerate(blocks) if token.type == "blockquote_open")
    end = next(i for i, token in enumerate(blocks) if token.type == "blockquote_close")
    assert [t.type for t in blocks[start + 1:end]] == ["paragraph_open", "inline", "paragraph_close"]
    children = blocks[start + 2].children
    assert all(t.type in {"text", "softbreak"} for t in children)
    assert "".join("\n" if t.type == "softbreak" else t.content for t in children) == snippet
    data, _, _ = _export(body, citations=[record])
    assert any(p.style.name == "Quote" and p.text == snippet for p in Document(BytesIO(data)).paragraphs)


def test_conversation_sources_export_names_roles_dates_literal_quotes_and_private_link_numbers():
    sources = []
    for i, (title, role, excerpt) in enumerate([
        ("Planning", "user", "  <script> &amp;  "),
        ("Decision", "assistant", "1. [link](https://evil.example)"),
    ], start=1):
        sources.append({
            "citation_id": f"s{i}", "label": title, "source": "conversation",
            "snippet": excerpt, "locator": f"conversation://thread-{i}/run-{i}/{role}/0-{len(excerpt)}",
            "metadata": {"kind": "conversation_message", "role": role, "thread_id": f"thread-{i}",
                         "run_id": f"run-{i}", "start": 0, "end": len(excerpt),
                         "message_created_at": f"2026-12-0{i}T10:00:00Z"},
        })
    body = f"Compare [[cite:s2]], [first][one], and [[cite:s1]].\n\n[one]: {sources[0]['locator']}"
    md = export_artifact_markdown(body, citations=sources)
    data, archive, xml = _export(body, citations=sources)
    for output in (md, _text(xml)):
        assert "Compare [2], [1], and [1]." in output
        assert "[1] Planning · User · 2026-12-01T10:00:00Z" in output
        assert "[2] Decision · Assistant · 2026-12-02T10:00:00Z" in output
        assert all(key not in output for key in ("conversation://", "thread-", "run-"))
    assert b"evil.example" not in archive.read("word/_rels/document.xml.rels")
    assert [p.text for p in Document(BytesIO(data)).paragraphs if p.style.name == "Quote"] == [s["snippet"] for s in sources]
    tokens = MarkdownIt("commonmark").parse(md)
    quotes = [tokens[i + 2].children for i, token in enumerate(tokens) if token.type == "blockquote_open"]
    assert [[(token.type, token.content) for token in children] for children in quotes] == [
        [("text", source["snippet"])] for source in sources
    ]


def test_replies_use_selected_locale_and_word_links_jump_to_only_referenced_notes():
    citations = [
        {"citation_id": "s1", "label": "Unused example", "locator": "https://unused.test"},
        {"citation_id": "s2", "label": "Guide", "locator": "https://docs.test/guide?q=1"},
        {"citation_id": "s3", "label": "手册", "locator": "knowledge://private/document",
         "snippet": "Evidence from the page", "metadata": {"kind": "knowledge", "page_number": 5}},
    ]
    body = (
        "Answer [[cite:s2]]. [Read more](https://docs.test:443/guide?q=1#method). "
        "Evidence [handbook](knowledge://private/document), again [3](#alcuin-citation-s3). "
        "Unknown [[cite:missing]]. Code `[[cite:s1]]`; escaped \\[[cite:s1]].\n\n"
        "~~~\n[[cite:s1]]\n~~~"
    )
    md = export_artifact_markdown(body, citations=citations, locale="zh", incomplete_notice="回复不完整")
    data, archive, xml = _export(body, citations=citations, locale="zh", incomplete_notice="回复不完整")
    for text in (md, _text(xml)):
        assert "引用来源" in text and "Unused example" not in text
        assert "[2] Guide" in text and "[3] 手册 · 第 5 页" in text
        assert "Evidence from the page" in text and "knowledge://" not in text
        assert "来源未提供: missing" in text
        assert text.count("[[cite:s1]]") == 3
    assert md.startswith("> 回复不完整\n\nAnswer")
    assert Document(BytesIO(data)).paragraphs[1].text == "回复不完整"
    targets = [node.get(qn("w:anchor")) for node in xml.findall(f".//{qn('w:hyperlink')}") if node.get(qn("w:anchor"))]
    assert targets == ["AlcuinSource_2", "AlcuinSource_2", "AlcuinSource_3", "AlcuinSource_3"]
    assert set(targets) == {node.get(qn("w:name")) for node in xml.findall(f".//{qn('w:bookmarkStart')}")}
    assert b"unused.test" not in archive.read("word/_rels/document.xml.rels")
    for text in (
        export_artifact_markdown("中文 [[cite:s3]] [[cite:missing]]", citations=citations, locale="en"),
        _text(_export("中文 [[cite:s3]] [[cite:missing]]", citations=citations, locale="en")[2]),
    ):
        assert "Sources" in text and "[Source unavailable: missing]" in text


def test_public_links_distinguish_query_or_ambiguous_records_and_keep_literal_markers():
    base = "https://library.example/item"
    records = [
        {"citation_id": "s1", "locator": base + "?q=A", "label": "Excerpt one"},
        {"citation_id": "s2", "locator": base + "?q=A", "label": "Excerpt two"},
        {"citation_id": "s3", "locator": base + "?q=B", "label": "Other document"},
    ]
    body = (
        f'[ambiguous]({base}?q=A), [different]({base}?q=C), [only one]({base}?q=B#index). '
        'Code `[[cite:s1]]`. <span title="[[cite:s2]]">text</span>'
    )
    for text in (export_artifact_markdown(body, citations=records, locale="en"),
                 _text(_export(body, citations=records, locale="en")[2])):
        assert "Excerpt one" not in text and "Excerpt two" not in text
        assert "[3] Other document" in text
        assert "[[cite:s1]]" in text and "[[cite:s2]]" in text


@pytest.mark.parametrize("metadata,locator", [
    ({"kind": "human_answer"}, "https://private.example"),
    ({}, "answer://private-thread/private-run/private-input"),
])
def test_confirmed_answer_notes_preserve_number_without_private_fields(metadata, locator):
    citations = [
        {"citation_id": "s1", "label": "Unused"},
        {"citation_id": "s2", "label": "private question", "locator": locator,
         "snippet": "private reply", "retrieved_at": "private time", "metadata": metadata,
         "source_run_id": "earlier", "source_event_id": "event"},
    ]
    content = "Decision [[cite:s2]]"
    if locator.startswith("answer:"):
        content += f" [private label]({locator})"
    markdown = export_artifact_markdown(content, citations=citations, locale="en")
    docx = export_artifact_docx(title="Decision", content=content, media_type="text/markdown",
                                citations=citations, locale="en")
    with ZipFile(BytesIO(docx)) as archive:
        xml = archive.read("word/document.xml").decode() + archive.read("word/_rels/document.xml.rels").decode()
    for result in (markdown, xml):
        assert "[2] Confirmed answer" in result
        assert "private" not in result and "answer://" not in result


def test_quoted_markdown_only_drops_prior_prose_citations():
    from alcuin_documents import without_citation_markers

    examples = (
        "Inline `[[cite:s9]]` and [example](https://example.org)\n\n"
        "~~~md\n[[cite:s3]]\n~~~\n\n"
        "[old](#alcuin-citation-s1) and [link][manual]\n\n"
        "[manual]: knowledge://guide/14"
    )
    assert without_citation_markers("甲[[cite:s1]]，乙[[cite:s2]]。\n\n" + examples) == (
        "甲，乙。\n\n" + examples
    )


def test_selection_markers_use_original_code_points_and_complete_studio_ids():
    from alcuin_documents import citation_markers_in_range

    prefix = "> 1. [[cite:left]]"
    body = "🌿 中文 `[[cite:_A-9]]` **[[cite:_A-9]]**\r\n>    [[cite:_A-9]]"
    content = prefix + body + "[[cite:right]]"
    start = len(prefix) - 1
    end = len(prefix + body) + 3
    expected = []
    for index in (body.index("[[cite:", body.index("**")), body.rindex("[[cite:")):
        offset = 1 + index
        expected.append({"start": offset, "end": offset + len("[[cite:_A-9]]"), "citation_id": "_A-9"})
    assert citation_markers_in_range(content, start, end) == expected

    marker = "[[cite:" + "x" * 128 + "]]"
    content = marker + "[[cite:x.y]] [[cite:x:y]] [[cite:" + "x" * 129 + "]]"
    assert citation_markers_in_range(content, 0, len(content)) == [
        {"start": 0, "end": len(marker), "citation_id": "x" * 128}
    ]


@pytest.mark.parametrize("example", [
    "~~~md\n" + "line\n" * 1000 + "[[cite:s]]\n~~~",
    "    [[cite:s]]",
    "> - ``a\n>   [[cite:s]]``",
    r"\[[cite:s]]",
    "[label [[cite:s]]](https://example.com)",
    "[[cite:s]](https://example.com)",
    "[label [[cite:s]]][ref]\n\n[ref]: https://example.com",
    "[[cite:s]]\n\n[cite:s]: https://example.com",
    "[label](https://example.com/[[cite:s]])",
    "![alt [[cite:s]]](image.png)",
    '<span title="[[cite:s]]">text</span>',
    "<div>\n[[cite:s]]\n</div>",
])
def test_partial_selection_preserves_markdown_context(example):
    from alcuin_documents import citation_markers_in_range

    start = example.index("[[cite:s]]")
    assert citation_markers_in_range(example, start, start + len("[[cite:s]]")) == []


@pytest.mark.parametrize("locale,label", [
    ("en", "AI reply quoted with the answer"),
    ("zh", "回答时引用的 AI 回复"),
])
@pytest.mark.parametrize("source,kind,locator", [
    ("answer_quote", "answer_quote", "conversation://answer-quote/private%2Fthread/private-run/private-input"),
    ("answer_quote", "knowledge", "https://private.example"),
    ("other", "answer_quote", "https://private.example"),
    ("other", "human_answer", "conversation://answer-quote/private%2Fthread/private-run/private-input"),
])
def test_answer_quote_only_exports_ai_attribution(locale, label, source, kind, locator):
    citations = [{
        "citation_id": "s1", "source": source, "locator": locator, "label": "private label",
        "snippet": "private excerpt", "retrieved_at": "private date",
        "metadata": {"kind": kind, "thread_id": "private/thread", "run_id": "private-run",
                     "input_id": "private-input", "role": "user", "source_uri": "https://private.example"},
        "source_run_id": "private-run", "source_event_id": "private-event",
    }]
    content = "Claim [[cite:s1]] [private link](alcuin-citation:s1)"
    if locator.startswith("conversation:"):
        content += f" [private label]({locator}) ![private image]({locator})"
    markdown = export_artifact_markdown(content, citations=citations, locale=locale)
    docx = export_artifact_docx(title="Claim", content=content, media_type="text/markdown",
                                citations=citations, locale=locale)
    with ZipFile(BytesIO(docx)) as archive:
        xml = archive.read("word/document.xml").decode() + archive.read("word/_rels/document.xml.rels").decode()
    for result in (markdown, xml):
        assert result.count(f"[1] {label}") == 1
        assert all(value not in result for value in ("private", "conversation://", "Confirmed answer", "已确认的回答"))
