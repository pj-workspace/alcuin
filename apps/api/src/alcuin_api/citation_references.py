"""Read a passage from the indexed document behind a thread-scoped citation."""
from fastapi import HTTPException
from pydantic import ValidationError

from alcuin_core.contracts import CONTIGUOUS_CHUNK_SCHEME, CitationPassage, CitationReferenceInput
from alcuin_knowledge import chunk_document, normalize_document
from alcuin_knowledge.service import legacy_excerpt_start
from alcuin_storage import ControlPlaneRepository

from .security import redact_text


def _origin_payload(repository, workspace_id: str, thread_id: str, pointer: CitationReferenceInput) -> dict:
    seen: set[tuple[str, str]] = set()
    expected: tuple[str, str] | None = None
    for _ in range(65):
        key = (pointer.run_id, pointer.event_id)
        if key in seen:
            break
        seen.add(key)
        event = repository.get_thread_citation_event(workspace_id, thread_id, *key)
        payload = event.get("payload") if event else None
        if not isinstance(payload, dict):
            break
        locator, snippet = payload.get("locator"), payload.get("snippet")
        if not isinstance(locator, str) or not isinstance(snippet, str) or not snippet.strip() or len(snippet) > 1200:
            break
        if expected is not None and expected != (locator, snippet):
            break
        if "source_run_id" not in payload and "source_event_id" not in payload:
            return payload
        expected = (locator, snippet)
        try:
            pointer = CitationReferenceInput(run_id=payload.get("source_run_id"), event_id=payload.get("source_event_id"))
        except ValidationError:
            break
    raise _passage_unavailable()


def _passage_unavailable() -> HTTPException:
    return HTTPException(status_code=422, detail={
        "code": "citation_passage_unavailable",
        "message": "The recorded excerpt could not be located in its original document.",
    })


def resolve_citation_passage(
    repository: ControlPlaneRepository, workspace_id: str, thread_id: str,
    pointer: CitationReferenceInput, secrets: tuple[str | None, ...],
) -> CitationPassage:
    payload = _origin_payload(repository, workspace_id, thread_id, pointer)
    metadata = payload.get("metadata")
    if not isinstance(metadata, dict):
        raise _passage_unavailable()
    source = metadata.get("source_id")
    document = metadata.get("document_id")
    index = metadata.get("chunk_index")
    if (metadata.get("kind", "knowledge") != "knowledge" or not isinstance(source, str) or not source
            or not isinstance(document, str) or not document or type(index) is not int or index < 0
            or payload["locator"] != f"knowledge://{source}/{document}#chunk-{index}"):
        raise _passage_unavailable()
    content = normalize_document(repository.get_ready_knowledge_content(workspace_id, source, document) or "")
    if not content:
        raise _passage_unavailable()
    snippet = payload["snippet"]
    if metadata.get("chunk_scheme") == CONTIGUOUS_CHUNK_SCHEME:
        chunks = chunk_document(content)
        if index >= len(chunks):
            raise _passage_unavailable()
        chunk = chunks[index]
        # Knowledge search records the first 500 characters of the indexed slice.
        if chunk.start is None or chunk.content[:500] != snippet:
            raise _passage_unavailable()
        start = chunk.start
    elif "chunk_scheme" not in metadata:
        start = legacy_excerpt_start(content, index, snippet)
        if start is None:
            raise _passage_unavailable()
    else:
        raise _passage_unavailable()
    end = start + len(snippet)
    before = redact_text(content[:start], secrets)
    excerpt = redact_text(snippet, secrets)
    after = redact_text(content[end:], secrets)
    # Redact before clipping. A credential spanning a highlight boundary cannot
    # be safely split between response fields.
    if before + excerpt + after != redact_text(content, secrets) or len(excerpt) > 1200:
        raise _passage_unavailable()
    return CitationPassage(before=before[-400:], excerpt=excerpt, after=after[:400])
