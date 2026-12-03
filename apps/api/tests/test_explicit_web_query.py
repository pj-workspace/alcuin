import asyncio
import json
from threading import Event
from time import monotonic, sleep, time

import httpx
import pytest
from fastapi.testclient import TestClient

from alcuin_api.config import Settings
from alcuin_api.main import create_app
from alcuin_api.security import issue_embed_token
from alcuin_core.contracts import EmbedClaims
from alcuin_web_search import WebSearchConfig, WebSearchService
from support import create_test_store


HEADERS = {"X-Alcuin-Workspace": "ws_demo"}


def wait_status(client, run_id, status):
    deadline = monotonic() + 6
    while monotonic() < deadline:
        run = client.get(f"/v1/runs/{run_id}", headers=HEADERS).json()
        if run["status"] == status:
            return
        sleep(0.02)
    pytest.fail(f"Run status {run['status']}, expected {status}")


@pytest.mark.parametrize("outcome", ["results", "empty", "unavailable", "cancelled"])
def test_operator_web_query_is_single_scoped_and_durable(outcome):
    queries, prompts = [], []
    started = Event()

    async def search(request):
        queries.append(dict(request.url.params))
        started.set()
        if outcome == "cancelled":
            await asyncio.Event().wait()
        if outcome == "unavailable":
            return httpx.Response(503)
        rows = [{"url": "https://example.org/catalog", "title": "Catalog", "content": "Blue catalog"}]
        return httpx.Response(200, json={"results": rows if outcome == "results" else []})

    def model(request):
        payload = json.loads(request.content)
        prompts.append(payload)
        chunk = {"choices": [{"delta": {"content": "Answer"}, "finish_reason": "stop"}]}
        return httpx.Response(200, text=f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n")

    service = WebSearchService(WebSearchConfig(searxng_url="http://search.test"),
                               client=httpx.AsyncClient(transport=httpx.MockTransport(search)))
    store = create_test_store()
    settings = Settings(_env_file=None, openai_api_key="fake-private-provider-key", deepseek_api_key="fake-deepseek-key", provider_mode="chat_completions")
    with TestClient(create_app(settings, store=store, web_search_service=service,
                               provider_transport=httpx.MockTransport(model))) as client:
        thread = client.post("/v1/threads", headers=HEADERS, json={"agent_id": "agt_starter"}).json()["id"]
        endpoint = f"/v1/threads/{thread}/runs"
        for unsafe in ["\0", " ", "a" * 501, "Bearer fake-creds", "fake-private-provider-key",
                       "https://user:pw@example.org", "api_key=mock-private", "alc1.secret.signature"]:
            rejected = client.post(endpoint, headers=HEADERS, json={"input": "private details", "web_query": unsafe})
            assert rejected.status_code == 422
            assert "fake-creds" not in rejected.text
        assert not queries
        response = client.post(endpoint, headers=HEADERS, json={"input": "private details", "web_query": " blue  catalog "})
        assert response.status_code == 202, response.text
        run = response.json()["id"]
        assert started.wait(3)
        if outcome == "cancelled":
            assert client.post(f"/v1/runs/{run}/cancel", headers=HEADERS).is_success
        wait_status(client, run, "cancelled" if outcome == "cancelled" else "completed")
        events = store.list_events("ws_demo", run)
        assert [query["q"] for query in queries] == ["blue catalog"]
        receipts = [e["payload"] for e in events if e["type"] == "tool.completed"]
        assert len(receipts) == 1 and receipts[0]["source"] == "user_web_query"
        assert receipts[0]["outcome"] == outcome
        assert receipts[0]["result_count"] == int(outcome == "results")
        citations = [e["payload"] for e in events if e["type"] == "citation.created"]
        assert len(citations) == int(outcome == "results")
        if outcome != "cancelled":
            body = next(p for p in prompts if "private details" in p["messages"][-1]["content"]
                        and "Public web lookup" in p["messages"][-1]["content"])
            assert "web.search" not in json.dumps(body.get("tools", []))
            content = body["messages"][-1]["content"]
            if citations:
                assert citations[0]["citation_id"] == "s1"
                assert '"citation_id":"s1"' in content and "Blue catalog" in content
            else:
                assert "No web evidence" in content
        messages = client.get(f"/v1/threads/{thread}/messages", headers=HEADERS).json()
        assert {"type": "web_query", "query": "blue catalog"} in messages[0]["parts"]
        followup = client.post(endpoint, headers=HEADERS, json={"input": "Ordinary follow-up"})
        wait_status(client, followup.json()["id"], "completed")
        assert len(queries) == 1


def test_web_query_requires_configured_builtin():
    with TestClient(create_app(Settings(_env_file=None, searxng_url=None), store=create_test_store())) as client:
        thread = client.post("/v1/threads", headers=HEADERS, json={"agent_id": "agt_starter"}).json()["id"]
        response = client.post(f"/v1/threads/{thread}/runs", headers=HEADERS,
                               json={"input": "Explain", "web_query": "public catalog"})
        assert response.status_code == 503
        timestamp = int(time())
        embed = issue_embed_token(EmbedClaims(
            workspace_id="ws_demo", agent_id="agt_starter",
            agent_version_id=client.app.state.store.get_thread("ws_demo", thread)["agent_version_id"],
            allowed_actions=["run:create"], origin="http://localhost:3000",
            issued_at=timestamp, expires_at=timestamp + 60,
        ))
        url = f"/v1/threads/{thread}/runs"
        assert client.post(url, headers={"Authorization": f"Bearer {embed}"},
                           json={"input": "Explain", "web_query": "Example"}).status_code == 403
        for additional in [{"plan": True}, {"requested_tool": {
            "name": "image.create", "extension_manifest_id": "image.example", "ui_block_id": "image-create",
        }}]:
            assert client.post(url, headers=HEADERS,
                               json={"input": "Explain", "web_query": "Example", **additional}).status_code == 422
        assert client.get(f"/v1/threads/{thread}/messages", headers=HEADERS).json() == []


def test_bound_search_is_suppressed_through_input_continuation():
    searches, schemas, transcripts = [], [], []

    def search(request):
        searches.append(request.url.params["q"])
        return httpx.Response(200, json={"results": [{"url": "https://example.org/blue", "title": "Blue"}]})

    def model(request):
        payload = json.loads(request.content)
        if payload.get("tools"):
            schemas.append([tool["function"]["name"] for tool in payload["tools"]])
            transcripts.append(payload["messages"])
        if len(schemas) == 1 and payload.get("tools"):
            delta = {"tool_calls": [{"index": 0, "id": "clarify", "function": {
                "name": "human_ask", "arguments": '{"question":"Which audience?"}',
            }}]}
            finish = "tool_calls"
        else:
            delta, finish = {"content": "Answered [[cite:s1]]."}, "stop"
        chunk = {"choices": [{"delta": delta, "finish_reason": finish}]}
        return httpx.Response(200, text=f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n")

    service = WebSearchService(WebSearchConfig(searxng_url="http://search.test"),
                               client=httpx.AsyncClient(transport=httpx.MockTransport(search)))
    store = create_test_store()
    settings = Settings(_env_file=None, deepseek_api_key="test-provider-key")
    with TestClient(create_app(settings, store=store, web_search_service=service,
                               provider_transport=httpx.MockTransport(model))) as client:
        definition = store.get_agent("ws_demo", "agt_starter")["definition"]
        definition["tools"] = ["web.search"]
        agent = client.post("/v1/agents", headers=HEADERS, json={"slug": "web-agent", "definition": definition})
        assert agent.status_code == 201, agent.text
        thread = client.post("/v1/threads", headers=HEADERS, json={"agent_id": agent.json()["id"]}).json()["id"]
        url = f"/v1/threads/{thread}/runs"
        run = client.post(url, headers=HEADERS, json={"input": "Explain", "web_query": "public catalog"}).json()["id"]
        wait_status(client, run, "waiting_for_input")
        question = next(event["payload"] for event in store.list_events("ws_demo", run) if event["type"] == "input.required")
        answer = client.post(f"/v1/runs/{run}/inputs/{question['input_id']}", headers=HEADERS,
                             json={"answer": "General readers"})
        assert answer.status_code == 202
        wait_status(client, run, "completed")
        assert schemas == [["human_ask"], ["human_ask"]]
        assert searches == ["public catalog"]
        assert "https://example.org/blue" in json.dumps(transcripts[-1])
        ordinary = client.post(url, headers=HEADERS, json={"input": "Continue"}).json()["id"]
        wait_status(client, ordinary, "completed")
        assert "web_search" in schemas[-1]


def test_preview_shows_only_retrieved_sources_without_creating_an_artifact():
    def search(request):
        return httpx.Response(200, json={"results": [
            {"url": "https://example.org/" + "a" * 4100, "title": "Invalid locator"},
            {"url": "https://example.org/valid", "title": "[Untrusted](https://example.org/other)"},
        ]})

    store = create_test_store()
    service = WebSearchService(WebSearchConfig(searxng_url="http://search.test"),
                               client=httpx.AsyncClient(transport=httpx.MockTransport(search)))
    settings = Settings(_env_file=None, deepseek_api_key=None, openai_api_key=None)
    with TestClient(create_app(settings, store=store, web_search_service=service)) as client:
        thread = client.post("/v1/threads", headers=HEADERS, json={"agent_id": "agt_starter"}).json()["id"]
        result = client.post(f"/v1/threads/{thread}/runs", headers=HEADERS,
                             json={"input": "帮我查一下", "web_query": "public catalog"}).json()
        wait_status(client, result["id"], "completed")
        events = store.list_events("ws_demo", result["id"])
        text = "".join(e["payload"]["delta"] for e in events if e["type"] == "message.delta")
        assert "未配置模型凭据" in text and "[[cite:s1]]" in text and "Untrusted" not in text
        assert not any(e["type"] == "artifact.updated" for e in events)
        assert next(e["payload"]["result_count"] for e in events if e["type"] == "tool.completed") == 1
