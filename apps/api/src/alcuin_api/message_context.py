"""Shared visibility and marker rules for message excerpts and reading windows."""

from alcuin_core.contracts import MessageReference, MessageReferenceContext, MessageReferenceInput
from alcuin_documents import citation_markers_in_range


def overlaps_secret(text: str, start: int, end: int, secrets: tuple[str | None, ...]) -> bool:
    # Only occurrences intersecting the half-open selection are confidential.
    # Check each secret independently, including overlapping or nested values.
    return any(
        secret and text.find(secret, max(0, start - len(secret) + 1),
                             end + len(secret) - 1) >= 0
        for secret in secrets
    )


def public_reference(
    pointer: MessageReferenceInput, source: dict, secrets: tuple[str | None, ...],
) -> MessageReference | None:
    text = source["source_text"]
    if overlaps_secret(text, pointer.start, pointer.end, secrets):
        return None
    title = source["thread_title"]
    if any(secret and secret in title for secret in secrets):
        title = "[REDACTED]"
    return MessageReference(
        type="message_reference", **pointer.model_dump(), excerpt=text[pointer.start:pointer.end],
        thread_title=title[:300], created_at=source["created_at"],
    )


def reference_snapshot(reference: MessageReference, text: str) -> dict:
    part = reference.model_dump()
    if reference.role == "assistant" and "[[cite:" in reference.excerpt:
        # The selected range can start inside a code fence or link label.
        part["citation_markers"] = citation_markers_in_range(text, reference.start, reference.end)
    return part


def answer_reference_snapshot(reference: MessageReference, text: str) -> dict | None:
    """Answer quotes must reopen at the same visible character boundaries."""
    start, end = reference.start, reference.end
    if any(text[edge - 1:edge + 1] == "\r\n" for edge in (start, end)):
        return None
    padding = len("[[cite:]]") + 128
    if "[[cite:" not in text[max(0, start - padding):end + padding]:
        return reference.model_dump()
    # Reuse the reader's Markdown parser so code examples stay selectable.
    window = build_message_context(reference, text, ())
    edges = (len(window.before), len(window.before) + len(reference.excerpt))
    if any(marker.start < edge < marker.end for marker in window.context_markers for edge in edges):
        return None
    part = reference.model_dump()
    if "[[cite:" in reference.excerpt:
        part["citation_markers"] = [marker.model_dump() for marker in window.citation_markers]
    return part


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
