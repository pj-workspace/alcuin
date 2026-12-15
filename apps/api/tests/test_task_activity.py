import base64
import time

import pytest
from alcuin_api.security import RequestScope, issue_embed_token, resolve_scope
from alcuin_core.contracts import EmbedClaims
from test_api import make_client
from test_tasks import HEADERS, OTHER_HEADERS

PATH = "/v1/task-activity"
WS = "ws_demo"


def test_current_lookup_prioritizes_open_then_newest_created_before_hydration(monkeypatch):
    with make_client() as client:
        store = client.app.state.store
        thread = store.create_thread(WS, "agt_starter", "History", {})
        older = store.create_task(WS, thread["id"], "Older")
        store.connection.execute(
            "UPDATE tasks SET status = 'cancelled', completed_at = updated_at WHERE id = ?",
            (older["id"],),
        )
        newer = store.create_task(WS, thread["id"], "Newer")
        store.connection.execute(
            "UPDATE tasks SET updated_at = ? WHERE id = ?",
            ("2099-01-01T00:00:00+00:00", older["id"]),
        )
        hydrated = []
        hydrate = store._hydrate_task_locked

        def track(workspace_id, task_id):
            hydrated.append(task_id)
            return hydrate(workspace_id, task_id)

        monkeypatch.setattr(store, "_hydrate_task_locked", track)
        params = {"thread_id": thread["id"], "limit": 1}
        current = {**params, "current_first": True}
        assert client.get("/v1/tasks", headers=OTHER_HEADERS, params=current).json() == []
        assert client.get("/v1/tasks", headers=HEADERS, params=current).json()[0]["id"] == newer["id"]
        assert hydrated == [newer["id"]]
        assert client.get("/v1/tasks", headers=HEADERS, params=params).json()[0]["id"] == older["id"]
        store.connection.execute(
            "UPDATE tasks SET status = 'cancelled', completed_at = updated_at WHERE id = ?",
            (newer["id"],),
        )
        assert client.get("/v1/tasks", headers=HEADERS, params=current).json()[0]["id"] == newer["id"]
        store.connection.execute(
            "UPDATE tasks SET status = 'draft', completed_at = NULL WHERE id = ?", (older["id"],),
        )
        assert client.get("/v1/tasks", headers=HEADERS, params=current).json()[0]["id"] == older["id"]


def test_activity_uses_only_current_plan_and_public_labels(monkeypatch):
    with make_client() as client:
        store = client.app.state.store
        thread = store.create_thread(WS, "agt_starter", "Source", {})
        task = store.create_task(WS, thread["id"], "Old goal")
        for goal, titles in [
            ("Old goal", ["Old step"]),
            ("Current goal", ["Done", "Skipped", "Next"]),
        ]:
            task = store.replace_task_plan(
                WS, task["id"], expected_revision=task["revision"],
                steps=[{"title": title} for title in titles], goal=goal,
            )
        steps = task["plan"]["steps"]
        for step, status in zip(steps, ["completed", "skipped"]):
            store.connection.execute(
                "UPDATE task_steps SET status = ?, completed_at = created_at WHERE id = ?",
                (status, step["id"]),
            )
        store.connection.execute(
            "UPDATE tasks SET status = 'paused', current_step_id = ? WHERE id = ?",
            (steps[2]["id"], task["id"]),
        )
        monkeypatch.setattr(store, "_hydrate_task_locked", lambda *_: pytest.fail("hydration"))
        response = client.get(PATH, headers=HEADERS)
        assert response.headers["cache-control"] == "no-store"
        assert response.json() == {
            "open_count": 1, "next_cursor": None,
            "items": [{
                "task_id": task["id"], "thread_id": thread["id"], "title": "Current goal",
                "status": "paused", "total_steps": 3, "completed_steps": 2,
                "current_step_title": "Next", "updated_at": task["updated_at"],
            }],
        }
        assert client.get(PATH, headers=OTHER_HEADERS).json() == {
            "open_count": 0, "items": [], "next_cursor": None,
        }
        assert client.get(PATH, params={"scope": "finished"}, headers=HEADERS).json() == {
            "open_count": 1, "items": [], "next_cursor": None,
        }
        store.connection.execute(
            "UPDATE tasks SET goal = ? WHERE id = ?", ("a" * 115 + "test-provider-key", task["id"]),
        )
        store.connection.execute(
            "UPDATE task_steps SET title = ? WHERE id = ?", ("token: example", steps[2]["id"]),
        )
        item = client.get(PATH, headers=HEADERS).json()["items"][0]
        assert item["title"] == item["current_step_title"] == "[REDACTED]"


def test_activity_pages_across_threads_with_ties_and_global_open_count():
    with make_client() as client:
        store = client.app.state.store
        statuses = ["draft", "ready", "waiting_for_user", "completed", "cancelled", "failed"]
        expected = []
        for index, status in enumerate(statuses):
            thread = store.create_thread(WS, "agt_starter", "Thread", {})
            task = store.create_task(WS, thread["id"], "Goal")
            timestamp = f"2026-01-0{1 + index % 2}T00:00:00+00:00"
            store.connection.execute(
                "UPDATE tasks SET status = ?, updated_at = ?, completed_at = ? WHERE id = ?",
                (status, timestamp, timestamp if index >= 3 else None, task["id"]),
            )
            expected.append((timestamp, task["id"], status))

        for scope, allowed in [("all", statuses), ("open", statuses[:3]), ("finished", statuses[3:])]:
            params = {"scope": scope, "limit": 2}
            seen = []
            for _ in range(3):
                page = client.get(PATH, params=params, headers=HEADERS).json()
                assert page["open_count"] == 3
                assert 1 <= len(page["items"]) <= 2
                for item in page["items"]:
                    assert item["current_step_title"] is None
                    assert item["completed_steps"] == item["total_steps"] == 0
                    seen.append(item["task_id"])
                if page["next_cursor"] is None:
                    break
                params["cursor"] = page["next_cursor"]
            assert page["next_cursor"] is None
            assert seen == [tid for _, tid, state in sorted(expected, reverse=True) if state in allowed]


def test_activity_requires_operator_read_access_and_valid_query():
    with make_client() as client:
        bad_date = base64.urlsafe_b64encode(b"2026-13-99T00:00:00+00:00|task_" + b"a" * 20).decode()
        for params in [
            {"limit": 0}, {"limit": 51}, {"scope": "paused"},
            {"cursor": ""}, {"cursor": "$$$"}, {"cursor": bad_date},
        ]:
            assert client.get(PATH, params=params, headers=HEADERS).status_code == 422

        thread = client.app.state.store.create_thread(WS, "agt_starter", "Thread", {})
        now = int(time.time())
        token = issue_embed_token(EmbedClaims(
            workspace_id=WS, agent_id=thread["agent_id"], agent_version_id=thread["agent_version_id"],
            origin="http://localhost:3000", allowed_actions=["run:read"], issued_at=now, expires_at=now + 60,
        ))
        embed = {"Authorization": f"Bearer {token}", "Origin": "http://localhost:3000"}
        assert client.get(PATH, headers=embed).status_code == 403
        client.app.dependency_overrides[resolve_scope] = lambda: RequestScope(
            workspace_id=WS, allowed_actions=frozenset(),
        )
        assert client.get(PATH, headers=HEADERS).status_code == 403
