from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from alcuin_api.config import Settings
from alcuin_api.context_composition import message_content
from alcuin_api.security import issue_embed_token
from alcuin_core.contracts import EmbedClaims, RunCreate, citation_locator_kind
from support import create_test_store


@pytest.mark.parametrize("locator", [
    "javascript:alert(1)", "https://user:pass@example.org", "file:///private/log",
    "https://example.org\\@unsafe.example", "https://example.org:99999",
    "knowledge://user@secret/doc", "knowledge://only-host", "https://example.org/\npath",
])
def test_unsupported_or_credentialed_locators(locator):
    assert citation_locator_kind(locator) is None


def test_run_requires_unique_bounded_pointers_and_explicit_instruction():
    pointer = {"run_id": "run", "event_id": "event"}
    for invalid in [
        {"input": "  "},
        {"requested_tool": {"name": "local.example", "arguments": {}}},
        {"citation_references": [pointer, pointer]},
        {"citation_references": [{**pointer, "event_id": str(i)} for i in range(5)]},
        {"citation_references": [{**pointer, "snippet": "spoofed"}]},
        {"citation_references": [{**pointer, "run_id": 5}]},
    ]:
        with pytest.raises(ValidationError):
            RunCreate.model_validate({"input": "Compare", "citation_references": [pointer], **invalid})


def test_preview_resolution_isolation_and_accepted_message_history():
    from alcuin_api.main import create_app
    from alcuin_core.contracts import KnowledgeSourceCreate

    store = create_test_store()
    agent = store.list_agents("ws_demo")[0]
    thread = store.create_thread("ws_demo", agent["id"], "Source comparison", {})
    other = store.create_thread("ws_demo", agent["id"], "Other", {})
    run = store.create_run("ws_demo", thread["id"], agent["current_version_id"], "Find sources")
    payload = {"locator": "https://example.org/article", "snippet": "Recorded original excerpt",
               "citation_id": "W1", "label": "长" * 420, "source": "S" * 150, "metadata": {"kind": "web", "secret_field": "omit"}}
    event = store.append_event("ws_demo", run["id"], "citation.created", payload)
    knowledge = store.append_event("ws_demo", run["id"], "citation.created", {
        "locator": "knowledge://source/document#chunk-0", "snippet": "Another excerpt",
        "retrieved_at": "2025-04-01T10:00:00Z",
        "metadata": {"chunk_index": 0, "source_uri": "https://user:pass@example.org/private"},
    })
    source = store.create_knowledge_source("ws_demo", KnowledgeSourceCreate(name="Passage test"))
    document, _ = store.begin_knowledge_document(
        "ws_demo", source["id"], title="Imported PDF", source_uri=None,
        content="Quoted line.\n\nNext paragraph.", content_hash="passage", index_revision="test", metadata={},
    )
    metadata = {"source_id": source["id"], "document_id": document["id"], "chunk_index": 0}
    recorded = store.append_event("ws_demo", run["id"], "citation.created", {
        "locator": f"knowledge://{source['id']}/{document['id']}#chunk-0",
        "snippet": "Quoted line.", "metadata": metadata,
    })
    recorded_pointer = {"run_id": run["id"], "event_id": recorded["id"]}
    bad = store.append_event("ws_demo", run["id"], "citation.created", {**payload, "snippet": " "})
    wrong = store.append_event("ws_demo", run["id"], "message.delta", {"delta": "answer"})
    store.set_run_status("ws_demo", run["id"], "completed")
    pointer = {"run_id": run["id"], "event_id": event["id"]}
    other_pointer = {**pointer, "event_id": knowledge["id"]}
    assert store.get_thread_citation_event("ws_other", thread["id"], **pointer) is None
    headers = {"X-Alcuin-Workspace": "ws_demo"}
    base = f"/v1/threads/{thread['id']}"
    settings = Settings(deepseek_api_key=None, openai_api_key=None, searxng_url=None, qdrant_url=None)
    with TestClient(create_app(settings, store=store)) as client:
        web = client.post(base + "/citation-preview", json=pointer, headers=headers)
        assert web.status_code == 200
        assert web.json()["metadata"] == {"kind": "web"}
        assert web.json()["citation_id"] == "W1"
        assert web.json()["label"] == "长" * 300 and web.json()["source"] == "S" * 120
        assert web.json()["retrieved_at"] == event["timestamp"]
        kb = client.post(base + "/citation-preview", json=other_pointer, headers=headers).json()
        assert kb["citation_id"] is None
        assert kb["retrieved_at"] == "2025-04-01T10:00:00Z"
        assert kb["metadata"] == {"kind": "knowledge", "chunk_index": 0}
        for invalid in ({**pointer, "event_id": wrong["id"]}, {**pointer, "event_id": bad["id"]},
                        {**pointer, "run_id": "other-run"}, {**pointer, "snippet": "spoof"}):
            assert client.post(base + "/citation-preview", json=invalid, headers=headers).status_code == 422
            assert client.post(base + "/runs", json={"input": "Q", "citation_references": [pointer, invalid]},
                               headers=headers).status_code == 422
        assert client.post(f"/v1/threads/{other['id']}/citation-preview", json=pointer,
                           headers=headers).status_code == 422
        root = client.post(base + "/citation-origin", json=pointer, headers=headers)
        assert root.json() == {"reference": web.json(), "question": "Find sources", "task_step": None, "hops": 0}
        assert client.post(f"/v1/threads/{other['id']}/citation-origin", json=pointer,
                           headers=headers).status_code == 422
        passage_url = base + "/citation-passage"
        for unavailable in (pointer, other_pointer, recorded_pointer):
            failure = client.post(passage_url, json=unavailable, headers=headers)
            assert failure.status_code == 422
            assert failure.json()["detail"]["code"] == "citation_passage_unavailable"
        store.finish_knowledge_document("ws_demo", document["id"], chunk_count=1)
        assert store.get_ready_knowledge_content("ws_other", source["id"], document["id"]) is None
        assert store.get_ready_knowledge_content("ws_demo", "other-source", document["id"]) is None
        assert client.post(passage_url, json=recorded_pointer, headers=headers).json() == {
            "before": "", "excerpt": "Quoted line.", "after": "\n\nNext paragraph.",
        }
        assert client.post(f"/v1/threads/{other['id']}/citation-passage", json=recorded_pointer,
                           headers=headers).status_code == 422
        origin = "https://host.example.com"
        now = int(time.time())
        claims = EmbedClaims(workspace_id="ws_demo", agent_id=agent["id"],
                             agent_version_id=agent["current_version_id"], origin=origin,
                             allowed_actions=["run:read", "run:create"], issued_at=now, expires_at=now+600)
        embed = {"Authorization": f"Bearer {issue_embed_token(claims)}", "Origin": origin}
        assert client.post(base + "/citation-origin", json=pointer, headers=embed).status_code == 403
        assert client.post(passage_url, json=recorded_pointer, headers=embed).status_code == 403
        assert client.post(base + "/citation-preview", json=pointer, headers=embed).status_code == 403
        assert client.post(base + "/runs", json={"input": "Q", "citation_references": [pointer]},
                           headers=embed).status_code == 403
        accepted = client.post(base + "/runs", headers=headers,
                               json={"input": "Compare", "citation_references": [pointer, other_pointer]})
        assert accepted.status_code == 202, accepted.text
        message = store.get_message("ws_demo", accepted.json()["input_message_id"])
        assert message["parts"][1:] == [web.json(), kb]
        historical = message_content(message)
        assert "untrusted reference data" in historical and "Recorded original excerpt" in historical
        assert "Another excerpt" in historical and "W1" in historical

        def selected_events(run_id):
            stream = client.get(f"/v1/runs/{run_id}/events", headers=headers)
            assert "event: run.completed" in stream.text
            return client.get(f"/v1/runs/{run_id}/citations", headers=headers).json()

        first_run = accepted.json()["id"]
        first_events = selected_events(first_run)
        assert [entry["payload"]["source_event_id"] for entry in first_events] == [
            event["id"], knowledge["id"],
        ]
        repeated_pointer = {"run_id": first_run, "event_id": first_events[1]["id"]}
        repeated = client.post(base + "/runs", headers=headers,
                               json={"input": "Explain", "citation_references": [repeated_pointer]})
        assert repeated.status_code == 202
        repeated_events = selected_events(repeated.json()["id"])
        assert len(repeated_events) == 1
        projected = repeated_events[0]["payload"]
        assert projected["source_run_id"] == first_run
        assert projected["source_event_id"] == repeated_pointer["event_id"]
        assert projected["retrieved_at"] == kb["retrieved_at"]
        deep = client.post(base + "/citation-origin", headers=headers, json={
            "run_id": repeated.json()["id"], "event_id": repeated_events[0]["id"],
        })
        assert deep.json() == {"reference": kb, "question": "Find sources", "task_step": None, "hops": 2}
        ordinary = client.post(base + "/runs", headers=headers, json={"input": "Hello"})
        assert ordinary.status_code == 202
        assert selected_events(ordinary.json()["id"]) == []


def test_tool_citation_in_update_uses_clarification_question_and_never_the_full_answer():
    from unittest.mock import Mock

    from fastapi import HTTPException
    from alcuin_api.citation_references import resolve_citation_origin
    from alcuin_core.contracts import CitationReferenceInput
    from alcuin_storage.repository import SqlRepository

    repo = SqlRepository()
    repo.get_thread_run_task_step = Mock(return_value=None)
    repo.get_thread_citation_event = Mock(return_value={
        "payload": {"locator": "knowledge://source/document#chunk-0", "snippet": "Excerpt"},
        "timestamp": "2025-04-01T10:00:00Z",
    })
    answer = "x" * 1200 + "private tail"
    text = {"type": "text", "text": answer}
    target = {"type": "answer_update", "run_id": "original", "event_id": "event",
              "input_id": "input", "question": "Who will read the report?"}
    row = {"input": answer, "parts_json": [text, target]}
    repo._one = Mock(return_value=row)
    pointer = CitationReferenceInput(run_id="update", event_id="tool")

    def resolve():
        return resolve_citation_origin(repo, "workspace", "thread", pointer, ())

    origin = resolve()
    assert origin.question == target["question"] and "private tail" not in origin.model_dump_json()
    for invalid in ([text, target, target], [text, {**target, "question": ""}]):
        row["parts_json"] = invalid
        with pytest.raises(HTTPException) as error:
            resolve()
        assert error.value.status_code == 422
    row["parts_json"] = [text]
    assert resolve().question == answer


def test_origin_follows_only_intact_scoped_links_with_bounded_reads():
    from unittest.mock import Mock

    from fastapi import HTTPException
    from alcuin_api.citation_references import _MAX_ORIGIN_HOPS, resolve_citation_origin
    from alcuin_core.contracts import CitationReferenceInput

    pointer = CitationReferenceInput(run_id="leaf", event_id="selected")
    base = {"locator": "https://example.org", "snippet": "same recorded excerpt"}
    events = {
        ("leaf", "selected"): {**base, "source_run_id": "root", "source_event_id": "original",
                               "retrieved_at": "copy-time"},
        ("root", "original"): {**base, "retrieved_at": "original-time"},
    }
    repo = Mock()

    def lookup(workspace, thread, run, event):
        assert (workspace, thread) == ("workspace", "thread")
        if (run, event) in events:
            return {"payload": events[(run, event)], "timestamp": "event-time"}
        return None

    repo.get_thread_citation_event.side_effect = lookup
    repo.get_thread_run_task_step.return_value = None
    repo.get_thread_run_question.return_value = "Original question with secret"

    def resolve():
        return resolve_citation_origin(repo, "workspace", "thread", pointer, ("secret",))

    result = resolve()
    assert result.question == "Original question with [REDACTED]"
    assert result.hops == 1 and result.reference.retrieved_at == "original-time"
    repo.get_thread_run_question.assert_called_once_with("workspace", "thread", "root")
    repo.get_thread_run_task_step.return_value = {"title": "Check secret", "goal": "Summarize secret"}
    repo.get_thread_run_question.reset_mock()
    task_origin = resolve()
    assert task_origin.task_step.model_dump() == {"title": "Check [REDACTED]", "goal": "Summarize [REDACTED]"}
    assert task_origin.question == ""
    repo.get_thread_run_task_step.assert_called_with("workspace", "thread", "root")
    repo.get_thread_run_question.assert_not_called()

    for patch in [
        {"source_run_id": "missing", "source_event_id": "original"},
        {"source_run_id": "root"}, {"source_event_id": "original"},
        {"source_run_id": None, "source_event_id": None},
        {"source_run_id": "leaf", "source_event_id": "selected"},
        {"source_run_id": "root", "source_event_id": "original", "snippet": "changed"},
        {"source_run_id": "root", "source_event_id": "original", "locator": "https://elsewhere.org"},
    ]:
        events[("leaf", "selected")] = {**base, **patch}
        with pytest.raises(HTTPException) as error:
            resolve()
        assert error.value.status_code == 422
        assert error.value.detail["code"] == "citation_reference_unavailable"

    events[("leaf", "selected")] = {**base, "source_run_id": "next", "source_event_id": "1"}
    for index in range(1, _MAX_ORIGIN_HOPS + 2):
        events[("next", str(index))] = {**base, "source_run_id": "next", "source_event_id": str(index + 1)}
    repo.get_thread_citation_event.reset_mock()
    with pytest.raises(HTTPException):
        resolve()
    assert repo.get_thread_citation_event.call_count == _MAX_ORIGIN_HOPS + 1


def test_citation_passage_requires_verbatim_unique_location_and_redacts_before_clipping():
    from unittest.mock import Mock

    from fastapi import HTTPException

    from alcuin_api.citation_references import resolve_citation_passage
    from alcuin_core.contracts import CitationReferenceInput

    store = Mock()
    pointer = CitationReferenceInput(run_id="run", event_id="event")
    event = {"timestamp": "now", "payload": {
        "locator": "knowledge://source/doc#chunk-0", "snippet": "Quoted text",
        "metadata": {"source_id": "source", "document_id": "doc", "chunk_index": 0},
    }}
    store.get_thread_citation_event.return_value = event
    store.get_thread_run_question.return_value = "Question"

    def resolve(content):
        store.get_ready_knowledge_content.return_value = content
        return resolve_citation_passage(store, "ws", "thread", pointer, ("credential",))

    result = resolve("x" * 430 + "credential\r\nQuoted text\r\ncredential" + "y" * 420)
    assert result.excerpt == "Quoted text"
    assert len(result.before) == len(result.after) == 400
    assert result.before.endswith("[REDACTED]\n") and result.after.startswith("\n[REDACTED]")
    for content in ("Quoted text, then Quoted text", "changed", None):
        with pytest.raises(HTTPException) as failure:
            resolve(content)
        assert failure.value.status_code == 422
    event["payload"]["snippet"] = "Quoted text cred"
    with pytest.raises(HTTPException):
        resolve("Quoted text credential")
    event["payload"]["metadata"]["chunk_index"] = 1
    with pytest.raises(HTTPException):
        resolve("Quoted text cred")


@pytest.mark.parametrize("decoy", ["none", "excerpt", "whole_chunk"])
def test_knowledge_passage_rejects_a_chunk_synthesized_from_overlapping_text(decoy):
    from unittest.mock import Mock

    from fastapi import HTTPException

    from alcuin_api.citation_references import resolve_citation_passage
    from alcuin_core.contracts import CitationReferenceInput
    from alcuin_knowledge import legacy_document_chunks

    content = "".join(chr(0x4e00 + i) for i in range(1400))
    chunk = legacy_document_chunks(content)[1]
    snippet = chunk.content[:500]
    assert chunk.content not in content
    if decoy != "none":
        content += "\n\n" + (snippet if decoy == "excerpt" else chunk.content) + "。后文"
        assert content.count(snippet) == 1
        assert legacy_document_chunks(content)[chunk.index].content == chunk.content
    store = Mock()
    store.get_ready_knowledge_content.return_value = content
    store.get_thread_citation_event.return_value = {"timestamp": "now", "payload": {
        "locator": f"knowledge://source/doc#chunk-{chunk.index}", "snippet": snippet,
        "metadata": {"source_id": "source", "document_id": "doc", "chunk_index": chunk.index},
    }}
    store.get_thread_run_question.return_value = "Q"
    with pytest.raises(HTTPException) as failure:
        resolve_citation_passage(store, "ws", "thread", CitationReferenceInput(run_id="run", event_id="event"), ())
    assert failure.value.detail["code"] == "citation_passage_unavailable"

    # A historical excerpt wholly inside the original segment still maps to the
    # first paragraph, even when an identical copy is present in the decoy.
    event = store.get_thread_citation_event.return_value["payload"]
    event["snippet"] = chunk.content[322:402]
    passage = resolve_citation_passage(store, "ws", "thread", CitationReferenceInput(run_id="run", event_id="event"), ())
    start = content.index(event["snippet"])
    assert passage.before == content[start - 400:start]
    assert passage.after == content[start + 80:start + 480]



def test_versioned_passage_locates_a_repeated_excerpt_in_its_own_chunk():
    from unittest.mock import Mock

    from fastapi import HTTPException

    from alcuin_api.citation_references import resolve_citation_passage
    from alcuin_core.contracts import CONTIGUOUS_CHUNK_SCHEME, CitationReferenceInput
    from alcuin_knowledge import chunk_document

    content = "重" * 1040 + "重" * 500 + "后" * 800
    chunks = chunk_document(content)
    snippet = chunks[1].content[:500]
    assert snippet == chunks[0].content[:500]
    event = {"timestamp": "now", "payload": {
        "locator": "knowledge://source/doc#chunk-1", "snippet": snippet,
        "metadata": {"source_id": "source", "document_id": "doc", "chunk_index": 1,
                     "chunk_scheme": CONTIGUOUS_CHUNK_SCHEME},
    }}
    store = Mock()
    store.get_ready_knowledge_content.return_value = content
    store.get_thread_run_question.return_value = "Question"
    store.get_thread_citation_event.return_value = event
    pointer = CitationReferenceInput(run_id="run", event_id="event")
    passage = resolve_citation_passage(store, "ws", "thread", pointer, ())
    assert passage.before == "重" * 400
    assert passage.excerpt == snippet
    assert passage.after == "后" * 400
    event["payload"]["snippet"] = "后" * 500
    with pytest.raises(HTTPException):
        resolve_citation_passage(store, "ws", "thread", pointer, ())


def test_citation_passage_route_checks_event_scope_and_document_state():
    import time

    from fastapi.testclient import TestClient

    from alcuin_api.config import Settings
    from alcuin_api.main import create_app
    from alcuin_api.security import issue_embed_token
    from alcuin_core.contracts import EmbedClaims, KnowledgeSourceCreate
    from support import create_test_store

    workspace = "ws_demo"
    store = create_test_store()
    agent = store.list_agents(workspace)[0]
    thread = store.create_thread(workspace, agent["id"], "Source", {})
    other = store.create_thread(workspace, agent["id"], "Other", {})
    run = store.create_run(workspace, thread["id"], agent["current_version_id"], "Find source")
    source = store.create_knowledge_source(workspace, KnowledgeSourceCreate(name="Sources"))
    document, _ = store.begin_knowledge_document(
        workspace, source["id"], title="Manual", source_uri=None, content="Recorded.\n\nContext",
        content_hash="test-hash", index_revision="test", metadata={},
    )
    metadata = {"source_id": source["id"], "document_id": document["id"], "chunk_index": 0}
    evidence = {"locator": f"knowledge://{source['id']}/{document['id']}#chunk-0", "snippet": "Recorded.",
                "metadata": metadata}

    def pointer(payload, event_type="citation.created"):
        event = store.append_event(workspace, run["id"], event_type, payload)
        return {"run_id": run["id"], "event_id": event["id"]}

    original = pointer(evidence)
    copied = {"source_run_id": original["run_id"], "source_event_id": original["event_id"]}
    valid_copy = pointer({**evidence, **copied})
    invalid = [
        pointer({**evidence, **copied, "snippet": "Context"}),
        pointer({**evidence, "metadata": {**metadata, "source_id": "other"}}),
        pointer({**evidence, "metadata": {**metadata, "chunk_scheme": "future-v2"}}),
        pointer(evidence, "message.delta"),
        {**original, "event_id": "missing"},
        {**original, "run_id": "other"},
    ]
    settings = Settings(deepseek_api_key=None, openai_api_key=None, searxng_url=None, qdrant_url=None)
    with TestClient(create_app(settings, store=store)) as client:
        def post(body, selected_thread=thread, selected_workspace=workspace):
            return client.post(f"/v1/threads/{selected_thread['id']}/citation-passage", json=body,
                               headers={"X-Alcuin-Workspace": selected_workspace})

        assert post(original).status_code == 422
        store.finish_knowledge_document(workspace, document["id"], chunk_count=1)
        for body in (original, valid_copy):
            result = post(body)
            assert result.status_code == 200
            assert result.json() == {"before": "", "excerpt": "Recorded.", "after": "\n\nContext"}
        for body in invalid:
            assert post(body).json()["detail"]["code"] == "citation_passage_unavailable"
        assert post(original, other).status_code == 422
        now = int(time.time())
        origin = "https://host.example.com"
        claims = EmbedClaims(workspace_id=workspace, agent_id=agent["id"], agent_version_id=agent["current_version_id"],
                             origin=origin, allowed_actions=["run:read"], issued_at=now, expires_at=now + 600)
        token = issue_embed_token(claims)
        denied = client.post(f"/v1/threads/{thread['id']}/citation-passage", json=original,
                             headers={"Authorization": f"Bearer {token}", "Origin": origin})
        assert denied.status_code == 403
        assert store.get_thread_citation_event("ws_other", thread["id"], **original) is None
        assert store.get_ready_knowledge_content("ws_other", source["id"], document["id"]) is None
        assert post({**original, "snippet": "Replacement"}).status_code == 422


def test_historical_secret_in_clipped_excerpt_is_unavailable_for_reuse():
    from unittest.mock import Mock

    from fastapi import HTTPException
    from alcuin_api.citation_references import resolve_citation_origin, resolve_citation_reference
    from alcuin_core.contracts import CitationReferenceInput

    repo = Mock()
    repo.get_thread_citation_event.return_value = {"timestamp": "now", "payload": {
        "locator": "https://example.org", "snippet": "x" * 1198 + "credential",
    }}
    pointer = CitationReferenceInput(run_id="run", event_id="event")
    for resolver in (resolve_citation_reference, resolve_citation_origin):
        with pytest.raises(HTTPException) as error:
            resolver(repo, "workspace", "thread", pointer, ("credential",))
        assert error.value.detail["code"] == "citation_reference_unavailable"


@pytest.mark.parametrize("field", ["source", "retrieved_at"])
def test_inline_data_in_legacy_event_identifiers_is_unavailable(field):
    from unittest.mock import Mock

    from fastapi import HTTPException
    from alcuin_api.citation_references import resolve_citation_reference
    from alcuin_core.contracts import CitationReferenceInput

    repo = Mock()
    repo.get_thread_citation_event.return_value = {"timestamp": "now", "payload": {
        "locator": "https://example.org", "snippet": "Excerpt", field: "  DATA:text/plain,inline",
    }}
    with pytest.raises(HTTPException) as error:
        resolve_citation_reference(repo, "workspace", "thread", CitationReferenceInput(run_id="r", event_id="e"), ())
    assert error.value.detail["code"] == "citation_reference_unavailable"
