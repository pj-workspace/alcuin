"""PostgreSQL-backed naming triggers, ownership, and lightweight polling."""

from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from alcuin_api.config import Settings
from alcuin_api.main import create_app
from support import create_test_store


HEADERS = {"X-Alcuin-Workspace": "ws_demo"}


@pytest.fixture
def store():
    repository = create_test_store()
    try:
        yield repository
    finally:
        repository.close()


def app_for(store):
    return create_app(
        Settings(
            _env_file=None,
            deepseek_api_key="",
            openai_api_key="",
            searxng_url="",
            qdrant_url="",
            dashscope_api_key="",
        ),
        store=store,
    )


def wait_title(client, thread_id):
    for _ in range(30):
        response = client.get(f"/v1/threads/{thread_id}/title", headers=HEADERS)
        assert response.status_code == 200
        if response.json()["title_status"] == "ready":
            return response.json()
    pytest.fail("Naming did not settle")


@pytest.mark.parametrize("kind", ["run", "task"])
def test_first_accepted_input_names_thread_without_waiting_for_execution(store, kind):
    with TestClient(app_for(store)) as client:
        thread = client.post(
            "/v1/threads", headers=HEADERS, json={"agent_id": "agt_starter"}
        ).json()
        assert thread["title_status"] == "pending"
        prefix = f"/v1/threads/{thread['id']}"
        assert (
            client.post(f"{prefix}/title/ensure", headers=HEADERS).json()[
                "title_status"
            ]
            == "pending"
        )
        goal = "整理通用智能体的验证方案"
        if kind == "run":
            response = client.post(
                f"{prefix}/runs", headers=HEADERS, json={"input": goal}
            )
        else:
            response = client.post(
                f"{prefix}/tasks",
                headers=HEADERS,
                json={"goal": goal, "steps": [{"title": "整理证据"}]},
            )
        assert response.status_code == (202 if kind == "run" else 201), response.text
        named = wait_title(client, thread["id"])
        assert named["title"] == goal
        assert "title_claim" not in named and "title_claim_until" not in named
        assert named["updated_at"] >= thread["updated_at"]


def test_get_title_never_reads_messages_or_starts_naming_and_is_scoped(
    store, monkeypatch
):
    with TestClient(app_for(store)) as client:
        thread = client.post(
            "/v1/threads",
            headers=HEADERS,
            json={"agent_id": "agt_starter", "title": "引用与文档验收"},
        ).json()
        monkeypatch.setattr(
            store, "list_messages", lambda *a, **kw: pytest.fail("GET read messages")
        )
        url = f"/v1/threads/{thread['id']}/title"
        assert client.get(url, headers=HEADERS).json()["title"] == "引用与文档验收"
        assert (
            client.post(url + "/ensure", headers=HEADERS).json()["title_status"]
            == "ready"
        )
        other = {"X-Alcuin-Workspace": "ws_other"}
        assert client.get(url, headers=other).status_code == 404
        assert client.post(url + "/ensure", headers=other).status_code == 404


def test_naming_claim_cas_and_stale_lease_repair(store):
    thread = store.create_thread("ws_demo", "agt_starter", "Working session", {})
    with ThreadPoolExecutor(max_workers=2) as pool:
        claims = list(
            pool.map(
                lambda claim: store.claim_thread_title(
                    "ws_demo", thread["id"], "Working session", claim
                ),
                ["one", "two"],
            )
        )
    assert sum(claims) == 1
    winner = "one" if claims[0] else "two"
    assert not store.finish_thread_title(
        "ws_other", thread["id"], "Working session", winner, "Cross workspace"
    )
    with store.lock, store.connection:
        store.connection.execute(
            "UPDATE threads SET title_claim_until = ? WHERE id = ?",
            ("2000-01-01T00:00:00+00:00", thread["id"]),
        )
    assert store.claim_thread_title(
        "ws_demo", thread["id"], "Working session", "repair"
    )
    assert not store.finish_thread_title(
        "ws_demo", thread["id"], "Working session", winner, "Stale result"
    )
    with store.lock, store.connection:
        store.connection.execute(
            "UPDATE threads SET title = ?, title_status = 'ready' WHERE id = ?",
            ("My custom title", thread["id"]),
        )
    assert not store.finish_thread_title(
        "ws_demo", thread["id"], "Working session", "repair", "Generated title"
    )
    assert store.get_thread("ws_demo", thread["id"])["title"] == "My custom title"


def test_repair_uses_saved_user_text_but_ignores_attachment_and_tool_parts(store):
    thread = store.create_thread("ws_demo", "agt_starter", "Working session", {})
    store.create_run_with_messages(
        "ws_demo",
        thread["id"],
        thread["agent_version_id"],
        "Saved first request",
        [
            {"type": "text", "text": "Saved first request"},
            {
                "type": "task_instruction",
                "text": "Never summarize this execution instruction",
            },
        ],
        20,
    )
    with TestClient(app_for(store)) as client:
        assert (
            client.post(
                f"/v1/threads/{thread['id']}/title/ensure", headers=HEADERS
            ).status_code
            == 200
        )
        assert wait_title(client, thread["id"])["title"] == "Saved first request"
        assert store.thread_title_candidates("ws_other", thread["id"]) == []


def test_manual_rename_wins_claim_and_retries_are_idempotent(store):
    thread = store.create_thread("ws_demo", "agt_starter", "Working session", {})
    thread_id = thread["id"]
    url = f"/v1/threads/{thread_id}/title"
    assert store.claim_thread_title("ws_demo", thread_id, thread["title"], "in-flight")
    with TestClient(app_for(store)) as client:
        # Explicitly keeping even a placeholder must settle an in-flight claim.
        payload = {"title": thread["title"], "expected_title": thread["title"]}
        settled = client.patch(url, headers=HEADERS, json=payload)
        assert settled.status_code == 200
        assert settled.json()["title_status"] == "ready"
        assert not store.finish_thread_title("ws_demo", thread_id, thread["title"], "in-flight", "Generated")
        assert not store.claim_thread_title("ws_demo", thread_id, thread["title"], "new-claim")
        payload["title"] = "  项目交付  "
        renamed = client.patch(url, headers=HEADERS, json=payload)
        assert renamed.status_code == 200
        assert renamed.json()["title"] == "项目交付"
        assert client.patch(url, headers=HEADERS, json=payload).json() == renamed.json()
        assert client.get(url, headers=HEADERS).json() == renamed.json()
        payload["title"] = "Stale write"
        assert client.patch(url, headers=HEADERS, json=payload).status_code == 409
        assert client.patch(url, headers={"X-Alcuin-Workspace": "ws_other"}, json=payload).status_code == 404
        origin = "http://localhost:3000"
        session = client.post("/v1/embed/sessions", headers=HEADERS, json={"agent_id": "agt_starter", "origin": origin})
        embed = {"Authorization": f"Bearer {session.json()['token']}", "Origin": origin}
        assert client.patch(url, headers=embed, json=payload).status_code == 403
        assert store.get_thread("ws_demo", thread_id)["title"] == "项目交付"


def test_manual_rename_rejects_invalid_input_without_echoing_credentials(store, monkeypatch):
    secret = "credential-used-in-test"
    monkeypatch.setenv("ALCUIN_SECRET_TEST_TITLE", secret)
    thread = store.create_thread("ws_demo", "agt_starter", "Original", {})
    url = f"/v1/threads/{thread['id']}/title"
    with TestClient(app_for(store)) as client:
        for invalid in (" ", "a\nb", "a\x00b", "a\u2028b", "😀" * 121, f"Title {secret}", {secret: 1}):
            response = client.patch(url, headers=HEADERS, json={"title": invalid, "expected_title": "Original"})
            assert response.status_code == 422
            assert secret not in response.text
        assert store.get_thread("ws_demo", thread["id"])["title"] == "Original"
        title = "😀" * 120
        assert client.patch(url, headers=HEADERS, json={"title": title, "expected_title": "Original"}).json()["title"] == title


def test_history_display_titles_are_scoped_bounded_and_read_only(store, monkeypatch):
    def thread_with_message(text, title="Working session"):
        thread = store.create_thread("ws_demo", "agt_starter", title, {})
        store.create_run_with_messages(
            "ws_demo", thread["id"], thread["agent_version_id"], "saved input",
            [{"type": "text", "text": text}], 20,
        )
        return thread["id"]

    secret = "opaque-test-sentinel"
    monkeypatch.setenv("ALCUIN_SECRET_HISTORY_TEST", secret)
    named = thread_with_message("季度预算评审，讨论待办和进度")
    store.claim_thread_title("ws_demo", named, "Working session", "active")
    task_thread = store.create_thread("ws_demo", "agt_starter", "New agent thread", {})
    store.create_task("ws_demo", task_thread["id"], "梳理研发计划")
    empty = store.create_thread("ws_demo", "agt_starter", "Working session", {})
    omitted = [
        empty["id"],
        thread_with_message("短标题，" + "普通文本" * 100 + secret),
        thread_with_message("短标题，password: hidden"),
        thread_with_message("短标题，" + "长" * 1201),
        thread_with_message("不应替换手动标题", title="已命名"),
    ]
    assert store.history_title_candidates("ws_other", [named, task_thread["id"]]) == []
    snapshot = store.get_thread("ws_demo", named)
    with TestClient(app_for(store)) as client:
        for path in ("/v1/bootstrap", "/v1/threads"):
            response = client.get(path, headers=HEADERS)
            assert response.status_code == 200
            threads = response.json()["threads"] if path.endswith("bootstrap") else response.json()
            by_id = {thread["id"]: thread for thread in threads}
            assert by_id[named]["display_title"] == "季度预算评审"
            assert by_id[named]["title"] == "Working session"
            assert by_id[named]["title_status"] == "generating"
            assert by_id[task_thread["id"]]["display_title"] == "梳理研发计划"
            assert all("display_title" not in by_id[key] for key in omitted)
            assert secret not in response.text
            assert "讨论待办和进度" not in response.text
        assert store.get_thread("ws_demo", named) == snapshot


def test_history_prefers_topic_after_greeting_within_first_three_user_turns(store):
    thread = store.create_thread("ws_demo", "agt_starter", "Working session", {})

    def add(text):
        run = store.create_run_with_messages(
            "ws_demo", thread["id"], thread["agent_version_id"], text,
            [{"type": "text", "text": text}], 10,
        )
        store.set_run_status("ws_demo", run["id"], "completed")

    def display_title(client):
        threads = client.get("/v1/threads", headers=HEADERS).json()
        return next(item["display_title"] for item in threads if item["id"] == thread["id"])

    with TestClient(app_for(store)) as client:
        add("你好啊！")
        assert display_title(client) == "你好啊"
        add("Hey!")
        add("发布排期")
        add("窗口外的主题")
        assert display_title(client) == "发布排期"
        rows = store.history_title_candidates("ws_demo", [thread["id"]])
        assert [row["text"] for row in rows] == ["你好啊！", "Hey!", "发布排期"]
