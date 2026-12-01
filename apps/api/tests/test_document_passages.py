import pytest

from alcuin_api.document_passages import (
    CONTEXT_CHARS,
    MAX_QUOTE_CHARS,
    PassageRequest,
    locate_passage,
)


def test_overlapping_unicode_matches_preserve_local_context_and_source_whitespace():
    source = "文🙂文🙂文🙂\u3000\n\tA!"
    result = locate_passage(source, PassageRequest(quote="文🙂文🙂", occurrence=2))
    assert (result.total, result.occurrence, result.before, result.match, result.after) == (
        2, 2, "文🙂", "文🙂文🙂", "\u3000\n\tA!",
    )
    assert locate_passage(source, PassageRequest(quote="🙂 A!")).match == "🙂\u3000\n\tA!"
    assert locate_passage(source, PassageRequest(quote="🙂 a!")).total == 0
    assert locate_passage(source, PassageRequest(quote="🙂 A！")).total == 0
    with pytest.raises(ValueError, match="Occurrence"):
        locate_passage(source, PassageRequest(quote="文🙂", occurrence=4))


def test_excessive_match_whitespace_folds_without_losing_words_or_context_bounds():
    source = "x" * 70000 + "One" + "\t" * MAX_QUOTE_CHARS + "Two" + "z" * 1000
    result = locate_passage(source, PassageRequest(quote="One Two"))
    assert result.match == "One Two"
    assert result.before == "x" * CONTEXT_CHARS
    assert result.after == "z" * CONTEXT_CHARS


def test_match_across_blank_pdf_pages_gets_the_actual_endpoint_pages():
    result = locate_passage(
        "first\n\nsecond", PassageRequest(quote="first second"),
        [(2, 0, 5), (4, 7, 13)],
    )
    assert result.match == "first\n\nsecond"
    assert (result.page_start, result.page_end) == (2, 4)


def test_pdf_context_stays_on_the_pages_named_in_the_result():
    source = "old context\n\nnew page\n\nother text"
    result = locate_passage(source, PassageRequest(quote="page"), [(1, 0, 11), (3, 13, 21), (4, 23, 33)])
    assert (result.page_start, result.page_end) == (3, 3)
    assert (result.before, result.match, result.after) == ("new ", "page", "")


def test_pdf_han_line_wrap_preserves_offsets_page_and_original_match():
    source = "旧页\n\n前：材料将在 \r\n\t周五开放。后"
    quote = "材料将在周五开放。"
    result = locate_passage(source, PassageRequest(quote=quote), [(1, 0, 2), (2, 4, len(source))], pdf=True)
    assert (result.before, result.match, result.after) == ("前：", "材料将在 \r\n\t周五开放。", "后")
    assert (result.page_start, result.page_end) == (2, 2)
    assert locate_passage("前𠮷野后", PassageRequest(quote="𠮷\n　野"), pdf=True).match == "𠮷野"
    assert not locate_passage(source, PassageRequest(quote=quote)).total


@pytest.mark.parametrize(("source", "quote"), [
    ("甲\n\n乙", "甲乙"), ("甲\n　\n乙", "甲乙"), ("甲 乙", "甲乙"),
    ("甲\n乙", "甲 乙"), ("A\nB", "AB"), ("A\n乙", "A乙"),
    ("甲\n，", "甲，"), ("甲\f乙", "甲乙"),
])
def test_pdf_preserves_paragraphs_spaces_punctuation_and_latin_boundaries(source, quote):
    assert locate_passage(source, PassageRequest(quote=quote), pdf=True).total == 0


def test_located_occurrence_has_source_codepoint_offsets_and_resolvable_excerpt():
    from alcuin_api.document_passages import passage_excerpt

    source = "🙂甲乙🙂甲\n乙"
    result = locate_passage(source, PassageRequest(quote="甲乙", occurrence=2), pdf=True)
    assert (result.start, result.end) == (4, 7)
    assert passage_excerpt(source, 4, 7, pdf=True)["match"] == result.match == "甲\n乙"
    assert locate_passage(source, PassageRequest(quote="absent")).start is None
    for source in (" " * 450_000, "A" * (MAX_QUOTE_CHARS + 1)):
        with pytest.raises(ValueError):
            passage_excerpt(source, 0, len(source))
    padded = "A" + " " * 450_000 + "B"
    assert passage_excerpt(padded, 0, len(padded))["match"] == "A B"



def test_source_pages_preserve_all_codepoints_and_prefer_paragraph_then_line_breaks():
    from alcuin_api.document_passages import passage_source_page

    text = "一🙂" * 650 + "\n\n" + "a" * 1500 + "\n" + "b" * 2100
    start = 0
    for expected in (1302, 2803, 4803, len(text)):
        page = passage_source_page(text, start)
        assert (page.start, page.end, page.total, page.text) == (start, expected, len(text), text[start:expected])
        start = page.end
    assert passage_source_page(text, start).text == ""
