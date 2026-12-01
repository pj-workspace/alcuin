"""Studio media contracts with PostgreSQL and strictly in-process provider transports."""

import base64
import json
from contextlib import contextmanager

import httpx
import pytest
from fastapi.testclient import TestClient

from alcuin_api.config import Settings
from alcuin_api.main import create_app
from support import create_test_store
from test_attachments import HEADERS, create_thread, upload, wait_for_terminal_run

KEY = "fixture-only-private-key"
OTHER = {"X-Alcuin-Workspace": "ws_other"}
PROMPT = "画一片海。\nA red boat."
# A complete 16x16 JPEG encoded once for this fixture.
JPEG64 = (
    "/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYxLjE5LjEwMQD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYH"
    "BwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABgEBAQAAAAAAAAAA"
    "AAAAAAAABgcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAQABADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCLAFF/f//Z"
)


def unexpected(*args, **kwargs):
    pytest.fail("Unexpected upstream request")


@contextmanager
def media_client(handler=unexpected, **overrides):
    store = create_test_store()
    settings = Settings(
        **{
            "_env_file": None,
            "openai_api_key": KEY,
            "openai_base_url": "https://api.openai.com/v1",
            "deepseek_api_key": "fixture-deepseek",
            "deepseek_base_url": "http://provider.test/v1",
            "deepseek_protocol": "chat_completions",
            "searxng_url": None,
            "qdrant_url": None,
            **overrides,
        }
    )
    try:
        with TestClient(
            create_app(
                settings, store=store, provider_transport=httpx.MockTransport(handler)
            )
        ) as client:
            with store.connection:
                store.connection.execute(
                    "INSERT INTO workspaces(id, name, created_at) VALUES (?, ?, ?)",
                    ("ws_other", "Other", "2026-08-29T00:00:00+00:00"),
                )
            yield client, store
    finally:
        store.close()


def test_generated_image_survives_message_binding_and_thread_reopen():
    calls = []

    def upstream(request):
        if request.url.path == "/v1/images/generations":
            assert str(request.url) == "https://api.openai.com/v1/images/generations"
            assert request.headers["Authorization"] == f"Bearer {KEY}"
            calls.append(json.loads(request.content))
            return httpx.Response(200, json={"data": [{"b64_json": JPEG64}]})
        assert (
            request.url.host == "provider.test"
            and request.url.path == "/v1/chat/completions"
        )
        assert PROMPT not in json.dumps(json.loads(request.content), ensure_ascii=False)
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            text='data: {"choices":[{"delta":{"content":"A boat."}}]}\n\ndata: [DONE]\n\n',
        )

    with media_client(upstream) as (client, _):
        endpoint = "/v1/media/images"
        assert (
            client.post(
                endpoint, headers=HEADERS, json={"prompt": PROMPT, "model": "other"}
            ).status_code
            == 422
        )
        generated = client.post(endpoint, headers=HEADERS, json={"prompt": PROMPT})
        assert generated.status_code == 201, generated.text
        assert calls == [
            {
                "model": "gpt-image-2.6-flare",
                "prompt": PROMPT,
                "quality": "low",
                "size": "1024x1024",
                "n": 1,
                "output_format": "jpeg",
            }
        ]
        resource = generated.json()["attachment"]
        provenance = {
            "model": "gpt-image-2.6-flare",
            "prompt": PROMPT,
            "provider": "openai",
        }
        assert resource["generation"] == provenance
        attachment_path = f"/v1/attachments/{resource['id']}"
        staged = client.get(attachment_path, headers=HEADERS, params={"staged": True})
        assert staged.status_code == 200 and staged.json()["generation"] == provenance
        content = client.get(f"{attachment_path}/content", headers=HEADERS)
        assert (
            content.content == base64.b64decode(JPEG64)
            and content.headers["content-type"] == "image/jpeg"
        )
        for path in (attachment_path, attachment_path + "/content"):
            assert client.get(path, headers=OTHER).status_code == 404
        ordinary = upload(
            client,
            upload_id="user-upload",
            name="Alcuin-image.jpg",
            content=content.content,
            media_type="image/jpeg",
        )
        assert ordinary.status_code == 201
        assert (
            client.get(f"/v1/attachments/{ordinary.json()['id']}", headers=HEADERS)
            .json()
            .get("generation")
            is None
        )

        thread = create_thread(client)
        run = client.post(
            f"/v1/threads/{thread['id']}/runs",
            headers=HEADERS,
            json={"input": "Inspect.", "attachment_ids": [resource["id"]]},
        )
        assert run.status_code == 202, run.text
        assert wait_for_terminal_run(client, run.json()["id"])["status"] == "completed"
        assert client.get(attachment_path, headers=HEADERS, params={"staged": True}).status_code == 409
        reopened = client.get(f"/v1/threads/{thread['id']}", headers=HEADERS)
        assert reopened.status_code == 200
        [user] = [msg for msg in reopened.json()["messages"] if msg["role"] == "user"]
        [image] = [part for part in user["parts"] if part["type"] == "attachment"]
        assert image["attachment_id"] == resource["id"]
        assert (
            client.get(
                f"/v1/attachments/{image['attachment_id']}", headers=HEADERS
            ).json()["generation"]
            == provenance
        )



def test_image_request_boundaries_before_dispatch():
    path = "/v1/media/images"
    with media_client() as (client, _):
        assert client.post(path, headers={"X-Alcuin-Workspace": "ws_missing"}, json={"prompt": PROMPT}).status_code == 404
        origin = "http://localhost:3000"
        session = client.post("/v1/embed/sessions", headers=HEADERS, json={"agent_id": "agt_starter", "origin": origin})
        assert session.status_code == 201
        embed = {"Authorization": f"Bearer {session.json()['token']}", "Origin": origin}
        assert client.post(path, headers=embed, json={"prompt": PROMPT}).status_code == 403
        for payload in ({"prompt": KEY}, {"prompt": KEY * 300}, {"prompt": PROMPT, "extra": KEY}, {"prompt": "   "}):
            res = client.post(path, headers=HEADERS, json=payload)
            assert res.status_code == 422 and KEY not in res.text
        res = client.post(path, headers=HEADERS, content=b"a" * 65537)
        assert res.status_code == 413


@pytest.mark.parametrize("override", [{}, {"openai_api_key": None}, {"openai_base_url": "https://third-party.test/v1"}])
def test_image_capability_matches_route(override):
    with media_client(**override) as (client, _):
        providers = {p["id"]: p for p in client.get("/v1/providers", headers=HEADERS).json()}
        for capability in ("image_generation", "realtime_voice"):
            assert providers["openai-compatible"][capability] is (not override)
            assert providers["deepseek"][capability] is False
        if override:
            assert client.post("/v1/media/images", headers=HEADERS, json={"prompt": PROMPT}).status_code == 503


def test_upstream_failures_do_not_echo_sensitive_content():
    outcomes = [
        httpx.Response(429, text=KEY), httpx.Response(200, json={"data": []}),
        httpx.Response(200, json={"data": [{"b64_json": "invalid!"}]}),
        httpx.Response(200, json={"data": [{"b64_json": "AAAA"}]}),
        httpx.Response(200, content=b"x" * 160000), httpx.ReadTimeout(KEY),
    ]

    def upstream(request):
        outcome = outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    with media_client(upstream, attachment_image_max_bytes=64 * 1024) as (client, _):
        for expected in [502] * 5 + [504]:
            result = client.post("/v1/media/images", headers=HEADERS, json={"prompt": PROMPT})
            assert result.status_code == expected
            assert KEY not in result.text and PROMPT not in result.text
        assert not outcomes
