from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from time import time

import pytest
from alcuin_api.security import issue_embed_token
from alcuin_core.contracts import EmbedClaims
from alcuin_storage import PostgresStore

from support import test_database_url as database_url
from test_api import make_client


WORKSPACE = "ws_demo"
HEADERS = {"X-Alcuin-Workspace": WORKSPACE}


def turn(store, thread, prompt, reply, status="completed"):
    run = store.create_run(WORKSPACE, thread["id"], thread["agent_version_id"], prompt)
    store.finalize_run_with_assistant_message(
        WORKSPACE, run["id"], status,
        [{"type": "text", "text": reply}, {"type": "attachment", "name": "not copied"}],
        estimated_tokens=12,
    )
    return run["id"]


def test_branch_history_is_a_read_only_prefix_with_original_sources():
    with make_client() as client:
        store = client.app.state.store
        source = store.create_thread(WORKSPACE, "agt_starter", "Source", {"private": "local only"})
        turn(store, source, "test-provider-key", "First reply [[cite:s1]]")
        failed = turn(store, source, "failed input", "partial", "failed")
        cancelled = turn(store, source, "cancelled input", "partial", "cancelled")
        explicit_tool = turn(store, source, "execute tool", "operation result")
        store.append_event(WORKSPACE, explicit_tool, "run.started", {"invocation": "requested_tool"})
        empty = turn(store, source, "blank reply", "  ")
        task = store.create_task(WORKSPACE, source["id"], "Task instruction")
        task = store.replace_task_plan(WORKSPACE, task["id"], expected_revision=task["revision"],
                                       steps=[{"key": "review", "title": "Review"}])
        task = store.start_task(WORKSPACE, task["id"], expected_revision=task["revision"])
        step_id = task["plan"]["steps"][0]["id"]
        task = store.start_task_step(WORKSPACE, task["id"], step_id, expected_revision=task["revision"])
        task_run = turn(store, source, "Task instruction", "Task result")
        store.link_task_run(WORKSPACE, task["id"], step_id, task["plan"]["steps"][0]["attempts"][0]["id"], task_run)
        target = turn(store, source, "second question", "See answer://private/1")
        later = turn(store, source, "later", "later reply")
        path = f"/v1/threads/{source['id']}/branches"
        payload = {"run_id": target, "request_id": "retry1"}

        for run_id in (failed, cancelled, explicit_tool, empty, task_run, "missing"):
            assert client.post(path, json={**payload, "run_id": run_id}, headers=HEADERS).status_code == 409
        assert client.post(path, json={**payload, "context": {"role": "system"}}, headers=HEADERS).status_code == 422
        assert client.post(path, json=payload, headers={"X-Alcuin-Workspace": "ws_other"}).status_code == 404
        availability = {r["id"]: r["can_branch"] for r in client.get(
            f"/v1/threads/{source['id']}", headers=HEADERS,
        ).json()["runs"]}
        assert availability[target]
        assert not any(availability[r] for r in (failed, cancelled, explicit_tool, empty, task_run))
        response = client.post(path, json=payload, headers=HEADERS)
        assert response.status_code == 201, response.text
        child = response.json()
        assert child["branch_origin"]["thread_title"] == "Source"
        assert child["context"] == {} and child["agent_version_id"] == source["agent_version_id"]
        assert child["branch_origin"]["thread_id"] == source["id"] and child["branch_origin"]["run_id"] == target
        assert client.post(path, json=payload, headers=HEADERS).json()["id"] == child["id"]
        assert client.post(path, json={**payload, "run_id": later}, headers=HEADERS).status_code == 409
        child_path = f"/v1/threads/{child['id']}"
        history = client.get(child_path + "/branch-history", headers=HEADERS).json()
        assert [r["text"] for r in history] == ["[REDACTED]", "First reply [source]", "second question", "See [source]"]
        assert [r["sequence"] for r in history] == [1, 2, 3, 4]
        assert all(set(r) == {"role", "text", "source_thread_id", "source_run_id", "source_message_id", "sequence"} for r in history)
        assert history[-1]["source_message_id"] == child["branch_origin"]["message_id"]
        assert client.get(child_path + "/branch-history?after=1&limit=2", headers=HEADERS).json() == history[1:3]
        assert client.get(child_path + "/branch-history", headers={"X-Alcuin-Workspace": "ws_other"}).status_code == 404
        assert client.get(child_path, headers=HEADERS).json()["messages"] == []
        assert client.get(child_path, headers=HEADERS).json()["runs"] == []
        now = int(time())
        token = issue_embed_token(EmbedClaims(workspace_id=WORKSPACE, agent_id=source["agent_id"],
            agent_version_id=source["agent_version_id"], allowed_actions=["thread:create", "run:read", "run:create"],
            origin="http://localhost:3000", issued_at=now, expires_at=now + 60))
        embed = {"Authorization": f"Bearer {token}", "Origin": "http://localhost:3000"}
        assert client.post(path, json=payload, headers=embed).status_code == 403
        assert client.get(child_path + "/branch-history", headers=embed).status_code == 403

        local_id = turn(store, child, "child prompt", "child result")
        for url in (child_path, child_path + "/messages", child_path + "/title", child_path + "/artifacts",
                    f"/v1/runs/{local_id}", f"/v1/runs/{local_id}/context", f"/v1/runs/{local_id}/events"):
            assert client.get(url, headers=embed).status_code == 403, url
        blocked = client.post(child_path + "/runs", headers=embed, json={"input": "read the prefix"})
        assert blocked.status_code == 403 and "Branched conversations" in blocked.text
        child_rows = store.list_messages(WORKSPACE, child["id"])
        assert [r["sequence"] for r in child_rows] == [5, 6]
        grandchild = client.post(child_path + "/branches", headers=HEADERS, json={"run_id": local_id, "request_id": "nested"}).json()
        nested = store.list_branch_history(WORKSPACE, grandchild["id"])
        assert nested[:4] == history
        assert [r["source_message_id"] for r in nested[4:]] == [r["id"] for r in child_rows]
        assert grandchild["branch_origin"]["thread_id"] == child["id"]
        assert grandchild["branch_origin"]["thread_title"] is None
        old_title = "Source"
        for title, label in (("Updated source", "Updated source"), ("test-provider-key", None), ("New thread", None)):
            store.rename_thread(WORKSPACE, source["id"], old_title, title)
            old_title = title
            assert client.get(child_path, headers=HEADERS).json()["thread"]["branch_origin"]["thread_title"] == label
            listed = client.get("/v1/threads", headers=HEADERS).json()
            assert next(t for t in listed if t["id"] == child["id"])["branch_origin"]["thread_title"] == label
        assert client.get(child_path + "/branch-history", headers=HEADERS).json() == history
        assert "child result" not in str(store.list_messages(WORKSPACE, source["id"]))


def test_branch_retry_across_connections_and_rollback():
    with make_client() as client:
        first = client.app.state.store
        source = first.create_thread(WORKSPACE, "agt_starter", "Original", {})
        target = turn(first, source, "Question", "Answer")
        def fail(_text):
            raise ValueError("projection failed")
        with pytest.raises(ValueError, match="projection failed"):
            first.create_thread_branch(WORKSPACE, source["id"], target, "race", sanitize_text=fail)
        assert len(first.list_threads(WORKSPACE)) == 1
        second = PostgresStore(database_url())
        try:
            barrier = Barrier(2)
            def create(store):
                barrier.wait(timeout=10)
                return store.create_thread_branch(WORKSPACE, source["id"], target, "race", sanitize_text=str)["id"]
            with ThreadPoolExecutor(max_workers=2) as pool:
                ids = list(pool.map(create, (first, second)))
            assert ids[0] == ids[1]
            assert len(first.list_threads(WORKSPACE)) == 2
        finally:
            second.close()
