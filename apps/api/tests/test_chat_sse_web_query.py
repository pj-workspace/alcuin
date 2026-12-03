import pytest

from alcuin_api.chat_sse import project_execution_event


@pytest.mark.parametrize(("outcome", "count", "status"), [
    ("results", 3, "success"), ("empty", 0, "success"),
    ("unavailable", 0, "failed"), ("cancelled", 0, "cancelled"),
])
def test_public_query_chat_receipt_projects_only_public_fields(outcome, count, status):
    event = {"id": "ev", "run_id": "run", "sequence": 4, "timestamp": "now", "type": "tool.completed",
             "payload": {"tool": "web.search", "source": "user_web_query", "call_id": "call",
                         "outcome": outcome, "degraded": False, "result_count": count,
                         "result_summary": "private summary", "arguments": {"query": "private detail"}}}
    assert project_execution_event(event) == [{
        "eventId": "ev", "runId": "run", "sequence": 4, "timestamp": "now",
        "type": "tool-result", "source": "user_web_query", "name": "web.search", "call_id": "call",
        "outcome": outcome, "status": status, "degraded": False, "result_count": count,
    }]
    event["payload"]["result_count"] = "private detail"
    assert project_execution_event(event) == []
    del event["payload"]["source"]
    ordinary, = project_execution_event(event)
    assert ordinary["outputPreview"] == "private summary"
    assert "outcome" not in ordinary and "source" not in ordinary


@pytest.mark.parametrize("mode", ["provider", "local_preview", "tool_receipt", None, "unrecognized"])
def test_compact_completion_keeps_only_explicit_public_reply_provenance(mode):
    event = {"id": "ev", "run_id": "run", "sequence": 4, "timestamp": "now", "type": "run.completed",
             "payload": {"mode": mode, "internal": "private detail"}}
    frame, = project_execution_event(event)
    assert frame == {
        "eventId": "ev", "runId": "run", "sequence": 4, "timestamp": "now", "type": "done",
        **({"mode": mode} if mode in ("provider", "local_preview", "tool_receipt") else {}),
    }
