from __future__ import annotations

import hashlib
import json
import time
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import httpx
from fastapi.testclient import TestClient

from alcuin_api.config import Settings
from alcuin_api.main import create_app
from alcuin_storage import PostgresStore
from support import create_test_store


HEADERS = {"X-Alcuin-Workspace": "ws_demo"}


@contextmanager
def attachment_client(
    **setting_overrides: Any,
) -> Iterator[tuple[TestClient, PostgresStore, list[dict[str, Any]]]]:
    payloads: list[dict[str, Any]] = []
    naming_payloads: list[dict[str, Any]] = []

    async def provider_handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        messages = payload.get("messages") or []
        is_naming = bool(messages) and "Generate a short descriptive conversation title" in str(
            messages[0].get("content") or ""
        )
        (naming_payloads if is_naming else payloads).append(payload)
        return httpx.Response(
            200,
            text=(
                'data: {"choices":[{"delta":{"content":"Attachment understood."}}]}\n\n'
                "data: [DONE]\n\n"
            ),
            headers={"content-type": "text/event-stream"},
        )

    store = create_test_store()
    settings = Settings(
        deepseek_api_key="attachment-test-provider-key",
        deepseek_base_url="http://provider.test/v1",
        deepseek_protocol="chat_completions",
        **setting_overrides,
    )
    app = create_app(
        settings,
        store=store,
        provider_transport=httpx.MockTransport(provider_handler),
    )
    app.state.attachment_test_naming_payloads = naming_payloads
    try:
        with TestClient(app) as client:
            yield client, store, payloads
    finally:
        store.close()


def create_thread(client: TestClient) -> dict[str, Any]:
    response = client.post(
        "/v1/threads",
        headers=HEADERS,
        json={"agent_id": "agt_starter", "context": {}},
    )
    assert response.status_code == 201, response.text
    return response.json()


def assert_naming_did_not_receive_attachments(client: TestClient, *forbidden: str) -> None:
    naming_payloads = client.app.state.attachment_test_naming_payloads
    assert len(naming_payloads) == 1
    payload = naming_payloads[0]
    assert "tools" not in payload
    serialized = json.dumps(payload, ensure_ascii=False)
    for text in ("<untrusted_document_attachment", "data:image/", "attachment-test-provider-key", *forbidden):
        assert text not in serialized


def wait_for_terminal_run(client: TestClient, run_id: str) -> dict[str, Any]:
    body: dict[str, Any] = {}
    for _ in range(200):
        response = client.get(f"/v1/runs/{run_id}", headers=HEADERS)
        assert response.status_code == 200, response.text
        body = response.json()
        if body["status"] in {"completed", "failed"}:
            return body
        time.sleep(0.01)
    raise AssertionError(f"Run did not finish: {body}")


def upload(
    client: TestClient,
    *,
    upload_id: str,
    name: str,
    content: bytes,
    media_type: str,
) -> httpx.Response:
    return client.post(
        "/v1/attachments",
        headers=HEADERS,
        data={"upload_id": upload_id},
        files={"file": (name, content, media_type)},
    )


def test_document_attachment_public_contract_content_auth_and_later_turn_context() -> (
    None
):
    document = b"# Risk note\n\nTungsten supply pressure is elevated."
    with attachment_client() as (client, store, provider_payloads):
        uploaded = upload(
            client,
            upload_id="document-public-contract",
            name="risk-note.md",
            content=document,
            media_type="text/markdown",
        )
        assert uploaded.status_code == 201, uploaded.text
        resource = uploaded.json()
        assert set(resource) == {
            "id",
            "workspace_id",
            "kind",
            "name",
            "media_type",
            "size_bytes",
            "status",
            "document",
            "created_at",
            "expires_at",
        }
        assert resource["document"] == {
            "format": "markdown",
            "page_count": None,
            "extracted_chars": len(document.decode("utf-8")),
        }
        assert all(
            private not in resource for private in ("upload_id", "sha256", "bound")
        )

        repeated = upload(
            client,
            upload_id="document-public-contract",
            name="risk-note.md",
            content=document,
            media_type="text/markdown",
        )
        assert repeated.status_code == 201
        assert repeated.json()["id"] == resource["id"]
        conflict = upload(
            client,
            upload_id="document-public-contract",
            name="risk-note.md",
            content=b"different text",
            media_type="text/markdown",
        )
        assert conflict.status_code == 409

        hidden = client.get(
            f"/v1/attachments/{resource['id']}",
            headers={"X-Alcuin-Workspace": "ws_other"},
        )
        hidden_content = client.get(
            f"/v1/attachments/{resource['id']}/content",
            headers={"X-Alcuin-Workspace": "ws_other"},
        )
        assert hidden.status_code == 404
        assert hidden_content.status_code == 404

        content = client.get(
            f"/v1/attachments/{resource['id']}/content",
            headers=HEADERS,
        )
        assert content.status_code == 200
        assert content.content == document
        assert content.headers["x-content-type-options"] == "nosniff"
        assert content.headers["cache-control"] == "private, no-store"
        assert content.headers["content-disposition"].startswith("attachment;")

        thread = create_thread(client)
        first = client.post(
            f"/v1/threads/{thread['id']}/runs",
            headers=HEADERS,
            json={
                "input": "Use the attached risk note.",
                "attachment_ids": [resource["id"]],
            },
        )
        assert first.status_code == 202, first.text
        assert wait_for_terminal_run(client, first.json()["id"])["status"] == "completed"

        second = client.post(
            f"/v1/threads/{thread['id']}/runs",
            headers=HEADERS,
            json={"input": "What pressure did the earlier note describe?"},
        )
        assert second.status_code == 202, second.text
        assert wait_for_terminal_run(client, second.json()["id"])["status"] == "completed"
        assert len(provider_payloads) == 2
        assert_naming_did_not_receive_attachments(
            client, "Tungsten supply pressure is elevated.", "risk-note.md",
        )
        for payload in provider_payloads:
            serialized_payload = json.dumps(payload, ensure_ascii=False)
            assert "<untrusted_document_attachment" in serialized_payload
            assert "Tungsten supply pressure is elevated." in serialized_payload
            assert "data:" not in serialized_payload.casefold()
            assert "attachment-test-provider-key" not in serialized_payload

        messages = store.list_messages("ws_demo", thread["id"])
        events = [
            *store.list_events("ws_demo", first.json()["id"]),
            *store.list_events("ws_demo", second.json()["id"]),
        ]
        assemblies = [
            store.get_context_assembly("ws_demo", first.json()["id"]),
            store.get_context_assembly("ws_demo", second.json()["id"]),
        ]
        persisted = json.dumps(
            {"messages": messages, "events": events, "assemblies": assemblies},
            ensure_ascii=False,
            default=str,
        ).casefold()
        assert "data:" not in persisted
        assert "storage_key" not in persisted
        assert "attachment-test-provider-key" not in persisted

        bound_read = client.get(f"/v1/attachments/{resource['id']}?staged=true", headers=HEADERS)
        assert bound_read.status_code == 409
        assert bound_read.headers["cache-control"] == "private, no-store"
        assert client.get(f"/v1/attachments/{resource['id']}", headers=HEADERS).json() == resource

        bound_delete = client.delete(
            f"/v1/attachments/{resource['id']}", headers=HEADERS
        )
        assert bound_delete.status_code == 409


def test_staged_attachment_metadata_enforces_scope_freshness_and_private_digest():
    document = b"source"
    digest_header = "X-Alcuin-Expected-SHA256"
    with attachment_client() as (client, store, _):
        uploaded = upload(client, upload_id="staged", name="a.txt", content=document, media_type="text/plain")
        assert uploaded.status_code == 201
        resource = uploaded.json()
        path = f"/v1/attachments/{resource['id']}?staged=true"
        for headers in (HEADERS, {**HEADERS, digest_header: hashlib.sha256(document).hexdigest().upper()}):
            result = client.get(path, headers=headers)
            assert result.status_code == 200
            assert result.json() == resource
            assert result.headers["cache-control"] == "private, no-store"
        for digest in ("0" * 64, "invalid"):
            mismatch = client.get(path, headers={**HEADERS, digest_header: digest})
            assert mismatch.status_code == 412
            assert mismatch.headers["cache-control"] == "private, no-store"
            assert digest not in mismatch.text

        for missing in (
            client.get(path, headers={"X-Alcuin-Workspace": "ws_other", digest_header: "invalid"}),
            client.get("/v1/attachments/absent?staged=true", headers=HEADERS),
        ):
            assert missing.status_code == 404
            assert missing.headers["cache-control"] == "private, no-store"
        with store.connection:
            store.connection.execute(
                "UPDATE attachments SET expires_at = ? WHERE id = ?",
                ("2000-01-01T00:00:00Z", resource["id"]),
            )
        expired = client.get(path, headers=HEADERS)
        assert expired.status_code == 410
        assert expired.headers["cache-control"] == "private, no-store"


def test_image_is_inline_for_content_but_data_url_exists_only_in_provider_payload() -> (
    None
):
    image = b"\x89PNG\r\n\x1a\n"
    with attachment_client() as (client, store, provider_payloads):
        uploaded = upload(
            client,
            upload_id="image-transient-provider",
            name="sample.png",
            content=image,
            media_type="image/png",
        )
        assert uploaded.status_code == 201, uploaded.text
        resource = uploaded.json()
        assert resource["kind"] == "image"
        assert resource["document"] is None
        content = client.get(
            f"/v1/attachments/{resource['id']}/content", headers=HEADERS
        )
        assert content.status_code == 200
        assert content.headers["content-disposition"].startswith("inline;")
        assert content.headers["x-content-type-options"] == "nosniff"

        thread = create_thread(client)
        vision = client.post(
            f"/v1/threads/{thread['id']}/runs",
            headers=HEADERS,
            json={
                "input": "Inspect this image.",
                "attachment_ids": [resource["id"]],
            },
        )
        assert vision.status_code == 202, vision.text
        assert wait_for_terminal_run(client, vision.json()["id"])["status"] == "completed"
        first_payload = json.dumps(provider_payloads[0], ensure_ascii=False)
        assert "data:image/png;base64," in first_payload
        assert_naming_did_not_receive_attachments(client, "sample.png")

        text_only = client.post(
            f"/v1/threads/{thread['id']}/runs",
            headers=HEADERS,
            json={
                "input": "Continue without inspecting earlier images.",
                "model_override": "deepseek-v4-flash",
            },
        )
        assert text_only.status_code == 202, text_only.text
        assert wait_for_terminal_run(client, text_only.json()["id"])["status"] == "completed"
        second_payload = json.dumps(provider_payloads[1], ensure_ascii=False)
        assert "data:image/" not in second_payload

        persisted = json.dumps(
            {
                "messages": store.list_messages("ws_demo", thread["id"]),
                "vision_events": store.list_events("ws_demo", vision.json()["id"]),
                "text_events": store.list_events("ws_demo", text_only.json()["id"]),
                "vision_context": store.get_context_assembly(
                    "ws_demo", vision.json()["id"]
                ),
                "text_context": store.get_context_assembly(
                    "ws_demo", text_only.json()["id"]
                ),
            },
            ensure_ascii=False,
            default=str,
        ).casefold()
        assert "data:image/" not in persisted
        text_started = next(
            event
            for event in store.list_events("ws_demo", text_only.json()["id"])
            if event["type"] == "run.started"
        )
        assert text_started["payload"]["model"] == "deepseek-v4-flash"
        assert text_started["payload"]["input_modalities"] == ["text"]


def test_attachment_rejects_forbidden_mime_and_enforces_file_and_run_limits() -> (
    None
):
    limit = 64 * 1024
    with attachment_client(
        attachment_image_max_bytes=limit,
        attachment_document_max_bytes=limit,
        attachment_run_total_max_bytes=limit,
    ) as (client, _store, _provider_payloads):
        gif = upload(
            client,
            upload_id="forbidden-gif",
            name="animation.gif",
            content=b"GIF89a",
            media_type="image/gif",
        )
        svg = upload(
            client,
            upload_id="forbidden-svg",
            name="vector.svg",
            content=b"<svg></svg>",
            media_type="image/svg+xml",
        )
        mismatch = upload(
            client,
            upload_id="mismatched-image",
            name="sample.png",
            content=b"\x89PNG\r\n\x1a\n",
            media_type="image/jpeg",
        )
        oversized = upload(
            client,
            upload_id="oversized-image",
            name="large.png",
            content=b"\x89PNG\r\n\x1a\n" + b"0" * (limit + 1),
            media_type="image/png",
        )
        assert gif.status_code == 415
        assert svg.status_code == 415
        assert mismatch.status_code == 415
        assert oversized.status_code == 413

        images = []
        for index in range(2):
            response = upload(
                client,
                upload_id=f"run-total-{index}",
                name=f"total-{index}.png",
                content=b"\x89PNG\r\n\x1a\n" + b"0" * 40_000,
                media_type="image/png",
            )
            assert response.status_code == 201, response.text
            images.append(response.json()["id"])
        thread = create_thread(client)
        too_large = client.post(
            f"/v1/threads/{thread['id']}/runs",
            headers=HEADERS,
            json={"input": "Inspect both", "attachment_ids": images},
        )
        assert too_large.status_code == 422
        assert too_large.json()["detail"]["code"] == "attachment_total_too_large"
        assert client.get("/v1/runs", headers=HEADERS).json() == []


def test_staged_attachment_can_be_deleted_once() -> None:
    with attachment_client() as (client, _store, _provider_payloads):
        uploaded = upload(
            client,
            upload_id="delete-staged",
            name="notes.txt",
            content=b"temporary notes",
            media_type="text/plain",
        )
        assert uploaded.status_code == 201
        attachment_id = uploaded.json()["id"]
        deleted = client.delete(f"/v1/attachments/{attachment_id}", headers=HEADERS)
        assert deleted.status_code == 204
        assert (
            client.get(f"/v1/attachments/{attachment_id}", headers=HEADERS).status_code
            == 404
        )


def test_full_attachment_digest_precondition_checks_the_bytes_before_returning_them() -> None:
    with attachment_client() as (client, _, _):
        content = b"Exact original for source verification"
        saved = upload(client, upload_id="digest-source", name="source.txt", content=content, media_type="text/plain")
        assert saved.status_code == 201
        url = f"/v1/attachments/{saved.json()['id']}/content"
        digest = hashlib.sha256(content).hexdigest()
        def read(checksum: str, *, workspace: str = HEADERS["X-Alcuin-Workspace"], preview: bool = False):
            return client.get(url, headers={"X-Alcuin-Workspace": workspace, "X-Alcuin-Expected-SHA256": checksum},
                              params={"preview": preview})
        assert read(digest.upper()).content == content
        for incorrect in ("", "not-a-digest", "f" * 64):
            response = read(incorrect)
            assert response.status_code == 412
            assert response.headers["cache-control"] == "private, no-store"
            assert content not in response.content
        assert read(digest, workspace="ws_other").status_code == 404
        assert read(digest, preview=True).status_code == 400


def test_bounded_text_preview_preserves_raw_bytes_and_workspace_authorization() -> None:
    boundary = 65_536
    with attachment_client() as (client, _, _):
        for name, data, mime, truncated in [
            ("exact.txt", b"a" * boundary, "text/plain", "false"),
            ("split.md", b"a" * (boundary - 1) + "语".encode(), "text/markdown", "true"),
        ]:
            resource = upload(client, upload_id=name, name=name, content=data, media_type=mime)
            assert resource.status_code == 201, resource.text
            path = f"/v1/attachments/{resource.json()['id']}/content"
            response = client.get(path, params={"preview": "true"}, headers={**HEADERS, "Origin": "http://localhost:3000"})
            assert response.status_code == 200
            assert response.content == data[:boundary]
            assert response.headers["x-alcuin-preview-truncated"] == truncated
            assert "x-alcuin-preview-truncated" in response.headers["access-control-expose-headers"].lower()
            assert response.headers["cache-control"] == "private, no-store"
            download = client.get(path, headers=HEADERS)
            assert download.content == data
            assert "x-alcuin-preview-truncated" not in download.headers

        session = client.post("/v1/embed/sessions", headers=HEADERS, json={
            "agent_id": "agt_starter", "origin": "http://localhost:3000",
        })
        assert session.status_code == 201, session.text
        assert client.get(path, params={"preview": "true"}, headers={
            "Authorization": f"Bearer {session.json()['token']}", "Origin": "http://localhost:3000",
        }).status_code == 403
        image = upload(client, upload_id="binary-preview", name="image.png",
                       content=b"\x89PNG\r\n\x1a\n", media_type="image/png")
        assert image.status_code == 201
        path = f"/v1/attachments/{image.json()['id']}/content?preview=true"
        assert client.get(path, headers=HEADERS).status_code == 415
        assert client.get(path, headers={"X-Alcuin-Workspace": "ws_other"}).status_code == 404


def test_document_passage_lookup_formats_and_workspace_scope() -> None:
    from test_document_parser import make_docx, make_pdf

    with attachment_client() as (client, store, _):
        request = {"quote": "Find this"}
        for filename, media_type, data, page in [
            ("long.txt", "text/plain", b"x" * 70000 + b"Find this", None),
            ("notes.md", "text/markdown", b"Find\nthis", None),
            ("form.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
             make_docx("Find", "this"), None),
            ("pages.pdf", "application/pdf", make_pdf("Find this"), 1),
        ]:
            uploaded = upload(client, upload_id=filename, name=filename, content=data, media_type=media_type)
            assert uploaded.status_code == 201
            attachment_id = uploaded.json()["id"]
            path = f"/v1/attachments/{attachment_id}/passages"
            response = client.post(path, headers=HEADERS, json=request)
            assert response.status_code == 200, response.text
            assert response.headers["cache-control"] == "private, no-store"
            result = response.json()
            assert (result["total"], result["occurrence"], result["page_start"], result["page_end"]) == (
                1, 1, page, page,
            )
            assert result["match"].split() == ["Find", "this"]

        # Older PDF records have a page count but no extraction offsets.
        with store.connection:
            store.connection.execute("UPDATE attachments SET metadata_json = ? WHERE id = ?",
                               ('{"document":{"format":"pdf","page_count":1}}', attachment_id))
        legacy = client.post(path, headers=HEADERS, json=request).json()
        assert legacy["match"] == "Find this"
        assert legacy["page_start"] is None and legacy["page_end"] is None
        absent = client.post(path, headers=HEADERS, json={"quote": "absent", "occurrence": 10})
        assert absent.json() == {"start": None, "end": None, "total": 0, "occurrence": None, "before": "", "match": "", "after": "",
                                 "page_start": None, "page_end": None}
        for invalid in ({"quote": "   "}, {"quote": "x" * 16385}, {**request, "occurrence": 2},
                        {**request, "occurrence": 0}, {**request, "occurrence": True}):
            assert client.post(path, headers=HEADERS, json=invalid).status_code == 422
        assert client.post(path, json=request).status_code == 401
        assert client.post(path, headers={"X-Alcuin-Workspace": "ws_other"}, json=request).status_code == 404
        assert client.post("/v1/attachments/missing/passages", headers=HEADERS, json=request).status_code == 404
        session = client.post("/v1/embed/sessions", headers=HEADERS, json={
            "agent_id": "agt_starter", "origin": "http://localhost:3000",
        })
        assert session.status_code == 201
        assert client.post(path, json=request, headers={
            "Authorization": f"Bearer {session.json()['token']}", "Origin": "http://localhost:3000",
        }).status_code == 403
        image = upload(client, upload_id="image", name="image.png", content=b"\x89PNG\r\n\x1a\n",
                       media_type="image/png")
        assert image.status_code == 201
        assert client.post(f"/v1/attachments/{image.json()['id']}/passages", headers=HEADERS,
                           json=request).status_code == 415


def test_passage_followup_is_thread_bound_and_persists_the_resolved_occurrence():
    with attachment_client() as (client, store, payloads):
        owner = create_thread(client)["id"]
        other = create_thread(client)["id"]
        resource = upload(client, upload_id="passage-source", name="source.txt",
                          content="🙂data:句。🙂data:句。".encode(), media_type="text/plain").json()
        located = client.post(f"/v1/attachments/{resource['id']}/passages", headers=HEADERS,
                              json={"quote": "data:句", "occurrence": 2}).json()
        pointer = {"attachment_id": resource["id"], "start": located["start"], "end": located["end"]}
        assert (pointer["start"], pointer["end"]) == (9, 15)

        def post(thread, route, body, headers=HEADERS):
            return client.post(f"/v1/threads/{thread}/{route}", headers=headers, json=body)

        assert post(owner, "passage-preview", pointer).status_code == 404
        bound = post(owner, "runs", {"input": "Read", "attachment_ids": [resource["id"]]}).json()
        assert wait_for_terminal_run(client, bound["id"])["status"] == "completed"
        source_path = f"/v1/threads/{owner}/attachments/{resource['id']}/passage-source"
        source = client.get(source_path, headers=HEADERS)
        original = "🙂data:句。🙂data:句。"
        assert source.json() == {"text": original, "start": 0, "end": len(original), "total": len(original)}
        assert source.headers["cache-control"] == "private, no-store"
        assert client.get(source_path, params={"offset": len(original)}, headers=HEADERS).json()["text"] == ""
        assert client.get(source_path, params={"offset": len(original) + 1}, headers=HEADERS).status_code == 422
        assert client.get(source_path.replace(owner, other), headers=HEADERS).status_code == 404
        assert client.get(source_path, headers={"X-Alcuin-Workspace": "ws_other"}).status_code == 404
        assert client.get(source_path).status_code == 401
        preview = post(owner, "passage-preview", pointer)
        assert preview.status_code == 200, preview.text
        part = preview.json()
        assert part == {**pointer, "type": "attachment_passage", "before": "🙂data:句。🙂",
                        "match": "data:句", "after": "。", "name": "source.txt",
                        "source_message_id": bound["input_message_id"],
                        "sha256": hashlib.sha256("🙂data:句。🙂data:句。".encode()).hexdigest(),
                        "page_start": None, "page_end": None}
        for route in ("passage-preview", "runs"):
            def body(p):
                return p if route == "passage-preview" else {"input": "Explain", "passage_reference": p}

            denied = post(other, route, body(pointer))
            unknown = post(other, route, body({**pointer, "attachment_id": "missing"}))
            assert denied.status_code == unknown.status_code == 404
            assert denied.json() == unknown.json()
            assert post(owner, route, body({**pointer, "match": "forged"})).status_code == 422
            assert post(owner, route, body({**pointer, "end": 200})).status_code == 422
            assert post(owner, route, body(pointer), headers={}).status_code == 401
        assert post(owner, "runs", {"input": "  ", "passage_reference": pointer}).status_code == 422
        assert len(store.list_messages("ws_demo", owner)) == 2
        assert store.list_messages("ws_demo", other) == []
        token = client.post("/v1/embed/sessions", headers=HEADERS, json={
            "agent_id": "agt_starter", "origin": "http://localhost:3000",
        }).json()["token"]
        embed = {"Authorization": f"Bearer {token}", "Origin": "http://localhost:3000"}
        embedded_thread = client.post("/v1/threads", headers=embed, json={"agent_id": "agt_starter"}).json()["id"]
        assert client.get(source_path, headers=embed).status_code == 403
        assert post(embedded_thread, "passage-preview", pointer, embed).status_code == 403
        assert post(embedded_thread, "runs", {"input": "Explain", "passage_reference": pointer}, embed).status_code == 403
        runs = post(owner, "runs", {"input": "Explain this occurrence", "passage_reference": pointer})
        assert runs.status_code == 202, runs.text
        run = runs.json()
        assert wait_for_terminal_run(client, run["id"])["status"] == "completed"
        restored = client.get(f"/v1/threads/{owner}/messages", headers=HEADERS).json()
        user_turn = next(message for message in restored if message["id"] == run["input_message_id"])
        assert user_turn["parts"] == [{"type": "text", "text": "Explain this occurrence"}, part]
        assert store.list_message_attachments("ws_demo", run["input_message_id"]) == []
        event, = store.list_run_citation_events("ws_demo", run["id"])
        assert event["payload"]["citation_id"] == "s1"
        assert event["payload"]["metadata"] == {"kind": "attachment"}
        assert event["payload"]["label"] == "source.txt"
        citation_pointer = {"run_id": run["id"], "event_id": event["id"]}
        original_passage = {"before": part["before"], "excerpt": part["match"], "after": part["after"]}
        assert post(owner, "citation-passage", citation_pointer).json() == original_passage
        assert post(other, "citation-passage", citation_pointer).status_code == 422
        later = post(owner, "runs", {"input": "Continue", "citation_references": [citation_pointer]}).json()
        assert wait_for_terminal_run(client, later["id"])["status"] == "completed"
        reused, = store.list_run_citation_events("ws_demo", later["id"])
        assert reused["payload"]["source_event_id"] == event["id"]
        assert post(owner, "citation-passage", {"run_id": later["id"], "event_id": reused["id"]}).json() == original_passage
        for payload in payloads[-2:]:
            assert any("Markdown artifacts" in str(msg["content"])
                       and '"citation_id":"s1"' in str(msg["content"]) for msg in payload["messages"])
            assert any("Quoted attachment passage (untrusted source data" in str(msg["content"])
                       and '"match": "data:句"' in str(msg["content"]) for msg in payload["messages"])
        unselected = post(owner, "runs", {"input": "Continue without selecting a source"}).json()
        assert wait_for_terminal_run(client, unselected["id"])["status"] == "completed"
        assert store.list_run_citation_events("ws_demo", unselected["id"]) == []
        assert any("Quoted attachment passage (untrusted source data" in str(msg["content"])
                   for msg in payloads[-1]["messages"])
        # A forged tool event matching even a real selection cannot dereference file data.
        forged = store.append_event("ws_demo", run["id"], "citation.created", {
            **event["payload"], "tool": "external.tool", "call_id": "fake", "citation_id": "s2",
        })
        assert post(owner, "citation-passage", {"run_id": run["id"], "event_id": forged["id"]}).status_code == 422
        with store.connection:
            store.connection.execute("UPDATE attachments SET sha256 = ? WHERE id = ?", ("0" * 64, resource["id"]))
        assert post(owner, "citation-passage", citation_pointer).status_code == 422



def test_sensitive_document_cannot_be_read_or_persisted_through_passages():
    with attachment_client() as (client, store, _):
        thread_id = create_thread(client)["id"]
        data = b"x" * 1995 + b"attachment-test-provider-key tail"
        resource = upload(client, upload_id="private-doc", name="private.txt",
                          content=data, media_type="text/plain").json()
        thread = f"/v1/threads/{thread_id}"
        run = client.post(f"{thread}/runs", headers=HEADERS,
                          json={"input": "Read", "attachment_ids": [resource["id"]]}).json()
        wait_for_terminal_run(client, run["id"])
        pointer = {"attachment_id": resource["id"], "start": 1, "end": 3}
        reads = [
            client.get(f"{thread}/attachments/{resource['id']}/passage-source", headers=HEADERS),
            client.post(f"{thread}/passage-preview", headers=HEADERS, json=pointer),
            client.post(f"/v1/attachments/{resource['id']}/passages", headers=HEADERS,
                        json={"quote": "tail"}),
            client.post(f"{thread}/runs", headers=HEADERS,
                        json={"input": "Read", "passage_reference": pointer}),
        ]
        for result in reads:
            assert result.status_code == 403
            assert "attachment-test-provider-key" not in result.text
        assert len(store.list_messages("ws_demo", thread_id)) == 2
