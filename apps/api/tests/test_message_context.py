from alcuin_api.message_context import build_message_context
from alcuin_core.contracts import MessageReference


def test_assistant_window_markers_respect_fences_secrets_and_outer_edges():
    selected = "🚀" * 1200
    real = "[[cite:source]]"
    edge = "[[cite:private]]"
    fenced = "~~~md\n" + "例" * 1500 + "[[cite:code]]\n~~~\n"
    for left, right, before, after, secrets in [
        (fenced, real + "后" * 800, fenced[-800:], (real + "后" * 800)[:800], ()),
        (edge + "前" * 799, real + "后" * 780 + edge, "前" * 799, real + "后" * 780, ()),
        (edge + "前", real + edge, "前", real, ("private",)),
    ]:
        reference = MessageReference(
            type="message_reference", thread_id="t", thread_title="Thread", run_id="r",
            role="assistant", start=len(left), end=len(left + selected), excerpt=selected,
            created_at="2026-12-12T12:00:00Z",
        )
        window = build_message_context(reference, left + selected + right, secrets)
        assert window.before == before
        assert window.after == after
        assert window.has_earlier and window.has_later == (len(right) > len(after))
        assert window.citation_markers == []
        start = len(window.before + selected)
        assert window.model_dump()["context_markers"] == [
            {"start": start, "end": start + len(real), "citation_id": "source"},
        ]
