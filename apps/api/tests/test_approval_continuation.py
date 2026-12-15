"""Real Studio approval boundaries with a deterministic streaming provider."""
import json
from dataclasses import replace

import httpx
import pytest
from fastapi.testclient import TestClient

from alcuin_api.config import Settings
from alcuin_api.main import create_app
from alcuin_core.tools import ToolCitation
from alcuin_operations_copilot import operations_demo_adapter, seed_operations_demo
from alcuin_storage import RepositoryConflict
from support import create_test_store
from test_attachments import upload
from test_conversation_context import _wait_for_run
from test_task_hardening_races import _waiting_approval_fixture
from test_tasks import _wait_for_task

HEADERS = {"X-Alcuin-Workspace": "ws_demo"}
CORRECTION = "先保持观察，等确认后再更新。"
NOTE = "Operator audit note only"


def stream_response(calls=(), content="Approval decision incorporated into the final report."):
    delta = {"tool_calls": [
        {"index": index, "id": call_id, "function": {"name": name, "arguments": json.dumps(arguments)}}
        for index, (call_id, name, arguments) in enumerate(calls)
    ]} if calls else {"content": content}
    return httpx.Response(200, text=f"data: {json.dumps({'choices': [{'delta': delta}]})}\n\ndata: [DONE]\n\n",
                          headers={"content-type": "text/event-stream"})


def approval_client(request_sibling_again=False, *, request_revision=False, request_followup_write=False):
    store = create_test_store()
    seed_operations_demo(store)
    payloads, executions = [], []

    async def adapter(context, tool_name, arguments):
        executions.append((tool_name, dict(arguments)))
        result = await operations_demo_adapter(context, tool_name, arguments)
        if tool_name == "ops.update_ticket":
            assert context.mutation_authorized
            return replace(result, citations=(ToolCitation("Update receipt", "Operations Toolkit", "ops://receipts/INC-104"),))
        return result

    async def provider(request):
        body = json.loads(request.content)
        if not body.get("tools"):
            return stream_response(content="Ticket update")
        user_message = next((m for m in reversed(body["messages"]) if m["role"] == "user"), {})
        if "Bind the report for later review" in str(user_message.get("content")):
            return stream_response(content="Report received.")
        payloads.append(body)
        if len(payloads) == 1:
            return stream_response([("read", "ops_search_incidents", {"query": "current incident"})])
        if len(payloads) == 2:
            return stream_response([
                ("mutation", "ops_update_ticket", {"ticket_id": "INC-104", "status": "resolved"}),
                ("deferred", "ops_search_incidents", {"query": "verify after decision"}),
            ])
        if len(payloads) == 3 and request_sibling_again:
            # A new model request, not automatic execution of the suspended sibling.
            return stream_response([("fresh-read", "ops_search_incidents", {"query": "verify after decision"})])
        if len(payloads) == 3 and request_revision:
            return stream_response([("revision", "ops_update_ticket", {"ticket_id": "INC-104", "status": "monitoring"})])
        if len(payloads) == 4 and request_followup_write:
            return stream_response([("new-write", "ops_update_ticket", {"ticket_id": "INC-104", "status": "open"})])
        return stream_response()

    app = create_app(Settings(deepseek_api_key="test-provider-key", deepseek_base_url="http://provider.test/v1",
                              deepseek_protocol="chat_completions", openai_api_key=None),
                     store=store, provider_transport=httpx.MockTransport(provider),
                     builtin_adapters={"operations-demo": adapter})
    return TestClient(app), payloads, executions


def start_approval(client):
    thread = client.post("/v1/threads", headers=HEADERS, json={"agent_id": "agt_operations"}).json()
    response = client.post(f"/v1/threads/{thread['id']}/runs", headers=HEADERS, json={"input": "Resolve the ticket and summarize the result"})
    assert response.status_code == 202, response.text
    run = response.json()
    snapshot = _wait_for_run(client, run["id"], HEADERS, terminal={"waiting_for_approval", "failed"})
    assert snapshot["status"] == "waiting_for_approval", snapshot
    approval = next(e["payload"] for e in snapshot["events"] if e["type"] == "approval.required")
    return thread, run, approval


@pytest.mark.parametrize("decision", ["approved", "denied"])
@pytest.mark.parametrize("request_sibling_again", [False, True])
def test_studio_approval_resumes_same_model_loop_without_replaying_tools(decision, request_sibling_again):
    client, payloads, executions = approval_client(request_sibling_again)
    with client:
        thread, run, approval = start_approval(client)
        store = client.app.state.store
        assert executions == [("ops.search_incidents", {"query": "current incident"})]
        checkpoint = json.loads(store._one("SELECT checkpoint_json FROM approval_continuations WHERE approval_id = ?", (approval["approval_id"],))["checkpoint_json"])
        assert checkpoint["next_step"] == 2
        assert checkpoint["tool_call_counts"] == {"ops.search_incidents": 1, "ops.update_ticket": 1}
        url = f"/v1/runs/{run['id']}/approvals/{approval['approval_id']}"
        body = {"decision": decision, "note": "Reviewed the intended update"}
        assert client.post(url, headers={"X-Alcuin-Workspace": "ws_other"}, json=body).status_code == 404
        assert client.post(f"/v1/threads/{thread['id']}/runs", headers=HEADERS, json={"input": "another"}).status_code == 409
        store.recover_interrupted_runs()
        assert store.get_run("ws_demo", run["id"])["status"] == "waiting_for_approval"
        public = json.dumps(client.get(f"/v1/runs/{run['id']}", headers=HEADERS).json())
        public += json.dumps(client.get(f"/v1/threads/{thread['id']}", headers=HEADERS).json())
        public += client.get(f"/v1/runs/{run['id']}/events", headers=HEADERS).text
        for private_key in ("checkpoint_json", "continuation", "next_step", "tool_call_counts", "_correction_binding"):
            assert private_key not in public
        response = client.post(url, headers=HEADERS, json=body)
        assert response.status_code == 200, response.text
        done = _wait_for_run(client, run["id"], HEADERS)
        assert done["status"] == "completed", done
        assert done["id"] == run["id"]
        assert len(payloads) == 3 + int(request_sibling_again)
        assert payloads[2]["messages"][-1]["role"] == "tool"
        assert body["note"] not in json.dumps(payloads)
        decided, = [e["payload"] for e in done["events"] if e["type"] == "approval.decided"]
        assert "correction" not in decided
        results = {m["tool_call_id"]: json.loads(m["content"]) for m in payloads[2]["messages"] if m["role"] == "tool"}
        assert set(results) == {"read", "mutation", "deferred"}
        assert results["deferred"]["status"] == "deferred"
        if decision == "approved":
            assert results["mutation"]["data"]["updated"] is True
            evidence = results["mutation"]["evidence"]
            assert evidence[0]["citation_id"]
            assert evidence[0]["locator"] == "ops://receipts/INC-104"
            assert any(e["type"] == "citation.created" and e["payload"].get("citation_id") == evidence[0]["citation_id"] for e in done["events"])
        else:
            assert results["mutation"]["status"] == "denied"
        expected = [("ops.search_incidents", {"query": "current incident"})]
        if decision == "approved":
            expected.append(("ops.update_ticket", {"ticket_id": "INC-104", "status": "resolved"}))
        if request_sibling_again:
            expected.append(("ops.search_incidents", {"query": "verify after decision"}))
        assert executions == expected
        assert sum(e["type"] == "run.started" for e in done["events"]) == 1
        assert sum(e["type"] == "run.completed" for e in done["events"]) == 1
        assert any(e["type"] == "message.delta" and "final report" in e["payload"].get("delta", "") for e in done["events"])
        assert not any(e["type"] == "tool.completed" and e["payload"].get("call_id") == "deferred" for e in done["events"])
        assert store._one("SELECT checkpoint_json FROM approval_continuations WHERE approval_id = ?", (approval["approval_id"],))["checkpoint_json"] is None
        assert client.post(url, headers=HEADERS, json=body).status_code == 409
        assert executions == expected


def test_correction_follows_denial_and_a_revised_write_requires_fresh_approval():
    client, payloads, executions = approval_client(request_revision=True)
    with client:
        thread, run, original = start_approval(client)
        assert original["can_correct"] is True
        assert "corrected_from_approval_id" not in original
        run_url = f"/v1/runs/{run['id']}"
        url = f"{run_url}/approvals/{original['approval_id']}"
        correction = "先改为 monitoring，暂时不要关闭。"
        body = {"decision": "denied", "note": "Private audit note", "correction": f"  {correction}\n"}
        response = client.post(url, headers=HEADERS, json=body)
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "denied"
        pending = _wait_for_run(client, run["id"], HEADERS, terminal={"waiting_for_approval", "completed", "failed"})
        assert pending["status"] == "waiting_for_approval", pending
        assert len(payloads) == 3
        messages = payloads[-1]["messages"]
        denied, instruction = messages[-2:]
        assert denied["role"] == "tool" and denied["tool_call_id"] == "mutation"
        assert json.loads(denied["content"])["status"] == "denied"
        assert instruction == {"role": "user", "content": correction}
        assert correction not in json.dumps(messages[:-1], ensure_ascii=False)
        assert body["note"] not in json.dumps(payloads)
        first, revised = [e["payload"] for e in pending["events"] if e["type"] == "approval.required"]
        assert first["approval_id"] == revised["corrected_from_approval_id"] == original["approval_id"]
        assert revised["approval_id"] != original["approval_id"]
        assert revised["can_correct"] is True
        assert first["display_arguments"]["status"] == "resolved"
        assert revised["display_arguments"]["status"] == "monitoring"
        assert client.post(url, headers=HEADERS, json=body).status_code == 409
        assert executions == [("ops.search_incidents", {"query": "current incident"})]

        revised_url = f"{run_url}/approvals/{revised['approval_id']}"
        assert client.post(revised_url, headers=HEADERS, json={"decision": "approved"}).status_code == 200
        done = _wait_for_run(client, run["id"], HEADERS)
        assert done["status"] == "completed", done
        assert sum(e["type"] == "run.started" for e in done["events"]) == 1
        assert len(payloads) == 4
        assert body["note"] not in json.dumps(payloads)
        assert payloads[-1]["messages"].count(instruction) == 1
        assert executions == [
            ("ops.search_incidents", {"query": "current incident"}),
            ("ops.update_ticket", {"ticket_id": "INC-104", "status": "monitoring"}),
        ]
        thread_url = f"/v1/threads/{thread['id']}"
        history = client.get(thread_url, headers=HEADERS).json()["approval_events"]
        assert [e["type"] for e in history] == ["approval.required", "approval.decided", "tool.completed"] * 2
        assert {e["run_id"] for e in history} == {run["id"]}
        _, decision, receipt, replacement, accepted, result = [e["payload"] for e in history]
        assert decision["approval_id"] == receipt["approval_id"] == original["approval_id"]
        assert decision["decision"] == receipt["status"] == "denied"
        assert decision["correction"] == correction and decision["note"] == body["note"]
        assert replacement["corrected_from_approval_id"] == original["approval_id"]
        assert accepted["approval_id"] == result["approval_id"] == revised["approval_id"]
        assert "correction" not in accepted and result["status"] == "succeeded"
        stream = client.get(f"{run_url}/events?protocol=chat", headers=HEADERS)
        frames = [json.loads(line[6:]) for line in stream.text.splitlines() if line.startswith("data: {")]
        assert next(f for f in frames if f["type"] == "approval-decided")["correction"] == correction
        linked = [f for f in frames if f["type"] == "approval-required" and "corrected_from_approval_id" in f]
        assert [f["approval_id"] for f in linked] == [revised["approval_id"]]
        assert linked[0]["corrected_from_approval_id"] == original["approval_id"]


def corrected_thread(client):
    thread, run, approval = start_approval(client)
    url = f"/v1/runs/{run['id']}/approvals/{approval['approval_id']}"
    response = client.post(url, headers=HEADERS, json={
        "decision": "denied", "correction": CORRECTION, "note": NOTE,
    })
    assert response.status_code == 200, response.text
    done = _wait_for_run(client, run["id"], HEADERS)
    assert done["status"] == "completed", done
    decision, = [e for e in done["events"] if e["type"] == "approval.decided"]
    assert decision["payload"]["correction"] == CORRECTION
    return f"/v1/threads/{thread['id']}", {
        "run_id": run["id"], "approval_id": approval["approval_id"], "event_id": decision["id"],
    }


def assembled(run):
    event, = [e for e in run["events"] if e["type"] == "context.assembled"]
    return event


def historical_changes(message):
    _, marker, block = message["content"].rpartition("\n\nHistorical user corrections to denied proposals")
    assert marker
    return json.loads(block.splitlines()[-1])


@pytest.mark.parametrize("decision, outcome", [("approved", "succeeded"), ("denied", "declined")])
def test_later_studio_run_includes_outcome_of_linked_revision(decision, outcome):
    client, payloads, executions = approval_client(request_revision=True)
    with client:
        thread, run, original = start_approval(client)
        approvals = f"/v1/runs/{run['id']}/approvals"
        response = client.post(f"{approvals}/{original['approval_id']}", headers=HEADERS, json={
            "decision": "denied", "correction": CORRECTION, "note": NOTE,
        })
        assert response.status_code == 200, response.text
        pending = _wait_for_run(client, run["id"], HEADERS, terminal={"waiting_for_approval", "completed", "failed"})
        assert pending["status"] == "waiting_for_approval", pending
        source, = [e for e in pending["events"] if e["type"] == "approval.decided"]
        _, revised = [e["payload"] for e in pending["events"] if e["type"] == "approval.required"]
        assert revised["corrected_from_approval_id"] == original["approval_id"]
        assert revised["tool"] == original["tool"]
        response = client.post(f"{approvals}/{revised['approval_id']}", headers=HEADERS, json={
            "decision": decision, "note": "Private revision note",
        })
        assert response.status_code == 200, response.text
        done = _wait_for_run(client, run["id"], HEADERS)
        assert done["status"] == "completed", done
        writes = [args for name, args in executions if name == "ops.update_ticket"]
        assert writes == ([{"ticket_id": "INC-104", "status": "monitoring"}] if decision == "approved" else [])

        prompt = "Summarize the latest reply"
        reply = client.post(f"/v1/threads/{thread['id']}/runs", headers=HEADERS, json={"input": prompt})
        assert reply.status_code == 202, reply.text
        later = _wait_for_run(client, reply.json()["id"], HEADERS)
        assert later["status"] == "completed", later
        assert assembled(later)["payload"]["approval_corrections"] == [{
            "run_id": run["id"], "approval_id": original["approval_id"], "event_id": source["id"],
        }]
        messages = payloads[-1]["messages"]
        previous, current = [m for m in messages if m["role"] == "user"]
        assert current == {"role": "user", "content": prompt}
        assert historical_changes(previous) == [{"change": CORRECTION, "next_proposal": outcome}]
        serialized = json.dumps(messages, ensure_ascii=False)
        assert serialized.count(CORRECTION) == 1
        for private in (NOTE, "Private revision note", "INC-104", "Incident ticket updated", "Update receipt"):
            assert private not in serialized
        assert "monitoring" not in previous["content"]


def test_later_studio_run_uses_historical_correction_once_and_requires_new_approval():
    client, payloads, executions = approval_client(request_followup_write=True)
    with client:
        path, ref = corrected_thread(client)
        before = client.get(path, headers=HEADERS).json()
        assert not before.get("correction_context_events")
        prompt = "Update the ticket now"
        result = client.post(path + "/runs", headers=HEADERS, json={"input": prompt})
        assert result.status_code == 202, result.text
        run_id = result.json()["id"]
        pending = _wait_for_run(client, run_id, HEADERS, terminal={"waiting_for_approval", "failed", "completed"})
        assert pending["status"] == "waiting_for_approval", pending
        required, = [e["payload"] for e in pending["events"] if e["type"] == "approval.required"]
        assert required["approval_id"] != ref["approval_id"]
        assert "corrected_from_approval_id" not in required
        assert executions == [("ops.search_incidents", {"query": "current incident"})]

        messages = payloads[-1]["messages"]
        previous, current = [m for m in messages if m["role"] == "user"]
        assert "Resolve the ticket and summarize the result" in previous["content"]
        assert historical_changes(previous) == [{"change": CORRECTION}]
        assert current == {"role": "user", "content": prompt}
        serialized = json.dumps(messages, ensure_ascii=False)
        assert serialized.count(CORRECTION) == 1
        assert NOTE not in serialized and "INC-104" not in serialized
        assert not any(m["role"] == "tool" or "tool_calls" in m for m in messages)

        run_url = f"/v1/runs/{run_id}"
        denied = client.post(f"{run_url}/approvals/{required['approval_id']}", headers=HEADERS,
                             json={"decision": "denied"})
        assert denied.status_code == 200, denied.text
        done = _wait_for_run(client, run_id, HEADERS)
        assert done["status"] == "completed", done
        event = assembled(done)
        assert event["payload"]["approval_corrections"] == [ref]
        stream = client.get(run_url + "/events", headers=HEADERS)
        frames = [json.loads(line[6:]) for line in stream.text.splitlines() if line.startswith("data: {")]
        assert event in frames
        refreshed = client.get(path, headers=HEADERS).json()
        assert refreshed["correction_context_events"] == [{**event, "payload": {"approval_corrections": [ref]}}]
        assert [m["parts"] for m in refreshed["messages"][:2]] == [m["parts"] for m in before["messages"]]
        assert CORRECTION not in str(refreshed["messages"])
        assert any(e["id"] == ref["event_id"] and e["payload"]["correction"] == CORRECTION
                   for e in refreshed["approval_events"])
        for target in (path, run_url, run_url + "/events"):
            assert client.get(target, headers={"X-Alcuin-Workspace": "ws_other"}).status_code == 404


@pytest.mark.asyncio
async def test_corrections_are_private_to_ordinary_chat_in_the_source_thread():
    client, payloads, _ = approval_client()
    with client:
        path, ref = corrected_thread(client)
        session = client.post("/v1/embed/sessions", headers=HEADERS, json={
            "agent_id": "agt_operations", "origin": "http://localhost:3000",
            "allowed_actions": ["run:read", "run:create"],
        }).json()
        embed = {"Authorization": f"Bearer {session['token']}", "Origin": "http://localhost:3000"}

        def follow_up(base, headers):
            previous = len(payloads)
            reply = client.post(base + "/runs", headers=headers, json={"input": "Summarize the latest reply"})
            assert reply.status_code == 202, reply.text
            run = _wait_for_run(client, reply.json()["id"], HEADERS)
            assert run["status"] == "completed", run
            assert len(payloads) == previous + 1
            return run

        studio = follow_up(path, HEADERS)
        assert assembled(studio)["payload"]["approval_corrections"] == [ref]
        run_url = f"/v1/runs/{studio['id']}"
        for target in (path, run_url, run_url + "/events", run_url + "/context"):
            view = client.get(target, headers=embed)
            assert view.status_code == 200, view.text
            assert CORRECTION not in view.text and "approval_corrections" not in view.text
            if target == path:
                assert not view.json().get("correction_context_events")

        branch = client.post(path + "/branches", headers=HEADERS,
                             json={"run_id": studio["id"], "request_id": "branch-after-correction"})
        assert branch.status_code == 201, branch.text
        other = client.post("/v1/threads", headers=HEADERS, json={"agent_id": "agt_operations"})
        assert other.status_code == 201, other.text
        for base, headers in ((path, embed), (f"/v1/threads/{branch.json()['id']}", HEADERS),
                              (f"/v1/threads/{other.json()['id']}", HEADERS)):
            run = follow_up(base, headers)
            assert "approval_corrections" not in assembled(run)["payload"]
            assert CORRECTION not in str(payloads[-1]["messages"])

        created = client.post(path + "/tasks", headers=HEADERS, json={
            "goal": "Prepare a ticket report", "steps": [{"title": "Collect evidence"}],
        })
        assert created.status_code == 201, created.text
        task = created.json()
        previous = len(payloads)
        response = client.post(f"/v1/tasks/{task['id']}/commands", headers=HEADERS, json={
            "command": "start", "idempotency_key": "approval-history-task", "expected_revision": task["revision"],
        })
        assert response.status_code == 200, response.text
        task = await _wait_for_task(client.app.state.store, task["id"], lambda t: t["status"] in {"failed", "completed"})
        assert task["status"] == "completed", task
        assert len(payloads) == previous + 1
        task_run = task["plan"]["steps"][0]["attempts"][-1]["run_id"]
        assert "approval_corrections" not in assembled(_wait_for_run(client, task_run, HEADERS))["payload"]
        assert CORRECTION not in str(payloads[-1]["messages"])


def test_correction_validation_and_scope_preserve_pending_approval():
    client, payloads, executions = approval_client()
    with client:
        thread, run, approval = start_approval(client)
        store = client.app.state.store
        run_url = f"/v1/runs/{run['id']}"
        url = f"{run_url}/approvals/{approval['approval_id']}"
        before = store.list_events("ws_demo", run["id"])
        for invalid in (
            None, 42, "", " \t\n", "a\x00b", "字" * 501, "sk-" + "a" * 30, "Use test-provider-key",
            '{"api_key":"sample-not-a-key"}', "请使用Bearer abcdefg", "改成这个密码：example",
        ):
            response = client.post(url, headers=HEADERS, json={"decision": "denied", "correction": invalid})
            assert response.status_code == 422
            assert "sk-" not in response.text and "test-provider-key" not in response.text
        body = {"decision": "denied", "correction": "  " + "观望" * 250 + "\n"}
        assert client.post(url, headers=HEADERS, json={**body, "decision": "approved"}).status_code == 422
        assert client.post(url, headers={"X-Alcuin-Workspace": "ws_other"}, json=body).status_code == 404
        other = store.create_thread("ws_demo", "agt_operations", "Other", {})
        other_run = store.create_run("ws_demo", other["id"], other["agent_version_id"], "Other")
        wrong = f"/v1/runs/{other_run['id']}/approvals/{approval['approval_id']}"
        assert client.post(wrong, headers=HEADERS, json=body).status_code == 404
        session = client.post("/v1/embed/sessions", headers=HEADERS, json={
            "agent_id": "agt_operations", "origin": "http://localhost:3000",
            "allowed_actions": ["run:read", "approval:decide"],
        }).json()
        embed = {"Authorization": f"Bearer {session['token']}", "Origin": "http://localhost:3000"}
        assert client.post(url, headers=embed, json=body).status_code == 403
        assert store.get_approval("ws_demo", approval["approval_id"])["status"] == "pending"
        assert store.list_events("ws_demo", run["id"]) == before
        assert len(payloads) == 2
        assert client.post(url, headers=HEADERS, json=body).status_code == 200
        assert _wait_for_run(client, run["id"], HEADERS)["status"] == "completed"
        assert payloads[-1]["messages"][-1] == {"role": "user", "content": body["correction"].strip()}
        assert executions == [("ops.search_incidents", {"query": "current incident"})]
        for path in (run_url, f"/v1/threads/{thread['id']}", f"{run_url}/events?protocol=chat"):
            view = client.get(path, headers=embed)
            assert view.status_code == 200
            assert "can_correct" not in view.text and '"correction"' not in view.text
            assert "观望" not in view.text


@pytest.mark.parametrize("damage", ["consumed", "incomplete", "changed_budget", "legacy"])
def test_correction_requires_a_live_checkpoint_even_when_originally_offered(damage):
    client, payloads, executions = approval_client()
    with client:
        _, run, approval = start_approval(client)
        assert approval["can_correct"] is True
        store = client.app.state.store
        row = store._one("SELECT checkpoint_json FROM approval_continuations WHERE approval_id = ?",
                         (approval["approval_id"],))
        checkpoint = json.loads(row["checkpoint_json"])
        if damage == "changed_budget":
            checkpoint["next_step"] = 0
        elif damage == "legacy":
            checkpoint.pop("_correction_binding")
        elif damage == "incomplete":
            checkpoint = {}
        store.connection.execute("UPDATE approval_continuations SET checkpoint_json = ? WHERE approval_id = ?",
                                 (None if damage == "consumed" else json.dumps(checkpoint), approval["approval_id"]))
        url = f"/v1/runs/{run['id']}/approvals/{approval['approval_id']}"
        response = client.post(url, headers=HEADERS, json={"decision": "denied", "correction": "Revise"})
        assert response.status_code == 409, response.text
        assert store.get_approval("ws_demo", approval["approval_id"])["status"] == "pending"
        assert store.get_run("ws_demo", run["id"])["status"] == "waiting_for_approval"
        assert len(payloads) == 2 and len(executions) == 1
        if damage == "legacy":
            # An old, still usable checkpoint must retain the ordinary denial flow.
            assert client.post(url, headers=HEADERS, json={"decision": "denied"}).status_code == 200
            assert _wait_for_run(client, run["id"], HEADERS)["status"] == "completed"
            assert payloads[-1]["messages"][-1]["role"] == "tool"


def test_correction_cannot_decide_a_task_form_or_legacy_approval():
    client, payloads, executions = approval_client()
    with client:
        store = client.app.state.store
        task = _waiting_approval_fixture(store)
        thread = store.create_thread("ws_demo", "agt_operations", "Legacy", {})
        legacy = store.create_run("ws_demo", thread["id"], thread["agent_version_id"], "Legacy request")
        request = {"tool": "ops.update_ticket", "call_id": "old", "arguments": {}}
        old = store.create_approval("ws_demo", legacy["id"], request)
        store.append_event("ws_demo", legacy["id"], "approval.required", {**request, "approval_id": old["id"]})
        store.set_run_status("ws_demo", legacy["id"], "waiting_for_approval")
        thread = client.post("/v1/threads", headers=HEADERS, json={"agent_id": "agt_operations"}).json()
        form = client.post(f"/v1/threads/{thread['id']}/runs", headers=HEADERS, json={
            "input": "Update from form",
            "requested_tool": {
                "name": "ops.update_ticket", "arguments": {"ticket_id": "INC-104", "status": "resolved"},
                "extension_manifest_id": "ops-toolkit", "ui_block_id": "update-incident",
            },
        }).json()
        for run in (task["run"], legacy, form):
            snapshot = _wait_for_run(client, run["id"], HEADERS, terminal={"waiting_for_approval", "failed"})
            required, = [e["payload"] for e in snapshot["events"] if e["type"] == "approval.required"]
            assert not required.get("can_correct")
            url = f"/v1/runs/{run['id']}/approvals/{required['approval_id']}"
            response = client.post(url, headers=HEADERS, json={"decision": "denied", "correction": "Revise"})
            assert response.status_code == 409, response.text
            assert store.get_approval("ws_demo", required["approval_id"])["status"] == "pending"
            assert store.get_run("ws_demo", run["id"])["status"] == "waiting_for_approval"
        assert store.get_task("ws_demo", task["task"]["id"]) == task["task"]
        assert not payloads and not executions


def test_attachment_selection_preserves_source_id_after_tool_approval():
    client, payloads, _ = approval_client()
    with client:
        thread = client.post("/v1/threads", headers=HEADERS, json={"agent_id": "agt_operations"}).json()
        base = f"/v1/threads/{thread['id']}"
        source = upload(client, upload_id="approval-evidence", name="incident.txt",
                        content=b"Ticket A is resolved.", media_type="text/plain")
        assert source.status_code == 201, source.text
        attachment_id = source.json()["id"]
        bound = client.post(base + "/runs", headers=HEADERS, json={
            "input": "Bind the report for later review", "attachment_ids": [attachment_id],
        }).json()
        assert _wait_for_run(client, bound["id"], HEADERS)["status"] == "completed"
        run = client.post(base + "/runs", headers=HEADERS, json={
            "input": "Resolve the ticket with this evidence",
            "passage_reference": {"attachment_id": attachment_id, "start": 0, "end": 8},
        }).json()
        pending = _wait_for_run(client, run["id"], HEADERS, terminal={"waiting_for_approval", "failed"})
        assert pending["status"] == "waiting_for_approval", pending
        original = next(event for event in pending["events"] if event["type"] == "citation.created"
                        and event["payload"].get("metadata", {}).get("kind") == "attachment")
        assert original["payload"]["citation_id"] == "s1"
        approval = next(e["payload"]["approval_id"] for e in pending["events"] if e["type"] == "approval.required")
        decision = client.post(f"/v1/runs/{run['id']}/approvals/{approval}", headers=HEADERS,
                               json={"decision": "approved"})
        assert decision.status_code == 200, decision.text
        done = _wait_for_run(client, run["id"], HEADERS)
        assert done["status"] == "completed", done
        sources = [e for e in done["events"] if e["type"] == "citation.created"]
        assert [e["id"] for e in sources if e["payload"]["citation_id"] == "s1"] == [original["id"]]
        receipt = next(e for e in sources if e["payload"].get("call_id") == "mutation")
        assert receipt["payload"]["citation_id"] != "s1"
        assert len({e["payload"]["citation_id"] for e in sources}) == len(sources)
        messages = payloads[-1]["messages"]
        assert any('"citation_id":"s1"' in str(m["content"]) and "incident.txt" in str(m["content"])
                   for m in messages if m["role"] == "user")
        assert any(json.loads(m["content"])["evidence"][0]["citation_id"] == receipt["payload"]["citation_id"]
                   for m in messages if m.get("tool_call_id") == "mutation")
        passage = client.post(base + "/citation-passage", headers=HEADERS,
                              json={"run_id": run["id"], "event_id": original["id"]})
        assert passage.json()["excerpt"] == "Ticket A"


def test_near_limit_checkpoint_preserves_an_ordinary_decision_without_offering_edits():
    store = create_test_store()
    try:
        agent = store.list_agents("ws_demo")[0]
        thread = store.create_thread("ws_demo", agent["id"], "Large checkpoint", {})
        run = store.create_run("ws_demo", thread["id"], agent["current_version_id"], "Update")
        store.set_run_status("ws_demo", run["id"], "running")
        checkpoint = {"adapter": "openai-chat-v1", "messages": [{"role": "user", "content": ""}]}
        checkpoint["messages"][0]["content"] = "a" * (2_000_000 - len(store._json(checkpoint).encode()))
        event = store.suspend_run_for_approval(
            "ws_demo", run["id"], {"tool": "ops.update_ticket", "call_id": "mutation"}, checkpoint,
            can_correct=True,
        )
        assert "can_correct" not in event["payload"]
        approval_id = event["payload"]["approval_id"]
        with pytest.raises(RepositoryConflict):
            store.decide_approval("ws_demo", approval_id, "denied", None, correction="Use a different record")
        assert store.decide_approval("ws_demo", approval_id, "denied", None)["status"] == "denied"
        assert store.take_approval_continuation("ws_demo", run["id"], approval_id) == checkpoint
    finally:
        store.close()


def test_approval_suspend_is_atomic_and_checkpoint_claim_is_scoped_one_shot(monkeypatch):
    store = create_test_store()
    try:
        agent = store.list_agents("ws_demo")[0]
        thread = store.create_thread("ws_demo", agent["id"], "Approval storage", {})
        run = store.create_run("ws_demo", thread["id"], agent["current_version_id"], "Update")
        store.set_run_status("ws_demo", run["id"], "running")
        request = {"tool": "ops.update_ticket", "call_id": "mutation", "arguments": {"ticket_id": "INC-104", "status": "resolved"}}
        checkpoint = {"adapter": "openai-chat-v1", "messages": [], "next_step": 2, "tool_call_counts": {"ops.update_ticket": 1}}
        original = store._append_event_locked

        def fail_after_append(*args, **kwargs):
            original(*args, **kwargs)
            raise RuntimeError("injected suspension rollback")

        with monkeypatch.context() as patch:
            patch.setattr(store, "_append_event_locked", fail_after_append)
            with pytest.raises(RuntimeError, match="injected suspension"):
                store.suspend_run_for_approval("ws_demo", run["id"], request, checkpoint)
        assert store.get_run("ws_demo", run["id"])["status"] == "running"
        assert store._one("SELECT id FROM approvals WHERE run_id = ?", (run["id"],)) is None
        assert store._one("SELECT approval_id FROM approval_continuations WHERE run_id = ?", (run["id"],)) is None
        assert not any(e["type"] == "approval.required" for e in store.list_events("ws_demo", run["id"]))
        event = store.suspend_run_for_approval("ws_demo", run["id"], request, checkpoint)
        approval_id = event["payload"]["approval_id"]
        with pytest.raises(RepositoryConflict):
            store.take_approval_continuation("ws_demo", run["id"], approval_id)
        store.decide_approval("ws_demo", approval_id, "approved", "Reviewed")
        for workspace_id, run_id in [("ws_other", run["id"]), ("ws_demo", "other-run")]:
            with pytest.raises(RepositoryConflict):
                store.take_approval_continuation(workspace_id, run_id, approval_id)
        assert store.take_approval_continuation("ws_demo", run["id"], approval_id) == checkpoint
        with pytest.raises(RepositoryConflict):
            store.take_approval_continuation("ws_demo", run["id"], approval_id)
        # An interrupted decision must not leave a replayable private transcript.
        other_thread = store.create_thread("ws_demo", agent["id"], "Interrupted approval", {})
        interrupted = store.create_run("ws_demo", other_thread["id"], agent["current_version_id"], "Update")
        store.set_run_status("ws_demo", interrupted["id"], "running")
        pending = store.suspend_run_for_approval("ws_demo", interrupted["id"], request, checkpoint)
        pending_id = pending["payload"]["approval_id"]
        store.decide_approval("ws_demo", pending_id, "approved", "Reviewed")
        store.recover_interrupted_runs()
        assert store.get_run("ws_demo", interrupted["id"])["status"] == "failed"
        assert store._one("SELECT checkpoint_json FROM approval_continuations WHERE approval_id = ?", (pending_id,))["checkpoint_json"] is None
        with pytest.raises(RepositoryConflict):
            store.take_approval_continuation("ws_demo", interrupted["id"], pending_id)
    finally:
        store.close()


@pytest.mark.parametrize("budget", ["steps", "tool_calls", "last_step"])
async def test_approval_continuation_preserves_runtime_budgets(budget):
    from alcuin_api.runtime import OpenAICompatibleRuntime, RuntimeRequest
    from alcuin_api.tools import ToolDefinition, ToolExecutor, ToolRegistry
    from alcuin_core.contracts import AgentDefinition

    payloads = []

    async def handler(request):
        payloads.append(json.loads(request.content))
        return stream_response([("mutation", "ops_update_ticket", {"ticket_id": "INC-104", "status": "resolved"})])

    async def mutation(context, arguments):
        pytest.fail("A pending or exhausted mutation must not execute")

    registry = ToolRegistry([ToolDefinition("ops.update_ticket", "Update ticket", {"type": "object"}, mutation,
                                            mutating=True, max_calls_per_run=2 if budget == "last_step" else 1)])
    runtime = OpenAICompatibleRuntime(Settings(deepseek_api_key="test", deepseek_protocol="chat_completions"),
                                     httpx.MockTransport(handler), tool_executor=ToolExecutor(registry))
    request = RuntimeRequest(workspace_id="ws_demo", run_id="run_budget", prompt="Update", thread_context={}, interactive=True,
                             definition=AgentDefinition(identity={"name": "Budget"}, instructions="Update when approved",
                                 tools=["ops.update_ticket"], policies={"mutating_tools": "ask"},
                                 model={"provider": "deepseek", "model": "test"}, runtime={"max_steps": 2}))
    first = [event async for event in runtime.stream(request)]
    checkpoint = first[-1].continuation
    assert checkpoint["next_step"] == 1
    assert checkpoint["tool_call_counts"] == {"ops.update_ticket": 1}
    checkpoint["messages"].append({"role": "tool", "tool_call_id": "mutation", "content": '{"updated":true}'})
    if budget == "steps":
        checkpoint["next_step"] = 2
    resumed = []
    with pytest.raises(RuntimeError, match="max_steps=2"):
        async for event in runtime.stream(replace(request, continuation=checkpoint)):
            resumed.append(event)
    assert len(payloads) == (1 if budget == "steps" else 2)
    assert not any(event.type == "approval.required" for event in resumed)
    if budget == "tool_calls":
        assert "tools" not in payloads[-1]
        assert any(event.type == "tool.completed" and event.payload.get("error", {}).get("code") == "tool_budget_exceeded" for event in resumed)
    if budget == "last_step":
        assert any(event.type == "tool.completed" and event.payload.get("error", {}).get("code") == "approval_step_budget_exceeded" for event in resumed)
