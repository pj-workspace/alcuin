"""Resolve selected event pointers against immutable, thread-scoped evidence."""

from fastapi import HTTPException
from pydantic import ValidationError

from alcuin_core.contracts import (
    CONTIGUOUS_CHUNK_SCHEME,
    AnswerUpdate,
    CitationOrigin,
    CitationOriginTaskStep,
    CitationPassage,
    CitationReference,
    CitationReferenceInput,
    RunCreate,
    attachment_passage_locator,
    citation_locator_kind,
    citation_reference_metadata,
)
from alcuin_knowledge import chunk_document, normalize_document
from alcuin_knowledge.service import legacy_excerpt_start
from alcuin_storage import ControlPlaneRepository, RuntimeRepository

from .answer_update_context import ordinary_user_message
from .document_passages import MAX_SOURCE_CHARS, citation_excerpt_offset, passage_excerpt
from .security import answer_update_contains_credentials, contains_credentials, redact_text

_MAX_ORIGIN_HOPS = 64


def resolve_citation_reference(
    repository: RuntimeRepository, workspace_id: str, thread_id: str, pointer: CitationReferenceInput,
    secrets: tuple[str | None, ...], *, original_answer_only: bool = False,
) -> CitationReference:
    reference, hops = _walk_references(
        repository, workspace_id, thread_id, pointer, secrets, selected=True, original_answer_only=original_answer_only,
    )
    if original_answer_only:
        if hops or reference.metadata.get("kind") != "human_answer":
            raise _unavailable()
        run = repository.get_run(workspace_id, pointer.run_id)
        if (not run or run["status"] != "completed" or run["thread_id"] != thread_id
                or run.get("task_step_title") is not None or not run.get("input_message_id")):
            raise _unavailable()
        message = repository.get_message(workspace_id, run["input_message_id"])
        if (not message or message["thread_id"] != thread_id or message["run_id"] != pointer.run_id
                or message["status"] != "completed" or not ordinary_user_message(message)):
            raise _unavailable()
    return reference


def restore_updated_receipts(
    repository: RuntimeRepository, workspace_id: str, thread_id: str, messages: list[dict],
    recent: set[str], inputs: list[dict], citations: list[dict],
) -> None:
    """Keep recent changes traceable when their original question is outside the 50-turn preview."""
    older: dict[tuple[str, str], str] = {}
    updates: dict[str, dict] = {}
    for message in reversed(messages):
        if message["role"] != "user":
            continue
        for part in message["parts"]:
            if part["type"] == "answer_update" and part["run_id"] not in recent:
                older.setdefault((part["run_id"], part["input_id"]), part["event_id"])
                if message["run_id"] not in recent and len(updates) < 8:
                    updates[message["run_id"]] = part
        if len(older) >= 8:
            break
    if not older:
        return
    ids = list(dict.fromkeys(run_id for run_id, _ in older))
    extra_inputs = repository.list_thread_input_events(workspace_id, thread_id, ids)
    extra_citations = repository.list_thread_citation_events(workspace_id, thread_id, ids + list(updates))
    for (run_id, input_id), event_id in older.items():
        pair = [e for e in extra_inputs if e["run_id"] == run_id and e["payload"].get("input_id") == input_id]
        matches = [e for e in extra_citations if e["run_id"] == run_id and e["id"] == event_id]
        if len(pair) == 2 and len(matches) == 1 and len(inputs) <= 398 and len(citations) < 6400:
            inputs.extend(pair)
            citations.extend(matches)
    for run_id, part in updates.items():
        if len(citations) >= 6400:
            break
        matches = []
        for event in extra_citations:
            if event["run_id"] != run_id:
                continue
            payload = event["payload"]
            metadata = payload.get("metadata")
            if (isinstance(metadata, dict) and metadata.get("kind") == "human_answer"
                    and metadata.get("run_id") == run_id and metadata.get("input_id") == part["input_id"]
                    and metadata.get("original_run_id") == part["run_id"]
                    and metadata.get("original_event_id") == part["event_id"]
                    and "source_run_id" not in payload and "source_event_id" not in payload):
                matches.append(event)
        if len(matches) == 1:
            citations.extend(matches)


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
    reference, hops = _walk_references(repository, workspace_id, thread_id, pointer, secrets)
    if "original_run_id" in reference.metadata:
        # The update run's input is the full answer, not the question.
        return CitationOrigin(reference=reference, question=reference.metadata["question"], hops=hops)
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


def _updated_receipt(
    repository: RuntimeRepository, workspace_id: str, thread_id: str, run_id: str,
    input_id: str, citation_id: str, locator: str, secrets: tuple[str | None, ...],
) -> dict:
    receipt = repository.get_thread_answer_update(workspace_id, thread_id, run_id, input_id, citation_id, locator)
    if not receipt:
        raise _unavailable()
    parts, answer = receipt["parts"], receipt["answer"]
    if not isinstance(parts, list) or len(parts) != 2 or parts[0] != {"type": "text", "text": answer}:
        raise _unavailable()
    try:
        target = AnswerUpdate.model_validate(parts[1])
        pointer = CitationReferenceInput(run_id=target.run_id, event_id=target.event_id)
        request = RunCreate(input=answer, updates_answer=pointer)
    except ValidationError as exc:
        raise _unavailable() from exc
    if (target.model_dump() != parts[1] or target.run_id == run_id or target.input_id != input_id
            or request.input != answer or answer_update_contains_credentials(answer, secrets)):
        raise _unavailable()
    original = resolve_citation_reference(
        repository, workspace_id, thread_id, pointer, secrets, original_answer_only=True,
    )
    if original.metadata["input_id"] != input_id or original.metadata["question"] != target.question:
        raise _unavailable()
    return {**receipt, "question": target.question, "original_run_id": target.run_id,
            "original_event_id": target.event_id}


def _answer_reference(
    repository: RuntimeRepository, workspace_id: str, thread_id: str,
    chain: list[tuple[CitationReferenceInput, dict]], secrets: tuple[str | None, ...], selected: bool,
) -> CitationReference:
    """Rebuild from the receipt, then verify each re-citation against the accepted user message."""
    origin, payload = chain[-1]
    metadata = payload["metadata"]
    input_id, citation_id = metadata.get("input_id"), payload.get("citation_id")
    locator = payload.get("locator")
    if not all(isinstance(value, str) and value for value in (input_id, citation_id, locator)):
        raise _unavailable()
    updated = "original_run_id" in metadata
    if updated:
        receipt = _updated_receipt(
            repository, workspace_id, thread_id, origin.run_id, input_id, citation_id, locator, secrets,
        )
    else:
        receipt = repository.get_thread_answer_receipt(
            workspace_id, thread_id, origin.run_id, input_id, citation_id, locator,
        )
    if not receipt:
        raise _unavailable()
    question, answer, answered_at = receipt["question"], receipt["answer"], receipt["answered_at"]
    # Inspect the full answer before clipping, including credentials split at the boundary.
    expected = {"kind": "human_answer", "thread_id": thread_id, "run_id": origin.run_id,
                "input_id": input_id, "question": question, "answered_at": answered_at}
    if updated:
        expected.update(original_run_id=receipt["original_run_id"], original_event_id=receipt["original_event_id"])
    if any(not isinstance(value, str) or contains_credentials(value, secrets)
           for value in (answer, locator, *expected.values())):
        raise _unavailable()
    if len(answer) > 1200:
        expected["truncated"] = True
    previous = None
    for pointer, item in reversed(chain):
        if any(not isinstance(value, str) or contains_credentials(value, secrets)
               for value in (pointer.run_id, pointer.event_id, item.get("citation_id"))):
            raise _unavailable()
        try:
            reference = CitationReference(
                **pointer.model_dump(), type="citation_reference", citation_id=item.get("citation_id"),
                source="human_answer", label=question[:300], locator=locator, snippet=answer[:1200],
                retrieved_at=answered_at, metadata=expected,
            )
        except ValidationError as exc:
            raise _unavailable() from exc
        recorded = reference.model_dump(exclude={"run_id", "event_id", "type"})
        if previous is None:
            original = reference
            recorded.pop("retrieved_at")
            # Original events written before explicit reuse omitted the truncation flag.
            if not updated and "truncated" not in metadata:
                recorded["metadata"].pop("truncated", None)
        else:
            if not repository.has_thread_answer_reference(
                workspace_id, thread_id, pointer.run_id, item["citation_id"], previous.model_dump(),
            ):
                raise _unavailable()
            recorded.update(source_run_id=previous.run_id, source_event_id=previous.event_id)
        if item != recorded or item["metadata"].get("truncated", True) is not True:
            raise _unavailable()
        previous = reference
    return reference if selected else original


def _walk_references(
    repository: RuntimeRepository, workspace_id: str, thread_id: str, pointer: CitationReferenceInput,
    secrets: tuple[str | None, ...], *, selected: bool = False, original_answer_only: bool = False,
) -> tuple[CitationReference, int]:
    answers: list[tuple[CitationReferenceInput, dict]] = []
    seen: set[tuple[str, str]] = set()
    expected: tuple[str, str] | None = None
    for hops in range(_MAX_ORIGIN_HOPS + 1):
        key = (pointer.run_id, pointer.event_id)
        if key in seen:
            raise _unavailable()
        seen.add(key)
        event = repository.get_thread_citation_event(workspace_id, thread_id, *key)
        payload = event.get("payload") if event else None
        if not isinstance(payload, dict):
            raise _unavailable()
        metadata = payload.get("metadata")
        original = "source_run_id" not in payload and "source_event_id" not in payload
        if isinstance(metadata, dict) and metadata.get("kind") == "human_answer":
            # Do not follow nested updates, even if a stored pointer is cyclic.
            if original_answer_only and (not original or "original_run_id" in metadata):
                raise _unavailable()
            if expected is not None or "tool" in payload or "call_id" in payload:
                raise _unavailable()
            answers.append((pointer, payload))
            if original:
                return _answer_reference(repository, workspace_id, thread_id, answers, secrets, selected), hops
        else:
            if answers or payload.get("source") in ("human_answer", "answer_quote"):
                raise _unavailable()
            reference = _event_reference(event, pointer, secrets)
            identity = (reference.locator, reference.snippet)
            if expected is not None and identity != expected:
                raise _unavailable()
            expected = identity
            if original or selected:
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
        reference, _ = _walk_references(repository, workspace_id, thread_id, pointer, ())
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
