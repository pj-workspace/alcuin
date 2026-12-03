import pytest
from alcuin_api.config import Settings
from alcuin_api.main import create_app
from fastapi.testclient import TestClient
from support import create_test_store


def test_history_failure_receipts_are_bounded_scoped_and_safe():
    store = create_test_store()
    workspace = "ws_demo"
    agent = store.list_agents(workspace)[0]
    thread = store.create_thread(workspace, agent["id"], "Failure history", {})
    other = store.create_thread(workspace, agent["id"], "Another thread", {})

    def create_run(owner, status="failed"):
        run = store.create_run(workspace, owner["id"], agent["current_version_id"], "Test")
        store.append_event(workspace, run["id"], "run.failed", {
            "code": "provider_empty_output", "message": "private runtime details",
        })
        store.set_run_status(workspace, run["id"], status)
        return run["id"]

    failures = [create_run(thread) for _ in range(51)]
    completed = create_run(thread, "completed")
    foreign = create_run(other)
    latest = store.append_event(workspace, failures[-1], "run.failed", {
        "code": "provider_output_limit", "external_tool_results": "verification_required",
        "message": "private runtime details", "debug": {"private": True},
    })
    store.append_event(workspace, failures[-2], "run.failed", {
        "code": "private error code", "external_tool_results": "private details",
    })
    with TestClient(create_app(Settings(), store=store)) as client:
        response = client.get(f"/v1/threads/{thread['id']}", headers={"X-Alcuin-Workspace": workspace})
        assert response.status_code == 200
        receipts = response.json()["failure_events"]
        assert len(receipts) == 50
        assert {event["run_id"] for event in receipts} == set(failures[-50:])
        by_run = {event["run_id"]: event for event in receipts}
        safe = {**latest, "payload": {"code": "provider_output_limit", "external_tool_results": "verification_required"}}
        assert by_run[failures[-1]] == safe
        assert by_run[failures[-2]]["payload"] == {}
        assert "private" not in str(receipts)
        selected = [foreign, completed, failures[-1]]
        assert store.list_thread_failure_events(workspace, thread["id"], selected) == [safe]
        assert store.list_thread_failure_events("ws_other", thread["id"], selected) == []
        assert store.list_thread_failure_events(workspace, thread["id"], []) == []
        with pytest.raises(ValueError, match="50"):
            store.list_thread_failure_events(workspace, thread["id"], failures)
