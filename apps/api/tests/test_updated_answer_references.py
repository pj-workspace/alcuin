"""Only accepted, traceable answer updates may serve as private evidence."""
import json

import pytest
from fastapi import HTTPException

from alcuin_api.citation_references import resolve_citation_origin, resolve_citation_reference
from alcuin_core.contracts import CitationReferenceInput
from test_conversation_context import _wait_for_run
from test_human_answer_references import _answer, _citation
from test_human_input import HEADERS, question_client


def _update(client, answer):
    thread, run, receipt, events = _answer(client, "Original audience")
    base = f"/v1/threads/{thread}"
    original = {"run_id": run, "event_id": _citation(events)["id"]}
    accepted = client.post(base + "/runs", headers=HEADERS, json={"input": answer, "updates_answer": original})
    assert accepted.status_code == 202, accepted.text
    update = accepted.json()
    done = _wait_for_run(client, update["id"], HEADERS)
    assert done["status"] == "completed"
    event = _citation(done["events"])
    message = client.app.state.store.get_message("ws_demo", update["input_message_id"])
    metadata = {
        "kind": "human_answer", "thread_id": thread, "run_id": update["id"],
        "original_run_id": run, "original_event_id": original["event_id"],
        "question": receipt["payload"]["question"], "input_id": receipt["payload"]["input_id"],
        "answered_at": message["created_at"],
    }
    if len(answer) > 1200:
        metadata["truncated"] = True
    assert event["payload"]["metadata"] == metadata
    assert event["payload"]["locator"] == f"answer://{thread}/{update['id']}/{metadata['input_id']}"
    return base, original, event, message


def test_answer_update_is_reusable_alongside_the_original_and_through_multiple_hops():
    client, _ = question_client()
    with client:
        answer = "follow-up " + "新" * 1190 + "private tail"
        base, original, event, _ = _update(client, answer)
        pointer = {"run_id": event["run_id"], "event_id": event["id"]}
        preview = client.post(base + "/citation-preview", headers=HEADERS, json=pointer)
        assert preview.status_code == 200, preview.text
        reference = preview.json()
        assert reference["snippet"] == answer[:1200]
        assert reference["retrieved_at"] == reference["metadata"]["answered_at"]
        assert client.post(base + "/runs", headers=HEADERS, json={
            "input": "follow-up", "updates_answer": pointer,
        }).status_code == 422
        other = client.post("/v1/threads", headers=HEADERS, json={"agent_id": "agt_operations"}).json()
        for path in ("/citation-preview", "/citation-origin"):
            for target, headers in [
                (f"/v1/threads/{other['id']}", HEADERS),
                (base, {"X-Alcuin-Workspace": "ws_other"}),
            ]:
                denied = client.post(target + path, headers=headers, json=pointer)
                assert denied.status_code == 422
                assert denied.json() == {"detail": {
                    "code": "citation_reference_unavailable",
                    "message": "This source has no usable recorded excerpt in this conversation.",
                }}
        for hops in range(3):
            origin = client.post(base + "/citation-origin", headers=HEADERS, json=pointer)
            assert origin.status_code == 200, origin.text
            assert origin.json()["reference"] == reference and origin.json()["hops"] == hops
            assert origin.json()["question"] == reference["metadata"]["question"]
            assert "private tail" not in origin.text
            if hops == 2:
                break
            accepted = client.post(base + "/runs", headers=HEADERS, json={
                "input": "follow-up", "citation_references": [original, pointer],
            })
            assert accepted.status_code == 202, accepted.text
            done = _wait_for_run(client, accepted.json()["id"], HEADERS)
            copies = [e for e in done["events"] if e["type"] == "citation.created"]
            assert {e["payload"]["snippet"] for e in copies} == {"Original audience", answer[:1200]}
            copy, = [e for e in copies if e["payload"]["source_event_id"] == pointer["event_id"]]
            pointer = {"run_id": copy["run_id"], "event_id": copy["id"]}


def test_update_requires_exact_message_receipt_and_unique_event_even_after_clipping():
    client, _ = question_client()
    with client:
        base, original, event, message = _update(client, "follow-up " + "x" * 1190 + "credential")
        store = client.app.state.store
        pointer = CitationReferenceInput(run_id=event["run_id"], event_id=event["id"])
        payload = event["payload"]
        meta = payload["metadata"]
        for secret in ("credential", "Original audience"):
            for resolve in (resolve_citation_reference, resolve_citation_origin):
                with pytest.raises(HTTPException) as exc:
                    resolve(store, "ws_demo", meta["thread_id"], pointer, (secret,))
                assert exc.value.status_code == 422

        def rejected():
            response = client.post(base + "/citation-preview", headers=HEADERS, json=pointer.model_dump())
            assert response.status_code == 422 and "credential" not in response.text

        for changes in [
            {"snippet": "other"}, {"tool": "external"}, {"locator": "answer://fake"},
            {"metadata": {**meta, "answered_at": "2001-01-01T00:00:00Z"}},
            {"metadata": {**meta, "original_event_id": "missing"}},
            {"metadata": {key: value for key, value in meta.items() if key != "truncated"}},
        ]:
            with store.connection:
                store.connection.execute("UPDATE events SET payload_json = ? WHERE id = ?",
                                         (json.dumps({**payload, **changes}), event["id"]))
            rejected()
        with store.connection:
            store.connection.execute("UPDATE events SET payload_json = ? WHERE id = ?", (json.dumps(payload), event["id"]))
        text, target = message["parts"]
        for parts in [
            [text], [text, target, target], [{**text, "source": "embed"}, target],
            [text, {**target, "event_id": "missing"}], [text, {**target, "question": "Different?"}],
            [{**text, "text": "changed"}, target],
        ]:
            with store.connection:
                store.connection.execute("UPDATE messages SET parts_json = ? WHERE id = ?",
                                         (json.dumps(parts), message["id"]))
            rejected()
        with store.connection:
            store.connection.execute("UPDATE messages SET parts_json = ? WHERE id = ?",
                                     (json.dumps(message["parts"]), message["id"]))
        assert client.post(base + "/citation-preview", headers=HEADERS, json=pointer.model_dump()).status_code == 200
        duplicate = store.append_event("ws_demo", event["run_id"], "citation.created", payload)
        rejected()
        with store.connection:
            store.connection.execute("DELETE FROM events WHERE id = ?", (duplicate["id"],))
            store.connection.execute("UPDATE events SET payload_json = ? WHERE id = ?", ("{}", original["event_id"]))
        rejected()


def test_preview_origin_and_selection_recheck_newly_protected_values_beyond_the_excerpt(monkeypatch):
    client, _ = question_client()
    with client:
        tail = "newly-protected-test-value"
        base, _, event, _ = _update(client, "follow-up " + "x" * 1190 + tail)
        pointer = {"run_id": event["run_id"], "event_id": event["id"]}
        assert client.post(base + "/citation-preview", headers=HEADERS, json=pointer).status_code == 200
        monkeypatch.setattr(client.app.state.settings, "signing_secret", tail)
        for path, payload in [
            ("/citation-preview", pointer), ("/citation-origin", pointer),
            ("/runs", {"input": "follow-up", "citation_references": [pointer]}),
        ]:
            denied = client.post(base + path, headers=HEADERS, json=payload)
            assert denied.status_code == 422 and tail not in denied.text
            assert denied.json()["detail"]["code"] == "citation_reference_unavailable"
