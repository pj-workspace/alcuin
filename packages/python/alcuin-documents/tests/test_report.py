from io import BytesIO
from zipfile import ZipFile

from docx import Document
from docx.oxml.ns import qn
from lxml import etree
from markdown_it import MarkdownIt
import pytest

from alcuin_documents import DocumentExportError, TaskReportSection, export_task_report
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
