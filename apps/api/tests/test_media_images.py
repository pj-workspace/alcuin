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


@pytest.mark.parametrize(("extension", "mime", "encoded"), [
    ("jpg", "image/jpeg", JPEG64),
    ("png", "image/png", "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAD0lEQVR4nGNgYPgLRmAKABfGA/UJtwtdAAAAAElFTkSuQmCC"),
    ("webp", "image/webp", "UklGRjgAAABXRUJQVlA4ICwAAACQAQCdASoCAAIAAgA0JaACdLoAA5gA/vmTb/+QH/+QH/+QH/8gP+IXeyAwAA=="),
], ids=["jpeg", "png", "webp"])
def test_edit_sent_image_dispatches_once_and_preserves_original(extension, mime, encoded):
    import hashlib
    from email import policy
    from email.parser import BytesParser

    original_name = f"original.{extension}"
    source_bytes = base64.b64decode(encoded)
    prompt = "把杯子变成红色"
    attempts = []

    def upstream(request):
        if request.url.host == "provider.test":
            return httpx.Response(200, headers={"content-type": "text/event-stream"},
                                  text='data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n')
        assert str(request.url) == "https://api.openai.com/v1/images/edits"
        assert request.headers["Authorization"] == f"Bearer {KEY}"
        envelope = f"Content-Type: {request.headers['content-type']}\r\n\r\n".encode()
        parts = list(BytesParser(policy=policy.default).parsebytes(envelope + request.content).iter_parts())
        fields = {p.get_param("name", header="content-disposition"): p.get_payload(decode=True) for p in parts}
        assert len(parts) == 7
        assert fields == {"image": source_bytes, "prompt": prompt.encode(), "model": b"gpt-image-2.6-flare",
                          "size": b"auto", "quality": b"low", "n": b"1", "output_format": b"jpeg"}
        [file_part] = [p for p in parts if p.get_filename()]
        assert file_part.get_content_type() == mime
        assert original_name.encode() not in request.content
        attempts.append(request.url.path)
        if len(attempts) == 1:
            return httpx.Response(502, text=KEY)
        return httpx.Response(200, json={"data": [{"b64_json": JPEG64}]})

    with media_client(upstream) as (client, store):
        source = upload(client, upload_id="edit-source", name=original_name, content=source_bytes, media_type=mime)
        doc = upload(client, upload_id="document", name="notes.txt", content=b"notes", media_type="text/plain")
        assert source.status_code == doc.status_code == 201
        aid, did = source.json()["id"], doc.json()["id"]
        tid = create_thread(client)["id"]
        path = f"/v1/threads/{tid}/attachments/{aid}/image-edits"
        payload = {"prompt": prompt}
        assert client.post(path, headers=HEADERS, json=payload).status_code == 404
        run = client.post(f"/v1/threads/{tid}/runs", headers=HEADERS,
                          json={"input": "Inspect.", "attachment_ids": [aid, did]})
        assert run.status_code == 202, run.text
        assert wait_for_terminal_run(client, run.json()["id"])["status"] == "completed"
        thread_path = f"/v1/threads/{tid}"
        before = client.get(thread_path, headers=HEADERS).json()["messages"]
        assert client.post(path.replace(tid, create_thread(client)["id"]), headers=HEADERS, json=payload).status_code == 404
        assert client.post(path.replace(aid, "invalid"), headers=HEADERS, json=payload).status_code == 404
        assert client.post(path, headers=OTHER, json=payload).status_code == 404
        assert client.post(path.replace(aid, did), headers=HEADERS, json=payload).status_code == 415
        origin = "http://localhost:3000"
        session = client.post("/v1/embed/sessions", headers=HEADERS, json={"agent_id": "agt_starter", "origin": origin})
        embed = {"Authorization": f"Bearer {session.json()['token']}", "Origin": origin}
        assert client.post(path, headers=embed, json=payload).status_code == 403
        for extra in ({"url": "https://invalid.test/"}, {"image": "bytes"}, {"path": "local.jpg"}, {"prompt": KEY}):
            rejected = client.post(path, headers=HEADERS, json=payload | extra)
            assert rejected.status_code == 422 and KEY not in rejected.text
        assert not attempts
        failed = client.post(path, headers=HEADERS, json=payload)
        assert failed.status_code == 502 and KEY not in failed.text and len(attempts) == 1
        result = client.post(path, headers=HEADERS, json=payload)
        assert result.status_code == 201, result.text
        assert result.headers["Cache-Control"] == "private, no-store"
        edited = result.json()["attachment"]
        assert edited["name"].startswith("original-edit-") and edited["name"].endswith(".jpg")
        assert edited["id"] != aid
        assert edited["generation"]["source"] == {
            "thread_id": tid, "attachment_id": aid, "name": original_name,
            "sha256": hashlib.sha256(source_bytes).hexdigest(),
        }
        staged_path = f"/v1/attachments/{edited['id']}"
        assert client.get(staged_path, params={"staged": True}, headers=HEADERS).json() == edited
        assert client.get(thread_path, headers=HEADERS).json()["messages"] == before
        assert client.get(f"/v1/attachments/{aid}/content", headers=HEADERS).content == source_bytes
        assert len(attempts) == 2

        with store.connection:
            store.connection.execute(
                "UPDATE attachment_blobs SET content = ? WHERE workspace_id = ? AND attachment_id = ?",
                (source_bytes + b"changed", "ws_demo", aid),
            )
        corrupted = client.post(path, headers=HEADERS, json=payload)
        assert corrupted.status_code == 409
        assert len(attempts) == 2
