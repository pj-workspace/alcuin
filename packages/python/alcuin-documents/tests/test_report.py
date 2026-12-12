from io import BytesIO
from zipfile import ZipFile

from docx import Document
from docx.oxml.ns import qn
from lxml import etree
from markdown_it import MarkdownIt
import pytest

from alcuin_documents import (
    DocumentExportError,
    TaskReportReceipt,
    TaskReportSection,
    export_task_report,
)
from alcuin_documents.export import MAX_EXPORT_CHARS


def _report(output_format, locale="en"):
    return export_task_report(
        title="Research\x00\n[report](https://title.test)",
        sections=[
            TaskReportSection(
                0,
                "Findings",
                "# Findings\n\n## Data\n\n"
                "| Test | Result |\n| --- | --- |\n| A | **OK** [[cite:s1]] |\n\n"
                "[Again][read] and [[cite:bad]], [[cite:missing]].\n\n"
                "[read]: https://first.test",
                [
                    {"citation_id": "unused", "label": "Unused"},
                    {"citation_id": "bad", "label": "Wrong"},
                    {"citation_id": "bad", "label": "Other"},
                    {
                        "citation_id": "s1",
                        "label": "First",
                        "locator": "https://first.test",
                    },
                ],
            ),
            TaskReportSection(
                2,
                "[Review](attachment://secret)\x01",
                "Review\n===\n\n"
                "[Read][read] [proof](alcuin-citation:s1) and [[cite:bad]].\n\n"
                "[answer](answer://secret) and [[cite:missing]].\n\n"
                "[read]: https://third.test",
                [
                    {
                        "citation_id": "bad",
                        "label": "Notes",
                        "locator": "knowledge://secret",
                        "metadata": {"page": 7},
                        "snippet": "Saved excerpt",
                    },
                    {
                        "citation_id": "s1",
                        "label": "Third",
                        "locator": "https://third.test",
                    },
                    {
                        "citation_id": "answer",
                        "label": "secret",
                        "snippet": "secret",
                        "locator": "answer://secret",
                        "retrieved_at": "secret",
                    },
                ],
            ),
        ],
        locale=locale,
        output_format=output_format,
    )


def test_editable_step_outline_and_word_links_are_unique_across_runs():
    data = _report("docx")
    document = Document(BytesIO(data))
    assert [
        (p.style.name, p.text)
        for p in document.paragraphs
        if p.style.name != "Normal" and p.style.name != "Quote"
    ] == [
        ("Title", "Research report"),
        ("Heading 1", "Step 1 · Findings"),
        ("Heading 2", "Data"),
        ("Heading 1", "Step 3 · Review"),
        ("Heading 1", "Sources"),
    ]
    assert document.tables[0].cell(1, 1).text == "OK [1]"
    with ZipFile(BytesIO(data)) as archive:
        xml = etree.fromstring(archive.read("word/document.xml"))
        rels = etree.fromstring(archive.read("word/_rels/document.xml.rels"))
        assert [r.get("Target") for r in rels if r.get("TargetMode") == "External"] == [
            "https://first.test",
            "https://third.test",
        ]
        links = [
            n.get(qn("w:anchor"))
            for n in xml.iter(qn("w:hyperlink"))
            if n.get(qn("w:anchor"))
        ]
        assert links == [f"AlcuinSource_{n}" for n in (1, 1, 2, 2, 3, 4)]
        starts = list(xml.iter(qn("w:bookmarkStart")))
        assert [n.get(qn("w:name")) for n in starts] == [
            f"AlcuinSource_{n}" for n in range(1, 5)
        ]
        assert [n.get(qn("w:id")) for n in starts] == ["1", "2", "3", "4"]
        text = "".join(xml.itertext())
        assert (
            "[Ambiguous source: bad]" in text
            and text.count("[Source unavailable: missing]") == 2
        )
        for label in (
            "[1] First",
            "[2] Third",
            "[3] Notes · p. 7",
            "Saved excerpt",
            "[4] Confirmed answer",
        ):
            assert text.count(label) == 1
        assert all(
            s not in text
            for s in ("Unused", "Wrong", "Other", "secret", "knowledge://")
        )


def test_markdown_step_links_are_local_and_only_used_sources_are_numbered():
    text = _report("md", "zh").decode()
    assert text.startswith("# Research report\n\n## 第 1 步 · Findings\n\n### Data")
    assert "| A | **OK** [1](<https://first.test>) |" in text
    assert "[Again](<https://first.test>) [1](<https://first.test>)" in text
    assert (
        "## 第 3 步 · Review\n\n[Read](<https://third.test>) [2](<https://third.test>)"
        in text
    )
    assert "[来源不明确: bad]" in text and text.count("[来源未提供: missing]") == 2
    assert text.count("## 引用来源") == 1
    for label in (
        "[1] First",
        "[2] Third",
        "[3] Notes · 第 7 页",
        "Saved excerpt",
        "[4] 已确认的回答",
    ):
        assert text.count(label) == 1
    assert all(
        s not in text
        for s in (
            "Unused",
            "Wrong",
            "Other",
            "secret",
            "knowledge://",
            "title.test",
            "[read]:",
        )
    )


@pytest.mark.parametrize("ending", ["", "\n"])
def test_markdown_fences_and_literal_markers_cannot_consume_the_next_step(ending):
    text = export_task_report(
        title="Title",
        locale="en",
        output_format="md",
        sections=[
            TaskReportSection(
                0,
                "Example",
                "~~~~md\n# Example\n[[cite:s1]]" + ending,
                [{"citation_id": "s1", "label": "Unused"}],
            ),
            TaskReportSection(2, "Next", "Hello `[[cite:s1]]`", []),
        ],
    ).decode()
    tokens = MarkdownIt("commonmark").parse(text)
    assert [t.tag for t in tokens if t.type == "heading_open"] == ["h1", "h2", "h2"]
    assert (
        next(t for t in tokens if t.type == "fence").content
        == "# Example\n[[cite:s1]]\n"
    )
    assert "Unused" not in text and "Sources" not in text


@pytest.mark.parametrize("output_format", ["md", "docx"])
def test_combined_body_limit_is_enforced_before_rendering(output_format):
    step = TaskReportSection(0, "Step", "x" * (MAX_EXPORT_CHARS // 2 + 1), [])
    with pytest.raises(DocumentExportError, match="size limit"):
        export_task_report(
            title="Report",
            sections=[step, step],
            locale="zh",
            output_format=output_format,
        )


def test_titles_keep_literal_punctuation_without_private_addresses_or_controls():
    kwargs = dict(
        title="A * B * C <v1>",
        locale="en",
        sections=[
            TaskReportSection(
                0, "Notes\u202e attachment://internal [[cite:id]]", "Text", []
            )
        ],
    )
    document = Document(BytesIO(export_task_report(**kwargs, output_format="docx")))
    assert document.paragraphs[0].text == kwargs["title"]
    assert document.paragraphs[1].text == "Step 1 · Notes"
    text = export_task_report(**kwargs, output_format="md").decode()
    assert text.startswith(r"# A \* B \* C \<v1\>")
    assert "## Step 1 · Notes\n" in text


@pytest.mark.parametrize("output_format", ["md", "docx"])
@pytest.mark.parametrize("locale", ["en", "zh"])
def test_receipts_follow_original_steps_before_sources(output_format, locale):
    zh = locale == "zh"
    title = "回答与决定" if zh else "Answers and decisions"
    sources = "引用来源" if zh else "Sources"
    data = export_task_report(
        title="Report",
        sections=[
            TaskReportSection(
                3,
                "Last",
                "Last reply [[cite:s]]",
                [{"citation_id": "s", "label": "Source A"}],
                [
                    TaskReportReceipt(
                        "approved", "Send", at="2026-01-07T01:02:03.456Z"
                    ),
                    TaskReportReceipt("denied", "Cancel"),
                    TaskReportReceipt("succeeded", "Save"),
                    TaskReportReceipt("failed", "Publish"),
                ],
            ),
            TaskReportSection(
                1,
                "First",
                "First reply [[cite:s]]",
                [{"citation_id": "s", "label": "Source B"}],
                [
                    TaskReportReceipt(
                        "answered", "Which?", "This one", "2026-01-06T11:12:13+00:00"
                    ),
                    TaskReportReceipt("skipped", "Why?"),
                ],
            ),
            TaskReportSection(4, "Without records", "Final reply", []),
        ],
        locale=locale,
        output_format=output_format,
    )
    if output_format == "md":
        text = data.decode()
        assert "### " + ("第 2 步" if zh else "Step 2") in text
        assert ("**回答**：This one" if zh else "**Answer**: This one") in text
    else:
        paragraphs = Document(BytesIO(data)).paragraphs
        text = "\n".join(p.text for p in paragraphs)
        assert next(p for p in paragraphs if p.text == title).style.name == "Heading 1"
        answer = next(p for p in paragraphs if p.text.endswith("This one"))
        assert answer.runs[0].bold and not answer.runs[1].bold
    before, appendix = text.split(title)
    appendix, references = appendix.split(sources)
    assert "Final reply" in before
    assert "Without records" not in appendix
    assert "[1] Source A" in references and "[2] Source B" in references
    ordered = [
        "第 2 步" if zh else "Step 2",
        "已回答" if zh else "Answered",
        "2026-01-06 11:12:13 UTC",
        "Which?",
        "This one",
        "已跳过" if zh else "Skipped",
        "Why?",
        "第 4 步" if zh else "Step 4",
        "已允许，执行结果未确认" if zh else "Approved, execution outcome unconfirmed",
        "2026-01-07 01:02:03 UTC",
        "Send",
        "已拒绝" if zh else "Denied",
        "Cancel",
        "执行成功" if zh else "Execution succeeded",
        "Save",
        "执行失败" if zh else "Execution failed",
        "Publish",
    ]
    positions = [appendix.index(s) for s in ordered]
    assert positions == sorted(positions)
    assert appendix.count("UTC") == 2


@pytest.mark.parametrize("output_format", ["md", "docx"])
def test_receipts_are_literal_and_cannot_register_sources(output_format):
    prompt = "![x](https://evil.test) [[cite:s]] <script>alert()</script>"
    answer = "# Fake\n1. item\n    indent\n~~~\n```\n[read](alcuin-citation:s)\n<b> &amp; **bold**"
    data = export_task_report(
        title="Report",
        locale="en",
        output_format=output_format,
        sections=[
            TaskReportSection(
                0,
                "Check",
                "Reply",
                [{"citation_id": "s", "label": "Unused"}],
                [
                    TaskReportReceipt(
                        "answered",
                        prompt + "\x00\ud800\u202e\uffff",
                        answer.replace("\n", "\r\n"),
                    )
                ],
            )
        ],
    )
    if output_format == "md":
        raw = data.decode()
        assert "[[cite:" not in raw
        tokens = MarkdownIt("commonmark").parse(raw)
        assert [t.tag for t in tokens if t.type == "heading_open"] == [
            "h1",
            "h2",
            "h2",
            "h3",
        ]
        assert not any(
            t.type in {"fence", "code_block", "html_block", "ordered_list_open"}
            for t in tokens
        )
        children = [c for t in tokens for c in t.children or []]
        assert not any(
            c.type in {"link_open", "image", "code_inline", "html_inline"}
            for c in children
        )
        text = "".join("\n" if c.type == "hardbreak" else c.content for c in children)
    else:
        document = Document(BytesIO(data))
        assert not any(r.is_external for r in document.part.rels.values())
        assert not list(document.element.iter(qn("w:hyperlink")))
        text = "\n".join(p.text for p in document.paragraphs)
    assert prompt in text and answer in text
    assert all(c not in text for c in ("Unused", "Sources", "\u202e", "\x00"))


@pytest.mark.parametrize(
    "records",
    [
        None,
        "",
        [{}],
        [TaskReportReceipt("unknown", "test")],
        [TaskReportReceipt("answered", "test")],
        [TaskReportReceipt("answered", "test", "\x00")],
        [TaskReportReceipt("skipped", "test", "unexpected")],
        [TaskReportReceipt("approved", " ", at=None)],
        [TaskReportReceipt("denied", "test", at="2026-02-30T10:20:30Z")],
        [TaskReportReceipt("denied", "test", at="2026-02-28T10:20:30+01:00")],
        [TaskReportReceipt("failed", "x" * 32001)],
        [TaskReportReceipt("answered", "test", "x" * 32001)],
        [TaskReportReceipt("approved", "test")] * 129,
    ],
)
def test_invalid_receipts_are_rejected(records):
    with pytest.raises(DocumentExportError):
        export_task_report(
            title="Test",
            locale="en",
            output_format="md",
            sections=[TaskReportSection(0, "Check", "Text", [], records)],
        )


def test_receipts_count_toward_report_size():
    with pytest.raises(DocumentExportError, match="size limit"):
        export_task_report(
            title="Test",
            locale="en",
            output_format="md",
            sections=[
                TaskReportSection(0, "Check", "x" * (MAX_EXPORT_CHARS - 5), []),
                TaskReportSection(
                    1, "More", "x", [], [TaskReportReceipt("answered", "Q", "Text")]
                ),
            ],
        )


def test_no_receipts_omits_appendix():
    assert "回答与决定" not in _report("md", "zh").decode()
    assert "Answers and decisions" not in Document(BytesIO(_report("docx"))).element.xml
