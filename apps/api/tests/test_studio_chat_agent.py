from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from time import monotonic, sleep, time

import httpx
from fastapi.testclient import TestClient

from alcuin_api.config import Settings
from alcuin_api.main import create_app
from alcuin_api.security import issue_embed_token
from alcuin_core.contracts import EmbedClaims, utc_now
from alcuin_storage import PostgresStore
from support import create_test_store, test_database_url as database_url


def add_workspace(store, workspace_id):
    store.connection.execute(
        "INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)",
        (workspace_id, "Empty workspace", utc_now()),
    )


def test_studio_prepares_a_private_assistant_only_for_the_requesting_workspace():
    store = create_test_store()
    add_workspace(store, "ws_empty")
    add_workspace(store, "ws_other")
    headers = {"X-Alcuin-Workspace": "ws_empty"}
    with TestClient(create_app(Settings(), store=store)) as client:
        bootstrap = client.get("/v1/bootstrap", headers=headers).json()
        assert bootstrap["agents"] == [] and bootstrap["threads"] == []
        preview = bootstrap["default_chat_preview"]
        assert set(preview) == {"id", "name", "workspace_id", "is_chat_default", "definition"}
        assert store.get_agent("ws_empty", preview["id"]) is None
        assert preview["id"] != store.bootstrap("ws_other")["default_chat_preview"]["id"]
        assert client.post("/v1/studio/chat-agent").status_code == 401
        timestamp = int(time())
        token = issue_embed_token(EmbedClaims(
            workspace_id="ws_empty", agent_id="agt_bound", agent_version_id="av_bound",
            allowed_actions=["thread:create"], origin="http://localhost:3000",
            issued_at=timestamp, expires_at=timestamp + 60,
        ))
        assert client.post("/v1/studio/chat-agent", headers={"Authorization": f"Bearer {token}"}).status_code == 403
        assert client.post("/v1/studio/chat-agent", headers={"X-Alcuin-Workspace": "missing"}).status_code == 404
        assert store.list_agents("ws_empty") == []
        response = client.post("/v1/studio/chat-agent", headers=headers)
        assert response.status_code == 200
        agent = response.json()
        assert agent["id"] == preview["id"] and agent["definition"] == preview["definition"]
        assert store.bootstrap("ws_empty")["default_chat_preview"] is None
        assert agent["workspace_id"] == "ws_empty"
        assert agent["status"] == "draft" and agent["published_version_id"] is None
        assert agent["definition"] == store.get_agent("ws_demo", "agt_starter")["definition"]
        for key in ("tools", "extensions", "knowledge", "skills", "rules"):
            assert agent["definition"][key] == []
        assert client.post("/v1/studio/chat-agent", headers=headers).json()["id"] == agent["id"]
        assert store.list_agents("ws_other") == []
        assert store.list_threads("ws_empty") == []
        thread = client.post("/v1/threads", headers=headers, json={"agent_id": agent["id"]})
        assert thread.status_code == 201
        assert thread.json()["agent_version_id"] == agent["current_version_id"]


def test_concurrent_studio_tabs_share_one_agent_across_connections():
    first = create_test_store()
    second = PostgresStore(database_url())
    try:
        add_workspace(first, "ws_race")
        barrier = Barrier(2)

        def open_studio(store):
            barrier.wait(timeout=10)
            return store.ensure_chat_agent("ws_race")["id"]

        with ThreadPoolExecutor(max_workers=2) as executor:
            ids = list(executor.map(open_studio, (first, second)))
        assert ids[0] == ids[1]
        assert len(first.list_agents("ws_race")) == 1
        assert len(first.list_agent_versions("ws_race", ids[0])) == 1
    finally:
        second.close()
        first.close()


def test_existing_custom_assistant_is_preserved_when_studio_prepares_default():
    store = create_test_store()
    add_workspace(store, "ws_custom")
    headers = {"X-Alcuin-Workspace": "ws_custom"}
    definition = store.get_agent("ws_demo", "agt_starter")["definition"]
    definition["identity"]["name"] = "Editorial workflow"
    definition["instructions"] = "Review editorial submissions and prepare publication notes."
    with TestClient(create_app(Settings(), store=store)) as client:
        custom = client.post("/v1/agents", headers=headers, json={
            "slug": "alcuin-starter", "definition": definition,
        })
        assert custom.status_code == 201
        custom = custom.json()
        assert custom["is_chat_default"] is False
        default = client.post("/v1/studio/chat-agent", headers=headers).json()
        assert default["id"] != custom["id"]
        assert default["is_chat_default"] is True
        assert default["definition"] == store.get_agent("ws_demo", "agt_starter")["definition"]
        assert client.post("/v1/studio/chat-agent", headers=headers).json()["id"] == default["id"]
        agents = client.get("/v1/bootstrap", headers=headers).json()["agents"]
        assert {agent["id"] for agent in agents} == {default["id"], custom["id"]}
        assert store.get_agent("ws_custom", custom["id"])["definition"] == definition


def test_default_thread_creation_is_atomic_and_workspace_scoped():
    store = create_test_store()
    add_workspace(store, "ws_new")
    headers = {"X-Alcuin-Workspace": "ws_new"}
    provider = httpx.MockTransport(lambda request: httpx.Response(200, text=(
        'data: {"choices":[{"delta":{"content":"Hello from chat"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    )))
    settings = Settings(_env_file=None, openai_api_key="local-test-key", deepseek_api_key="local-test-key",
                        provider_mode="chat_completions")
    with TestClient(create_app(settings, store=store, provider_transport=provider)) as client:
        assert client.post("/v1/threads", json={}).status_code == 401
        assert client.post("/v1/threads", headers={"X-Alcuin-Workspace": "ws_missing"}, json={}).status_code == 404
        invalid = client.post("/v1/threads", headers=headers, json={"agent_version_id": "av_starter_1"})
        assert invalid.status_code == 422
        assert store.list_agents("ws_new") == [] and store.list_threads("ws_new") == []
        preview = client.get("/v1/bootstrap", headers=headers).json()["default_chat_preview"]
        explicit = client.post("/v1/threads", headers=headers, json={"agent_id": preview["id"]})
        assert explicit.status_code == 404 and store.list_agents("ws_new") == []
        first = client.post("/v1/threads", headers=headers, json={"context": {"document": "draft"}})
        assert first.status_code == 201
        thread = first.json()
        agent = store.list_agents("ws_new")[0]
        assert agent["is_chat_default"] and thread["agent_id"] == agent["id"] == preview["id"]
        assert thread["agent_version_id"] == agent["current_version_id"]
        assert thread["workspace_id"] == "ws_new" and thread["context"] == {"document": "draft"}
        run = client.post(f"/v1/threads/{thread['id']}/runs", headers=headers, json={"input": "Hello"})
        assert run.status_code == 202 and run.json()["agent_version_id"] == thread["agent_version_id"]
        deadline = monotonic() + 5
        while monotonic() < deadline and store.get_run("ws_new", run.json()["id"])["status"] != "completed":
            sleep(.02)
        history = client.get(f"/v1/threads/{thread['id']}/messages", headers=headers).json()
        assert [row["role"] for row in history] == ["user", "assistant"]
        assert history[1]["parts"][0]["text"] == "Hello from chat"
        second = client.post("/v1/threads", headers=headers, json={})
        assert second.status_code == 201 and second.json()["agent_id"] == agent["id"]
        assert second.json()["id"] != thread["id"] and len(store.list_agents("ws_new")) == 1


def test_concurrent_default_threads_pin_the_same_new_assistant():
    first = create_test_store()
    second = PostgresStore(database_url())
    try:
        add_workspace(first, "ws_threads")
        barrier = Barrier(2)

        def open_thread(store):
            barrier.wait(timeout=10)
            return store.create_default_thread("ws_threads", "Conversation", {})

        with ThreadPoolExecutor(max_workers=2) as executor:
            threads = list(executor.map(open_thread, (first, second)))
        assert threads[0]["id"] != threads[1]["id"]
        assert threads[0]["agent_id"] == threads[1]["agent_id"]
        assert threads[0]["agent_version_id"] == threads[1]["agent_version_id"]
        assert len(first.list_agents("ws_threads")) == 1
    finally:
        second.close()
        first.close()


def test_embedded_thread_defaults_only_to_its_published_binding():
    store = create_test_store()
    add_workspace(store, "ws_embed")
    operator = {"X-Alcuin-Workspace": "ws_embed"}
    with TestClient(create_app(Settings(), store=store)) as client:
        definition = store.get_agent("ws_demo", "agt_starter")["definition"]
        agent = client.post("/v1/agents", headers=operator, json={"slug": "custom", "definition": definition}).json()
        version = agent["current_version_id"]

        def token_headers(agent_id=agent["id"], version_id=version, permissions=("thread:create",)):
            now = int(time())
            token = issue_embed_token(EmbedClaims(
                workspace_id="ws_embed", agent_id=agent_id, agent_version_id=version_id,
                origin="http://localhost:3000", allowed_actions=list(permissions), issued_at=now, expires_at=now + 60,
            ))
            return {"Authorization": f"Bearer {token}", "Origin": "http://localhost:3000",
                    "X-Alcuin-Workspace": "ws_demo"}

        assert client.post("/v1/threads", headers=token_headers(), json={}).status_code == 409
        assert client.post("/v1/threads", headers=token_headers(permissions=()), json={}).status_code == 403
        assert client.post("/v1/threads", headers=token_headers(agent_id=""), json={}).status_code == 403
        assert client.post("/v1/threads", headers=token_headers(version_id=""), json={}).status_code == 403
        assert client.post("/v1/threads", headers=token_headers(), json={"agent_id": "agt_starter"}).status_code == 403
        assert client.post("/v1/threads", headers=token_headers(), json={"agent_version_id": "av_starter_1"}).status_code == 403
        assert store.list_threads("ws_embed") == []
        assert client.post(f"/v1/agents/{agent['id']}/publish", headers=operator).status_code == 200
        thread = client.post("/v1/threads", headers=token_headers(), json={})
        assert thread.status_code == 201
        assert thread.json()["workspace_id"] == "ws_embed" and thread.json()["agent_id"] == agent["id"]
        assert thread.json()["agent_version_id"] == version
        assert len(store.list_agents("ws_embed")) == 1 and not store.list_agents("ws_embed")[0]["is_chat_default"]


def test_general_chat_provider_selection_survives_clarification_and_preserves_bindings():
    import json
    from test_conversation_context import _wait_for_run

    store = create_test_store()
    headers = {"X-Alcuin-Workspace": "ws_demo"}
    received = []
    settings = Settings(_env_file=None, deepseek_api_key="", openai_api_key="test-openai-key")
    profile = {"provider_override": "openai-compatible", "model_override": "gpt-5.4-mini", "reasoning_effort": "xhigh"}

    def handler(request):
        body = json.loads(request.content)
        assert request.url.host == "api.openai.com"
        assert body["model"] == profile["model_override"] and body["reasoning_effort"] == "xhigh"
        received.append(body)
        if len(received) == 1:
            delta = {"tool_calls": [{"index": 0, "id": "ask", "function": {
                "name": "human_ask", "arguments": json.dumps({"question": "Which audience?"})}}]}
        else:
            delta = {"content": "Ready"}
        return httpx.Response(200, text="data: " + json.dumps({"choices": [{"delta": delta}]}) + "\n\ndata: [DONE]\n\n")

    with TestClient(create_app(settings, store=store, provider_transport=httpx.MockTransport(handler))) as client:
        thread = client.post("/v1/threads", headers=headers, json={}).json()
        endpoint = f"/v1/threads/{thread['id']}/runs"
        version = store.get_agent_version("ws_demo", thread["agent_version_id"])
        assert version["definition"]["model"]["provider"] == "deepseek"
        for invalid in [
            {"provider_override": "openai-compatible"},
            {"provider_override": "openai-compatible", "model_override": "deepseek-v4-pro"},
        ]:
            assert client.post(endpoint, headers=headers, json={"input": "Hello", **invalid}).status_code == 422
        custom = client.post("/v1/agents", headers=headers, json={"slug": "dedicated", "definition": version["definition"]}).json()
        other = client.post("/v1/threads", headers=headers, json={"agent_id": custom["id"]}).json()
        assert client.post(f"/v1/threads/{other['id']}/runs", headers=headers, json={"input": "Hello", **profile}).status_code == 403
        assert client.post(f"/v1/agents/{thread['agent_id']}/publish", headers=headers).status_code == 200
        now = int(time())
        token = issue_embed_token(EmbedClaims(workspace_id="ws_demo", agent_id=thread["agent_id"], agent_version_id=thread["agent_version_id"],
            allowed_actions=["run:create"], origin="http://localhost:3000", issued_at=now, expires_at=now + 60))
        assert client.post(endpoint, headers={"Authorization": f"Bearer {token}", "Origin": "http://localhost:3000"},
                           json={"input": "Hello", **profile}).status_code == 403
        assert store.list_runs("ws_demo") == []
        response = client.post(endpoint, headers=headers, json={"input": "Hello", **profile})
        assert response.status_code == 202, response.text
        run_id = response.json()["id"]
        waiting = _wait_for_run(client, run_id, headers, terminal={"waiting_for_input", "failed"})
        assert waiting["status"] == "waiting_for_input", waiting
        question = next(event["payload"] for event in waiting["events"] if event["type"] == "input.required")
        store.recover_interrupted_runs()
        assert client.post(f"/v1/runs/{run_id}/inputs/{question['input_id']}", headers=headers, json={"answer": "Readers"}).status_code == 202
        final = _wait_for_run(client, run_id, headers)
        assert final["status"] == "completed", final
        started, = [event["payload"] for event in final["events"] if event["type"] == "run.started"]
        assert (started["provider"], started["model"], started["reasoning_effort"]) == ("openai-compatible", "gpt-5.4-mini", "xhigh")
        assert len(received) == 2
        assert store.get_agent_version("ws_demo", thread["agent_version_id"])["definition"] == version["definition"]
