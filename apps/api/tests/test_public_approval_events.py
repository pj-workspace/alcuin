"""Exercise public approval projections separately from private tool execution."""
from __future__ import annotations

import json
from unittest.mock import Mock

import pytest

from alcuin_api.public_events import public_approval_request, public_execution_event
from alcuin_api.runtime import RuntimeOrchestrator, RuntimeRequest
from alcuin_api.tools import ToolDefinition, ToolExecutor, ToolRegistry, ToolResult
from alcuin_core.contracts import AgentDefinition


@pytest.mark.parametrize("kind,metadata", [
    ("approval.required", {}),
    ("tool.requested", {"mutating": True}),
    ("tool.requested", {}),
    ("tool.requested", {"mutating": False, "approval_id": "apr"}),
])
def test_legacy_events_never_infer_a_preview_from_execution_input(kind, metadata):
    raw = {"type": kind, "payload": {**metadata, "arguments": {"id": "private"}}}
    public = public_execution_event(raw, ())["payload"]
    assert public["arguments"] == public["display_arguments"] == {}
    assert public["arguments_partial"] is True
    assert raw["payload"]["arguments"] == {"id": "private"}


def test_labels_only_describe_visible_fields_and_do_not_reveal_configured_values():
    request = {
        "arguments": {"id": "A"}, "display_arguments": {"id": "A"}, "arguments_partial": False,
        "approval_labels": {
            "zh": {"title": "更新记录", "fields": {"id": "编号", "body": "正文"}},
            "en": {"title": "Update record", "fields": {"id": "Record ID", "other": "Hidden"}},
        },
    }
    public = public_approval_request(request, ())
    assert public["approval_labels"] == {
        "zh": {"title": "更新记录", "fields": {"id": "编号"}},
        "en": {"title": "Update record", "fields": {"id": "Record ID"}},
    }
    assert public["arguments_partial"] is False
    assert "approval_labels" not in public_approval_request(request, ("Update record",))


def test_revalidate_display_and_preserve_read_only_queries_and_results():
    request = {
        "display_arguments": {"id": "A", "body": "hidden", "value": "configured", "deep": {"id": 1}},
        "arguments_partial": False,
    }
    public = public_approval_request(request, ("configured",))
    assert public["arguments"] == public["display_arguments"] == {"id": "A"}
    assert public["arguments_partial"] is True
    read = {"type": "tool.requested", "payload": {
        "tool": "web.search", "mutating": False, "arguments": {"query": "How?"},
    }}
    assert public_execution_event(read, ()) == read
    failed = {"type": "tool.completed", "payload": {"status": "failed", "arguments": {"body": "hidden"}}}
    assert public_execution_event(failed, ())["payload"] == {"status": "failed"}
    receipt = {"type": "tool.completed", "payload": {"result": {"body": "published result"}}}
    assert public_execution_event(receipt, ()) == receipt


def test_schema_validation_errors_never_quote_private_arguments():
    error = {"code": "invalid_arguments", "message": "body: 'private' is not an object"}
    for event in (
        {"type": "tool.completed", "payload": {"status": "failed", "error": error, "arguments": {"body": "private"}}},
        {"type": "run.failed", "payload": error},
    ):
        public = json.dumps(public_execution_event(event, ()))
        assert "private" not in public and "invalid_arguments" in public


async def test_private_form_arguments_reach_authorized_tool_handler(monkeypatch):
    monkeypatch.setattr("alcuin_api.runtime.configured_secrets", lambda settings: ())
    calls = []

    async def write(context, arguments):
        calls.append((context.mutation_authorized, arguments))
        return ToolResult(data={"ok": True}, summary="Done")

    tool = ToolDefinition("record.write", "Write", {"type": "object"}, write, mutating=True)
    definition = AgentDefinition.model_validate({
        "identity": {"name": "Test"}, "instructions": "Write records.", "tools": [tool.name],
    })
    store = Mock()
    store.get_run.return_value = {"status": "running", "agent_version_id": "v", "thread_id": "t"}
    store.get_agent_version.return_value = {"definition": definition.model_dump()}
    store.get_thread.return_value = {"context": {}}
    store.list_events.return_value = []
    store.create_approval.return_value = {"id": "apr"}
    runtime = RuntimeOrchestrator(store, Mock(), ToolExecutor(ToolRegistry([tool])))
    arguments = {"id": "A", "body": {"content": "private text"}}
    await runtime.execute_requested_tool(RuntimeRequest(
        "ws", "run", "Write", {}, definition, requested_tool={"name": tool.name, "arguments": arguments},
    ))
    assert not calls
    request = store.create_approval.call_args.args[2]
    assert public_approval_request(request, ())["arguments"] == {"id": "A"}
    for call in store.append_event.call_args_list:
        kind, payload = call.args[2:]
        public = public_execution_event({"type": kind, "payload": payload}, ())["payload"]
        assert public["arguments"] == public["display_arguments"] == {"id": "A"}
        assert public["arguments_partial"] is True
    await runtime.resume_after_approval("ws", "run", True, request)
    assert calls == [(True, {"id": "A", "body": {"content": "private text"}})]


@pytest.mark.parametrize("action", ["cancel", "approved"])
def test_http_approval_projections_across_history_streams_and_decision(action):
    from test_api import make_client

    headers = {"X-Alcuin-Workspace": "ws_demo"}
    private_id = "private/form/input"
    with make_client() as client:
        thread = client.post("/v1/threads", headers=headers, json={"agent_id": "agt_operations"}).json()
        thread_url = f"/v1/threads/{thread['id']}"
        run = client.post(f"{thread_url}/runs", headers=headers, json={
            "input": "Update the record",
            "requested_tool": {
                "name": "ops.update_ticket",
                "arguments": {"ticket_id": private_id, "status": "resolved"},
                "extension_manifest_id": "ops-toolkit",
                "ui_block_id": "update-incident",
            },
        }).json()
        url = f"/v1/runs/{run['id']}"
        for protocol in ("execution", "chat"):
            stream = client.get(f"{url}/events?protocol={protocol}", headers=headers)
            assert stream.status_code == 200 and private_id not in stream.text
            rows = [json.loads(line[6:]) for line in stream.text.splitlines()
                    if line.startswith("data: {")]
            if protocol == "chat":
                assert next(r for r in rows if r["type"] == "tool-call")["input"] == {"status": "resolved"}
                assert next(r for r in rows if r["type"] == "approval-required")["arguments_partial"]
            else:
                assert next(r for r in rows if r["type"] == "tool.requested")["payload"]["arguments"] == {"status": "resolved"}
        for path, key in ((url, "events"), (thread_url, "approval_events")):
            response = client.get(path, headers=headers)
            assert private_id not in response.text
            approval = next(e["payload"] for e in response.json()[key] if e["type"] == "approval.required")
            assert approval["arguments"] == approval["display_arguments"] == {"status": "resolved"}
            assert approval["arguments_partial"] is True
        if action == "cancel":
            cancelled = client.post(f"{url}/cancel", headers=headers)
            assert cancelled.status_code == 200 and private_id not in cancelled.text
            assert any(e["type"] == "approval.required" for e in cancelled.json()["events"])
        else:
            decision = client.post(f"{url}/approvals/{approval['approval_id']}", headers=headers,
                                   json={"decision": action})
            assert decision.status_code == 200 and private_id not in decision.text
            assert decision.json()["request"]["arguments"] == {"status": "resolved"}
            events = client.get(url, headers=headers).json()["events"]
            receipt = next(e["payload"] for e in events if e["type"] == "tool.completed")
            assert receipt["result"]["ticket_id"] == private_id
