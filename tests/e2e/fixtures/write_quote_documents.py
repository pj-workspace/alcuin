"""Generate real, text-bearing attachments for the quote lookup browser journey."""

import io
import sys
from pathlib import Path

from docx import Document
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject, read_object


def write_pdf(path, unique, repeated):
    writer = PdfWriter()
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    for lines in (["Archive circulation policy", repeated], [], ["Archive schedule", unique, repeated]):
        page = writer.add_blank_page(width=612, height=792)
        if lines:
            page[NameObject("/Resources")] = DictionaryObject({
                NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})
            })
            stream = DecodedStreamObject()
            commands = ["BT /F1 12 Tf 16 TL 72 720 Td"]
            for line in lines:
                escaped = line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
                commands.append(f"({escaped}) Tj T*")
            stream.set_data("\n".join([*commands, "ET"]).encode("ascii"))
            page[NameObject("/Contents")] = writer._add_object(stream)
    writer.write(path)


def write_chinese_pdf(path, pages):
    """Use the standard Adobe-GB1 CJK font and an explicit code-to-Unicode map."""
    codes = sorted({char for lines in pages for line in lines for char in line})
    mappings = "\n".join(f"<{c.encode('gbk').hex()}> <{c.encode('utf-16-be').hex()}>" for c in codes)
    cmap = DecodedStreamObject()
    cmap.set_data(f"""/CIDInit /ProcSet findresource begin
12 dict begin begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /NoticeUnicode def /CMapType 2 def
1 begincodespacerange <8140> <FEFE> endcodespacerange
{len(codes)} beginbfchar
{mappings}
endbfchar endcmap CMapName currentdict /CMap defineresource pop end end
""".encode("ascii"))
    writer = PdfWriter()
    font = read_object(io.BytesIO(b"""
        << /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /GBK-EUC-H
           /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light
               /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> >>] >>
    """.strip()), None)
    font[NameObject("/ToUnicode")] = writer._add_object(cmap)
    font_id = writer._add_object(font)
    for lines in pages:
        page = writer.add_blank_page(width=595, height=842)
        if not lines:
            continue
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"): DictionaryObject({NameObject("/F1"): font_id})
        })
        stream = DecodedStreamObject()
        commands = [f"<{line.encode('gbk').hex()}> Tj T*" for line in lines]
        stream.set_data("\n".join(["BT /F1 16 Tf 25 TL 72 760 Td", *commands, "ET"]).encode())
        page[NameObject("/Contents")] = writer._add_object(stream)
    writer.write(path)


def write_word(path, unique):
    document = Document()
    document.add_heading("Archive access", level=1)
    paragraph = document.add_paragraph()
    opening, day = unique.rsplit(" ", 1)
    paragraph.add_run(opening + " ")
    paragraph.add_run(day).bold = True
    document.add_paragraph("Consult the reading room schedule before visiting.")
    document.save(path)


if __name__ == "__main__":
    directory, unique, repeated = sys.argv[1:4]
    destination = Path(directory)
    destination.mkdir(parents=True, exist_ok=True)
    if sys.argv[4:] == ["--chinese-report"]:
        write_chinese_pdf(destination / "市档案馆查阅须知.pdf", [
            ["馆藏目录", "第一阅览室提供原件。", repeated],
            ["到馆登记", "请在服务台出示预约凭证。"],
            ["周五开放安排", unique, repeated, "阅毕请将材料交还服务台。"],
        ])
        sys.exit(0)
    write_pdf(destination / "archive.pdf", unique, repeated)
    write_word(destination / "access.docx", unique)
    write_chinese_pdf(destination / "档案室开放通知.pdf", [
        [], ["档案室开放通知", "请按预约时间到馆。", "材料将在", "周五开放。", "查阅完毕后，请将材料交还服务台。"],
    ])
