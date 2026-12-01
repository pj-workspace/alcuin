"""Resolve selected event pointers against immutable, thread-scoped evidence."""

from fastapi import HTTPException
from pydantic import ValidationError

from alcuin_core.contracts import (
    CONTIGUOUS_CHUNK_SCHEME,
    CitationOrigin,
    CitationOriginTaskStep,
    CitationPassage,
    CitationReference,
    CitationReferenceInput,
    attachment_passage_locator,
    citation_locator_kind,
    citation_reference_metadata,
)
from alcuin_knowledge import chunk_document, normalize_document
from alcuin_knowledge.service import legacy_excerpt_start
from alcuin_storage import ControlPlaneRepository, RuntimeRepository

from .document_passages import MAX_SOURCE_CHARS, citation_excerpt_offset, passage_excerpt
from .security import redact_text

_MAX_ORIGIN_HOPS = 64


def resolve_citation_reference(
    repository: RuntimeRepository, workspace_id: str, thread_id: str, pointer: CitationReferenceInput,
    secrets: tuple[str | None, ...],
) -> CitationReference:
    event = repository.get_thread_citation_event(workspace_id, thread_id, pointer.run_id, pointer.event_id)
    return _event_reference(event, pointer, secrets)


def _unavailable() -> HTTPException:
    return HTTPException(status_code=422, detail={
        "code": "citation_reference_unavailable",
        "message": "This source has no usable recorded excerpt in this conversation.",
    })


def _event_reference(
    event: dict | None, pointer: CitationReferenceInput, secrets: tuple[str | None, ...],
) -> CitationReference:
    if not event or not isinstance(event.get("payload"), dict):
        raise _unavailable()
    payload = event["payload"]
    locator = payload.get("locator")
    kind = citation_locator_kind(locator) if isinstance(locator, str) else None
    if not kind or (kind == "attachment" and ("tool" in payload or "call_id" in payload)):
        raise _unavailable()
    raw = payload.get("metadata") or {}
    if not isinstance(raw, dict) or raw.get("kind", kind) != kind:
        raise _unavailable()
    # Older producers wrote full display text before the registry imposed its limits.
    label, source, snippet = (payload.get(key) for key in ("label", "source", "snippet"))
    if not isinstance(snippet, str):
        raise _unavailable()
    metadata = citation_reference_metadata(raw, kind)
    # Check recorded values before clipping: a legacy long excerpt may split a
    # credential at the display limit. Reject it instead of changing its identity.
    values = (locator, label, source, snippet, payload.get("retrieved_at"), payload.get("citation_id"),
              *metadata.values())
    if any(secret in value for value in values if isinstance(value, str) for secret in secrets if secret):
        raise _unavailable()
    try:
        return CitationReference(
            **pointer.model_dump(), type="citation_reference", locator=locator,
            citation_id=payload.get("citation_id"),
            source=(source.strip()[:120] if isinstance(source, str) else "") or kind,
            label=(label.strip()[:300] if isinstance(label, str) else "") or locator[:300],
            snippet=snippet[:1200],
            retrieved_at=payload.get("retrieved_at") or event["timestamp"],
            metadata=metadata,
        )
    except ValidationError as exc:
        raise _unavailable() from exc


def resolve_citation_origin(
    repository: RuntimeRepository, workspace_id: str, thread_id: str, pointer: CitationReferenceInput,
    secrets: tuple[str | None, ...],
) -> CitationOrigin:
    reference, hops = _origin_reference(repository, workspace_id, thread_id, pointer, secrets)
    step = repository.get_thread_run_task_step(workspace_id, thread_id, reference.run_id)
    if step:
        return CitationOrigin(
            reference=reference, question="", hops=hops,
            task_step=CitationOriginTaskStep(
                title=redact_text(step["title"], secrets), goal=redact_text(step["goal"], secrets),
            ),
        )
    question = repository.get_thread_run_question(workspace_id, thread_id, reference.run_id)
    if question is None:
        raise _unavailable()
    return CitationOrigin(reference=reference, question=redact_text(question, secrets), hops=hops)


def _origin_reference(
    repository: RuntimeRepository, workspace_id: str, thread_id: str, pointer: CitationReferenceInput,
    secrets: tuple[str | None, ...],
) -> tuple[CitationReference, int]:
    seen: set[tuple[str, str]] = set()
    expected: tuple[str, str] | None = None
    for hops in range(_MAX_ORIGIN_HOPS + 1):
        key = (pointer.run_id, pointer.event_id)
        if key in seen:
            raise _unavailable()
        seen.add(key)
        event = repository.get_thread_citation_event(workspace_id, thread_id, *key)
        reference = _event_reference(event, pointer, secrets)
        identity = (reference.locator, reference.snippet)
        if expected is not None and identity != expected:
            raise _unavailable()
        expected = identity
        payload = event["payload"]
        if "source_run_id" not in payload and "source_event_id" not in payload:
            return reference, hops
        try:
            pointer = CitationReferenceInput(
                run_id=payload.get("source_run_id"), event_id=payload.get("source_event_id"),
            )
        except ValidationError as exc:
            raise _unavailable() from exc
    raise _unavailable()


def _passage_unavailable() -> HTTPException:
    return HTTPException(status_code=422, detail={
        "code": "citation_passage_unavailable",
        "message": "The recorded excerpt could not be located in its original document.",
    })


def resolve_citation_passage(
    repository: ControlPlaneRepository, workspace_id: str, thread_id: str,
    pointer: CitationReferenceInput, secrets: tuple[str | None, ...],
) -> CitationPassage:
    try:
        reference, _ = _origin_reference(repository, workspace_id, thread_id, pointer, ())
    except HTTPException as exc:
        raise _passage_unavailable() from exc
    if reference.metadata["kind"] == "attachment":
        return _attachment_passage(repository, workspace_id, thread_id, reference, secrets)
    metadata = reference.metadata
    source = metadata.get("source_id")
    document = metadata.get("document_id")
    index = metadata.get("chunk_index")
    if (metadata["kind"] != "knowledge" or not source or not document or index is None
            or reference.locator != f"knowledge://{source}/{document}#chunk-{index}"):
        raise _passage_unavailable()
    content = normalize_document(repository.get_ready_knowledge_content(workspace_id, source, document) or "")
    if not content:
        raise _passage_unavailable()
    snippet = reference.snippet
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


def _attachment_passage(
    repository: ControlPlaneRepository, workspace_id: str, thread_id: str,
    reference: CitationReference, secrets: tuple[str | None, ...],
) -> CitationPassage:
    run = repository.get_run(workspace_id, reference.run_id)
    if not run or run["thread_id"] != thread_id or not run.get("input_message_id"):
        raise _passage_unavailable()
    message = repository.get_message(workspace_id, run["input_message_id"])
    if (not message or message["thread_id"] != thread_id or message["run_id"] != reference.run_id
            or message["role"] != "user"):
        raise _passage_unavailable()
    for part in message["parts"]:
        if part.get("type") != "attachment_passage" or attachment_passage_locator(part) != reference.locator:
            continue
        attachment_id = part["attachment_id"]
        binding = repository.get_passage_binding(workspace_id, thread_id, attachment_id)
        if not binding or any(binding[key] != part[key] for key in ("name", "sha256", "source_message_id")):
            raise _passage_unavailable()
        record = repository.get_attachment_passage_source(workspace_id, attachment_id, MAX_SOURCE_CHARS + 1)
        if not record or record["kind"] != "document" or record["name"] != binding["name"]:
            raise _passage_unavailable()
        text = record["extracted_text"]
        if len(text) > MAX_SOURCE_CHARS or any(s and (s in text or s in record["name"]) for s in secrets):
            raise _passage_unavailable()
        pdf = record["name"].lower().endswith(".pdf")
        spans = (record["metadata"].get("document") or {}).get("page_spans") if pdf else None
        try:
            actual = passage_excerpt(text, part["start"], part["end"], spans, pdf=pdf)
        except ValueError as exc:
            raise _passage_unavailable() from exc
        offset = citation_excerpt_offset(actual["match"])
        end = offset + 1200
        if (any(actual[key] != part[key] for key in actual) or reference.snippet != actual["match"][offset:end]
                or reference.label != binding["name"][:300]
                or reference.metadata.get("page_number") != actual["page_start"]
                or reference.metadata.get("page_end") != actual["page_end"]):
            raise _passage_unavailable()
        return CitationPassage(
            before=(actual["before"] + actual["match"][:offset])[-400:],
            excerpt=reference.snippet,
            after=(actual["match"][end:] + actual["after"])[:400],
        )
    raise _passage_unavailable()
