"""Studio media contracts with PostgreSQL and strictly in-process provider transports."""

import base64
import io
import json
import wave
from contextlib import contextmanager

import httpx
import pytest
from fastapi.testclient import TestClient

from alcuin_api import media_routes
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


def recording():
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", ""))
        wav.writeframes(bytes(320))
    return {"file": ("sample.wav", buffer.getvalue(), "audio/wav")}


def unexpected(*args, **kwargs):
    pytest.fail("Unexpected upstream request")


@pytest.fixture(autouse=True)
def block_real_speech(monkeypatch):
    monkeypatch.setattr(media_routes, "synthesize_speech", unexpected)


@contextmanager
def media_client(handler=unexpected, **overrides):
    store = create_test_store()
    settings = Settings(
        **{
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


def test_only_uploaded_recording_is_transcribed():
    calls = []

    def upstream(request):
        calls.append(request.url.path)
        assert request.url.host == "api.openai.com"
        assert request.headers["Authorization"] == f"Bearer {KEY}"
        assert (
            b"gpt-transcribe" in request.content
            and recording()["file"][1] in request.content
        )
        return httpx.Response(200, json={"text": "你好"})

    with media_client(upstream) as (client, _):
        path = "/v1/media/transcriptions"
        assert (
            client.post(
                path, headers=HEADERS, json={"url": "https://example.org/file"}
            ).status_code
            == 422
        )
        result = client.post(path, headers=HEADERS, files=recording())
        assert result.status_code == 200 and result.json() == {
            "text": "你好",
            "model": "gpt-transcribe",
        }
        assert calls == ["/v1/audio/transcriptions"]


def test_speech_uses_only_saved_final_assistant_text(monkeypatch):
    spoken = []
    audio_bytes = recording()["file"][1]

    async def speak(provider, text):
        assert provider.is_official_openai
        spoken.append(text)
        return audio_bytes, "audio/wav"

    monkeypatch.setattr(media_routes, "synthesize_speech", speak)
    with media_client() as (client, store):
        thread = create_thread(client)
        run = store.create_run(
            "ws_demo", thread["id"], thread["agent_version_id"], "User words"
        )
        path = f"/v1/runs/{run['id']}/speech"
        assert client.post(path, headers=HEADERS).status_code == 409
        store.complete_run_with_assistant_message(
            "ws_demo",
            run["id"],
            [{"type": "text", "text": "已完成。"}, {"type": "text", "text": "\nDone."}],
            estimated_tokens=5,
        )
        assert client.post(path, headers=OTHER).status_code == 404
        result = client.post(path, headers=HEADERS)
        assert result.status_code == 200
        assert (
            result.content == audio_bytes
            and result.headers["content-type"] == "audio/wav"
        )
        assert result.headers["cache-control"] == "no-store"
        assert result.headers["x-alcuin-model"] == "gpt-realtime-2.1-mini"
        failed = store.create_run(
            "ws_demo", thread["id"], thread["agent_version_id"], "Failed run"
        )
        store.finalize_run_with_assistant_message(
            "ws_demo",
            failed["id"],
            "failed",
            [{"type": "text", "text": "Partial answer"}],
            estimated_tokens=2,
        )
        assert (
            client.post(f"/v1/runs/{failed['id']}/speech", headers=HEADERS).status_code
            == 409
        )
        assert spoken == ["已完成。\nDone."]


def test_speech_sections_keep_sentence_boundaries_and_request_next_explicitly(monkeypatch):
    spoken = []

    async def speak(provider, text):
        spoken.append(text)
        return b"mock-wave", "audio/wav"

    monkeypatch.setattr(media_routes, "synthesize_speech", speak)
    first = "🎧" * 1580 + "。"
    second = "下一段。" * 140
    with media_client() as (client, store):
        thread = create_thread(client)
        run = store.create_run("ws_demo", thread["id"], thread["agent_version_id"], "Read the report")
        text = first + " " + second
        store.complete_run_with_assistant_message("ws_demo", run["id"], [{"type": "text", "text": text}], estimated_tokens=2500)
        path = f"/v1/runs/{run['id']}/speech"
        response = client.post(path, headers=HEADERS)
        assert response.status_code == 200
        cursor = int(response.headers["X-Alcuin-Speech-Next"])
        assert cursor < len(text) and text[cursor-1] == "。"
        assert spoken == [text[:cursor]]
        response = client.post(path, params={"start": cursor}, headers=HEADERS)
        assert response.status_code == 200 and "X-Alcuin-Speech-Next" not in response.headers
        assert spoken[1] == text[cursor:].strip()
        assert client.post(path, params={"start": len(text) + 1}, headers=HEADERS).status_code == 422
        assert len(spoken) == 2


def media_actions(client, headers):
    return [
        client.post("/v1/media/transcriptions", headers=headers, files=recording()),
        client.post("/v1/media/images", headers=headers, json={"prompt": PROMPT}),
        client.post("/v1/runs/run_unknown/speech", headers=headers),
    ]


def test_workspace_and_embed_media_boundaries():
    with media_client() as (client, _):
        unknown = {"X-Alcuin-Workspace": "ws_missing"}
        assert [r.status_code for r in media_actions(client, unknown)] == [404] * 3
        origin = "http://localhost:3000"
        session = client.post(
            "/v1/embed/sessions",
            headers=HEADERS,
            json={"agent_id": "agt_starter", "origin": origin},
        )
        assert session.status_code == 201
        embed = {"Authorization": f"Bearer {session.json()['token']}", "Origin": origin}
        assert [r.status_code for r in media_actions(client, embed)] == [403] * 3


@pytest.mark.parametrize(
    "override",
    [{"openai_api_key": None}, {"openai_base_url": "https://third-party.test/v1"}],
)
def test_unconfigured_and_third_party_providers_never_dispatch(override):
    with media_client(**override) as (client, _):
        assert [r.status_code for r in media_actions(client, HEADERS)] == [503] * 3


def test_upstream_errors_do_not_expose_provider_response_or_key():
    replies = [
        httpx.Response(429, json={"error": "sensitive-upstream-detail"}),
        httpx.Response(200, json={"data": [{"b64_json": "unusable!"}]}),
        httpx.Response(403, text="sensitive-upstream-detail"),
    ]
    with media_client(lambda request: replies.pop(0)) as (client, _):
        responses = [
            client.post("/v1/media/images", headers=HEADERS, json={"prompt": PROMPT}),
            client.post("/v1/media/images", headers=HEADERS, json={"prompt": PROMPT}),
            client.post("/v1/media/transcriptions", headers=HEADERS, files=recording()),
        ]
        for response in responses:
            assert response.status_code == 502
            assert (
                KEY not in response.text
                and "sensitive-upstream-detail" not in response.text
            )
        assert not replies
