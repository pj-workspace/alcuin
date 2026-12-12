"""Bounded reading window around a resolved, authorized message excerpt."""

from alcuin_core.contracts import MessageReference, MessageReferenceContext
from alcuin_documents import citation_markers_in_range


def build_message_context(
    reference: MessageReference, text: str, secrets: tuple[str | None, ...],
) -> MessageReferenceContext:
    start, end = reference.start, reference.end
    left, right = max(0, start - 800), min(len(text), end + 800)
    for secret in secrets:
        if not secret:
            continue
        # Include occurrences straddling the outer edge of the display window.
        last = text.rfind(secret, max(0, left - len(secret) + 1), start)
        if last >= 0:
            left = max(left, last + len(secret))
        first = text.find(secret, end, right + len(secret) - 1)
        if first >= 0:
            right = min(right, first)
    visible = []
    if reference.role == "assistant":
        # Include enough lookaround for a Studio marker cut by either window edge.
        # Parse the original Markdown once, preserving fences and links outside the window.
        padding = len("[[cite:]]") + 128
        origin = max(0, left - padding)
        markers = citation_markers_in_range(text, origin, min(len(text), right + padding))
        for marker in markers:
            lo, hi = origin + marker["start"], origin + marker["end"]
            if lo < left < hi <= start:
                left = hi
            if end <= lo < right < hi:
                right = lo
            if left <= lo and hi <= right:
                visible.append({"start": lo - left, "end": hi - left, "citation_id": marker["citation_id"]})

    offset = start - left
    return MessageReferenceContext(
        reference=reference, before=text[left:start], after=text[end:right],
        has_earlier=left > 0, has_later=right < len(text),
        context_markers=visible,
        citation_markers=[
            {**marker, "start": marker["start"] - offset, "end": marker["end"] - offset}
            for marker in visible if offset <= marker["start"] and marker["end"] <= end - left
        ],
    )
