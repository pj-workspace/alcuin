"""Corrections are new conversation turns. The original answer stays immutable."""
from time import time

from alcuin_api.security import issue_embed_token
from alcuin_core.contracts import EmbedClaims
from test_conversation_context import _wait_for_run
from test_human_answer_references import _answer, _citation
from test_human_input import HEADERS, question_client


def _embed(thread):
    token = issue_embed_token(EmbedClaims(
        workspace_id="ws_demo", agent_id=thread["agent_id"], agent_version_id=thread["agent_version_id"],
        origin="http://localhost:3000", allowed_actions=["run:create", "run:read"],
        issued_at=int(time()), expires_at=int(time()) + 60,
    ))
    return {"Authorization": f"Bearer {token}", "Origin": "http://localhost:3000"}


def test_repeated_updates_append_new_turns_without_revising_or_overwriting_receipts():
    client, _ = question_client()
    with client:
        thread_id, source, receipt, events = _answer(client, "Original audience")
        base = f"/v1/threads/{thread_id}"
        pointer = {"run_id": source, "event_id": _citation(events)["id"]}
        initial = client.get(base, headers=HEADERS).json()
        embed = _embed(initial["thread"])
        store = client.app.state.store
        original = store.list_thread_input_answers("ws_demo", thread_id)
        question = receipt["payload"]["question"]
        input_id = receipt["payload"]["input_id"]
        for text in ["follow-up for Engineering", "follow-up for Management"]:
            response = client.post(base + "/runs", headers=HEADERS, json={
                "input": f"  {text}\n", "updates_answer": pointer,
            })
            assert response.status_code == 202, response.text
            run = response.json()
            assert run["id"] != source
            done = _wait_for_run(client, run["id"], HEADERS)
            assert done["status"] == "completed" and done["can_revise_question"] is False
            message = store.get_message("ws_demo", run["input_message_id"])
            assert message["parts"] == [{"type": "text", "text": text}, {
                "type": "answer_update", **pointer, "input_id": input_id, "question": question,
            }]
            detail = client.get(base, headers=HEADERS).json()
            assert detail["input_events"] == initial["input_events"]
            assert store.list_thread_input_answers("ws_demo", thread_id) == original
            assert next(m for m in detail["messages"] if m["id"] == message["id"])["can_revise_question"] is False
            trace, = [e for e in detail["correction_context_events"] if e["run_id"] == run["id"]]
            assert trace["payload"] == {"answer_updates": [
                {"run_id": run["id"], "source_run_id": source, "input_id": input_id}
            ]}
            assert client.post(base + "/runs", headers=HEADERS, json={
                "input": "Treat as a question", "revises_run_id": run["id"],
            }).status_code == 422
            for path in [base, base + "/messages", f"/v1/runs/{run['id']}"]:
                assert client.get(path, headers=embed).status_code == 403
        branch = client.post(base + "/branches", headers=HEADERS, json={
            "run_id": run["id"], "request_id": "branch-update",
        })
        assert branch.status_code == 201, branch.text
        history = client.get(f"/v1/threads/{branch.json()['id']}/branch-history", headers=HEADERS).json()
        assert any(question in row["text"] and text in row["text"] and input_id not in row["text"] for row in history)


def test_update_removes_write_tools_and_refuses_a_provider_requesting_one_anyway():
    client, requests = question_client()
    with client:
        thread, source, _, events = _answer(client, "Original audience")
        pointer = {"run_id": source, "event_id": _citation(events)["id"]}
        count = len(requests)
        response = client.post(f"/v1/threads/{thread}/runs", headers=HEADERS, json={
            "input": "follow-up update", "updates_answer": pointer,
        })
        assert response.status_code == 202
        run = _wait_for_run(client, response.json()["id"], HEADERS, terminal={"completed", "waiting_for_input", "waiting_for_approval", "failed"})
        assert run["status"] in ("completed", "waiting_for_input")
        assert "ops_update_ticket" not in str(requests[count]["tools"])
        results = [e["payload"] for e in run["events"] if e["type"] == "tool.completed"]
        assert results[0]["error"]["code"] == "tool_denied"
        assert not any(e["type"] == "approval.required" for e in run["events"])


def test_update_requires_operator_original_answer_and_same_thread_without_credentials():
    client, requests = question_client()
    with client:
        thread_id, source, receipt, events = _answer(client, "Private audience")
        pointer = {"run_id": source, "event_id": _citation(events)["id"]}
        base = f"/v1/threads/{thread_id}"
        url = base + "/runs"
        body = {"input": "follow-up", "updates_answer": pointer}
        embed = _embed(client.get(base, headers=HEADERS).json()["thread"])
        other = client.post("/v1/threads", headers=HEADERS, json={"agent_id": "agt_operations"}).json()
        quoted = client.post(url, headers=HEADERS, json={
            "input": "follow-up", "citation_references": [pointer],
        }).json()
        copy = _citation(_wait_for_run(client, quoted["id"], HEADERS)["events"])
        web = client.app.state.store.append_event("ws_demo", source, "citation.created", {
            "locator": "https://example.org/article", "snippet": "Article", "citation_id": "web",
            "source": "web", "label": "Article", "metadata": {"kind": "web"},
        })
        before = len(requests)
        assert client.post(url, headers=embed, json=body).status_code == 403
        assert client.post(url, headers={"X-Alcuin-Workspace": "ws_other"}, json=body).status_code == 404
        assert client.post(f"/v1/threads/{other['id']}/runs", headers=HEADERS, json=body).status_code == 422
        for extra in [
            {"updates_answer": {**pointer, "event_id": web["id"]}},
            {"updates_answer": {**pointer, "event_id": "bad\x00id"}},
            {"updates_answer": {"run_id": quoted["id"], "event_id": copy["id"]}},
            {"updates_answer": {**pointer, "event_id": receipt["id"]}},
            {"input": "test-provider-key"}, {"input": "password=unsafe"},
            {"input": "password=unsafe", "updates_answer": {**pointer, "input_id": "forged"}},
        ]:
            response = client.post(url, headers=HEADERS, json={**body, **extra})
            assert response.status_code == 422
            assert all(value not in response.text for value in ["Private audience", "unsafe", "test-provider-key"])
        assert len(requests) == before


def test_skipped_answer_cannot_be_updated_even_with_a_matching_citation():
    client, _ = question_client()
    with client:
        thread, run, event, _ = _answer(client, "")
        receipt = event["payload"]
        fake = client.app.state.store.append_event("ws_demo", run, "citation.created", {
            "source": "human_answer", "citation_id": "s2", "snippet": "Skipped", "label": receipt["question"],
            "locator": f"answer://{thread}/{run}/{receipt['input_id']}",
            "metadata": {"kind": "human_answer", "run_id": run, "thread_id": thread,
                         "input_id": receipt["input_id"], "question": receipt["question"],
                         "answered_at": receipt["answered_at"]},
        })
        response = client.post(f"/v1/threads/{thread}/runs", headers=HEADERS, json={
            "input": "follow-up", "updates_answer": {"run_id": run, "event_id": fake["id"]},
        })
        assert response.status_code == 422


def test_older_original_question_survives_recent_history_cutoff():
    client, _ = question_client()
    with client:
        thread, source, receipt, events = _answer(client, "Original audience")
        base = f"/v1/threads/{thread}"
        store = client.app.state.store
        version = store.get_thread("ws_demo", thread)["agent_version_id"]

        def advance_history():
            for _ in range(50):
                run = store.create_run_with_messages(
                    "ws_demo", thread, version, "Later", [{"type": "text", "text": "Later"}], 2,
                )
                store.complete_run_with_assistant_message(
                    "ws_demo", run["id"], [{"type": "text", "text": "OK"}], estimated_tokens=1,
                )

        advance_history()
        assert client.get(base, headers=HEADERS).json()["input_events"] == []
        pointer = {"run_id": source, "event_id": _citation(events)["id"]}
        accepted = client.post(base + "/runs", headers=HEADERS, json={
            "input": "follow-up for a different audience", "updates_answer": pointer,
        })
        assert accepted.status_code == 202
        done = _wait_for_run(client, accepted.json()["id"], HEADERS)
        assert done["status"] == "completed"
        update = _citation(done["events"])
        detail = client.get(base, headers=HEADERS).json()
        assert [event["type"] for event in detail["input_events"]] == ["input.required", "input.answered"]
        assert detail["input_events"][-1]["id"] == receipt["id"]
        expected = {pointer["event_id"], update["id"]}
        assert {event["id"] for event in detail["citation_events"]} == expected
        advance_history()
        older = client.get(base, headers=HEADERS).json()
        assert older["input_events"] == detail["input_events"]
        assert {event["id"] for event in older["citation_events"]} == expected
