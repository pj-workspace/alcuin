from alcuin_core.contracts import AgentCreate
from test_api import make_client


def test_attention_pages_filter_before_limit_and_keep_cursors_workspace_scoped():
    with make_client() as client:
        store = client.app.state.store

        def add_run(workspace_id, agent_id, status):
            thread = store.create_thread(workspace_id, agent_id, "Request", {})
            run = store.create_run(workspace_id, thread["id"], thread["agent_version_id"], "Review")
            store.set_run_status(workspace_id, run["id"], status)
            return run["id"]

        def list_ids(workspace_id="ws_demo", **params):
            response = client.get("/v1/runs", headers={"X-Alcuin-Workspace": workspace_id}, params=params)
            assert response.status_code == 200
            return [run["id"] for run in response.json()]

        pending = [
            add_run("ws_demo", "agt_starter", "waiting_for_approval" if i % 2 else "waiting_for_input")
            for i in range(33)
        ]
        # Tie the entire pending set to exercise the ID tiebreaker across the page boundary.
        with store.connection:
            store.connection.execute(
                "UPDATE runs SET created_at = ? WHERE workspace_id = ?",
                ("2025-01-01T00:00:00+00:00", "ws_demo"),
            )
            store.connection.execute(
                "INSERT INTO workspaces(id, name, created_at) VALUES (?, ?, ?)",
                ("ws_other", "Other", "2025-01-01T00:00:00+00:00"),
            )
        other_agent = store.create_agent("ws_other", AgentCreate(
            slug="other-agent", definition=store.get_agent("ws_demo", "agt_starter")["definition"],
        ))
        other = add_run("ws_other", other_agent["id"], "waiting_for_input")
        completed = [add_run("ws_demo", "agt_starter", "completed") for _ in range(31)]
        assert list_ids() == list(reversed(completed[-30:]))

        pending.sort(reverse=True)
        first = list_ids(needs_attention=True)
        assert first == pending[:30]
        store.set_run_status("ws_demo", first[-1], "completed")
        second = list_ids(needs_attention=True, before=first[-1])
        assert second == pending[30:]
        assert list_ids(needs_attention=True, before=second[-1]) == []
        assert list_ids(needs_attention=True, before=other) == []
        assert list_ids(needs_attention=True, before="missing") == []
        assert list_ids("ws_other", needs_attention=True) == [other]


def test_snapshot_after_returns_current_status_and_only_subsequent_events():
    with make_client() as client:
        store = client.app.state.store
        thread = store.create_thread("ws_demo", "agt_starter", "Incremental snapshot", {})
        run = store.create_run("ws_demo", thread["id"], thread["agent_version_id"], "Read events")
        path = f"/v1/runs/{run['id']}"
        headers = {"X-Alcuin-Workspace": "ws_demo"}
        first = store.append_event("ws_demo", run["id"], "run.started", {})
        cursor = {"after": first["sequence"]}
        assert client.get(path, params=cursor, headers=headers).json()["events"] == []
        second = store.append_event("ws_demo", run["id"], "text.delta", {"delta": "ok"})
        store.set_run_status("ws_demo", run["id"], "completed")
        response = client.get(path, params=cursor, headers=headers)
        assert response.status_code == 200
        snapshot = response.json()
        assert snapshot["status"] == "completed"
        assert [event["id"] for event in snapshot["events"]] == [second["id"]]
        full = client.get(path, headers=headers).json()
        assert full == client.get(path, params={"after": 0}, headers=headers).json()
        assert first["id"] in [event["id"] for event in full["events"]]
        assert client.get(path, params={"after": -1}, headers=headers).status_code == 422
        assert client.get(path, params=cursor, headers={"X-Alcuin-Workspace": "ws_other"}).status_code == 404
