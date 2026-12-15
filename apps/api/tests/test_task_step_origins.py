import time

from alcuin_api.security import issue_embed_token
from alcuin_core.contracts import EmbedClaims
from test_api import make_client
from test_tasks import HEADERS, OTHER_HEADERS


WS = "ws_demo"


def _task(store, thread, *titles):
    task = store.create_task(WS, thread["id"], "Private goal")
    task = store.replace_task_plan(
        WS, task["id"], expected_revision=task["revision"], steps=[{"title": title} for title in titles],
    )
    return store.start_task(WS, task["id"], expected_revision=task["revision"])


def _reply(store, thread):
    run = store.create_run(WS, thread["id"], thread["agent_version_id"], "Input")
    return store.complete_run_with_assistant_message(
        WS, run["id"], [{"type": "text", "text": "Same answer"}], estimated_tokens=3,
    )


def _attempt(store, thread, task, index, *, retry=False):
    step_id = task["plan"]["steps"][index]["id"]
    ids = WS, task["id"], step_id
    task = store.start_task_step(*ids, expected_revision=task["revision"])
    attempt = task["plan"]["steps"][index]["attempts"][-1]
    reply = _reply(store, thread)
    store.link_task_run(*ids, attempt["id"], reply["run_id"])
    saved = dict(step_id=step_id, run_id=reply["run_id"], message_id=reply["id"], summary="Same answer")
    if retry:
        task = store.fail_task_step(*ids, expected_revision=task["revision"], error={"code": "retry"})
        task = store.retry_task_step(*ids, expected_revision=task["revision"])
    else:
        task = store.complete_task_step(*ids, expected_revision=task["revision"], output=saved)
    return task, saved


def test_thread_messages_resolve_only_final_completed_outputs_across_tasks(monkeypatch):
    with make_client() as client:
        store = client.app.state.store
        thread = store.create_thread(WS, "agt_starter", "Source", {})
        path = f"/v1/threads/{thread['id']}"
        _reply(store, thread)
        task = _task(store, thread, "Collect", "Sensitive title", "Mismatched snapshot")
        task, first = _attempt(store, thread, task, 0)
        task, prior = _attempt(store, thread, task, 1, retry=True)
        task, second = _attempt(store, thread, task, 1)
        task, third = _attempt(store, thread, task, 2)
        assert all("task_step" not in m for m in client.get(path + "/messages", headers=HEADERS).json())

        legacy = {key: value for key, value in first.items() if key != "message_id"}
        store.complete_task(
            WS, task["id"], expected_revision=task["revision"],
            result={"steps": [legacy, prior, second, {**third, "message_id": first["message_id"]}]},
        )
        store.create_task(WS, thread["id"], "Newer task")
        monkeypatch.setenv("ALCUIN_SECRET_STEP_TEST", "Sensitive title")
        expected = {
            first["message_id"]: dict(task_id=task["id"], step_id=first["step_id"], ordinal=0, title="Collect"),
            second["message_id"]: dict(task_id=task["id"], step_id=second["step_id"], ordinal=1, title="[REDACTED]"),
        }
        now = int(time.time())
        token = issue_embed_token(EmbedClaims(
            workspace_id=WS, agent_id=thread["agent_id"], agent_version_id=thread["agent_version_id"],
            origin="http://localhost:3000", allowed_actions=["run:read"], issued_at=now, expires_at=now + 60,
        ))
        embed = {"Authorization": f"Bearer {token}", "Origin": "http://localhost:3000"}
        for suffix in ("", "/messages"):
            assert client.get(path + suffix, headers=OTHER_HEADERS).status_code == 404
            for headers, visible in [(HEADERS, expected), (embed, {})]:
                response = client.get(path + suffix, headers=headers)
                assert response.status_code == 200
                messages = response.json() if suffix else response.json()["messages"]
                assert {m["id"]: m["task_step"] for m in messages if "task_step" in m} == visible
        page = client.get(path + "/messages?after=3&limit=1", headers=HEADERS).json()
        assert page[0]["task_step"] == expected[first["message_id"]]
        assert all("task_step" not in m for m in store.list_messages(WS, thread["id"]))


def test_cross_thread_quote_does_not_copy_or_accept_task_identity():
    with make_client() as client:
        store = client.app.state.store
        source = store.create_thread(WS, "agt_starter", "Source", {})
        destination = store.create_thread(WS, "agt_starter", "Destination", {})
        task, saved = _attempt(store, source, _task(store, source, "Private title"), 0)
        store.complete_task(WS, task["id"], expected_revision=task["revision"], result={"steps": [saved]})
        ids = [saved["message_id"]]
        assert store.list_task_step_origins(WS, source["id"], ids)
        assert not store.list_task_step_origins(WS, destination["id"], ids)
        assert not store.list_task_step_origins("ws_other", source["id"], ids)
        pointer = dict(thread_id=source["id"], run_id=saved["run_id"], role="assistant", start=0, end=4)
        path = f"/v1/threads/{destination['id']}"
        for extra, status in [({"task_step": {"task_id": task["id"]}}, 422), ({}, 202)]:
            payload = {"input": "Compare", "message_references": [{**pointer, **extra}]}
            assert client.post(path + "/runs", json=payload, headers=HEADERS).status_code == status
        response = client.get(path + "/messages", headers=HEADERS)
        snapshot = response.json()[0]["parts"][1]
        assert snapshot["type"] == "message_reference" and snapshot["excerpt"] == "Same"
        for private in ("task_step", task["id"], saved["step_id"], "Private title", "Private goal"):
            assert private not in response.text
