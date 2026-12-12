from io import BytesIO
import time
from urllib.parse import unquote

import pytest
from alcuin_api.reply_downloads import reply_title
from alcuin_api.security import issue_embed_token
from alcuin_core.contracts import EmbedClaims
from docx import Document


@pytest.mark.parametrize("body", [
    "text\n# Not the title", "```\n# Example\n```", "# [caption](secret://id)", "# [[cite:x]]",
    "# path/elsewhere", "# Inject\rX-Test", "# look\u202eevil", "# " + "长" * 100,
])
def test_unsafe_or_non_heading_uses_localized_title(body):
    assert reply_title(body, "zh") == "Alcuin 回复"
    assert reply_title(body, "en") == "Alcuin reply"


def test_saved_reply_preserves_task_text_and_quote_offsets_beyond_summary():
    from test_api import make_client

    with make_client() as client:
        store = client.app.state.store
        workspace = "ws_demo"
        headers = {"X-Alcuin-Workspace": workspace}
        thread = store.create_thread(workspace, "agt_starter", "Task", {})
        run = store.create_run_with_messages(
            workspace, thread["id"], thread["agent_version_id"], "",
            [{"type": "task_instruction", "task_id": "task", "step_id": "step", "text": "private"}], 2,
        )
        path = f"/v1/threads/{thread['id']}/runs/{run['id']}/reply"
        assert client.get(path, headers=headers).status_code == 409
        prefix = "  # 标题\n\n" + "段" * 4000 + "🌍"
        tail = "**末段**  \n"
        message = store.finalize_run_with_assistant_message(workspace, run["id"], "completed", [
            {"type": "text", "text": prefix},
            {"type": "attachment", "name": "private attachment"},
            {"type": "text", "text": tail},
        ], estimated_tokens=2000)
        response = client.get(path, headers=headers)
        assert response.status_code == 200
        assert "no-store" in response.headers["Cache-Control"]
        assert response.json() == {
            "thread_id": thread["id"], "run_id": run["id"], "message_id": message["id"], "text": prefix + tail,
        }
        preview = client.post("/v1/search/messages/preview", headers=headers, json={
            "thread_id": thread["id"], "run_id": run["id"], "role": "assistant",
            "start": len(prefix), "end": len(prefix + tail),
        })
        assert preview.status_code == 200
        assert preview.json()["excerpt"] == tail


def test_saved_reply_with_configured_secret_across_text_parts_is_unavailable():
    from test_api import make_client

    with make_client() as client:
        store = client.app.state.store
        workspace = "ws_demo"
        thread = store.create_thread(workspace, "agt_starter", "Conversation", {})
        run = store.create_run(workspace, thread["id"], thread["agent_version_id"], "private")
        store.finalize_run_with_assistant_message(workspace, run["id"], "completed", [
            {"type": "text", "text": "private test-provider-"}, {"type": "text", "text": "key"},
        ], estimated_tokens=4)
        path = f"/v1/threads/{thread['id']}/runs/{run['id']}/reply"
        response = client.get(path, headers={"X-Alcuin-Workspace": workspace})
        assert response.status_code == 404
        assert "test-provider-key" not in response.text


def test_reply_downloads_use_saved_text_and_current_run_sources():
    from test_api import make_client

    with make_client() as client:
        store = client.app.state.store
        workspace = "ws_demo"
        thread = store.create_thread(workspace, "agt_starter", "private thread title", {})
        other = store.create_thread(workspace, "agt_starter", "Other", {})
        run = store.create_run(workspace, thread["id"], thread["agent_version_id"], "private user request")
        run_id = run["id"]
        path = f"/v1/threads/{thread['id']}/runs/{run_id}/reply/download"
        headers = {"X-Alcuin-Workspace": workspace, "Origin": "http://localhost:3000"}
        assert client.get(path, headers=headers).status_code == 409
        store.append_event(workspace, run_id, "reasoning.delta", {"delta": "private reasoning"})
        for identifier in ("unused", "used"):
            store.append_event(workspace, run_id, "citation.created", {
                "citation_id": identifier, "title": f"{identifier} source", "url": f"https://example.org/{identifier}",
            })
        store.append_event(workspace, run_id, "citation.created", {
            "citation_id": "prior", "title": "Earlier conversation", "locator": "conversation://private",
            "metadata": {"kind": "conversation_message", "role": "user"}, "snippet": "private earlier message",
        })
        store.append_event(workspace, run_id, "citation.created", {
            "citation_id": "answer", "label": "private question", "locator": "answer://private/run/input",
            "metadata": {"kind": "human_answer"}, "snippet": "private clarification",
        })
        store.append_event(workspace, run_id, "citation.created", {
            "citation_id": "quoted", "source": "answer_quote", "label": "private quote title",
            "locator": "conversation://answer-quote/private/run/input", "metadata": {"kind": "answer_quote"},
            "snippet": "private selection",
        })
        store.finalize_run_with_assistant_message(workspace, run_id, "completed", [
            {"type": "text", "text": "# 报告，第一版！\n\nEvidence "},
            {"type": "text", "text": "[[cite:used]] and [[cite:prior]] and [[cite:answer]] with [[cite:quoted]]. Code `[[cite:unused]]`."},
            {"type": "attachment", "name": "private attachment"},
        ], estimated_tokens=12)
        for extension in ("md", "docx"):
            response = client.get(path, params={"format": extension, "locale": "zh"}, headers=headers)
            assert response.status_code == 200
            assert unquote(response.headers["Content-Disposition"]).endswith(f"''报告，第一版！.{extension}")
            assert "content-disposition" in response.headers["access-control-expose-headers"].lower()
            body = response.text if extension == "md" else "\n".join(p.text for p in Document(BytesIO(response.content)).paragraphs)
            assert "Evidence" in body and "used source" in body and "[[cite:unused]]" in body
            assert "Earlier conversation" in body and "[4] 已确认的回答" in body
            assert "[5] 回答时引用的 AI 回复" in body and "conversation://" not in body
            assert "unused source" not in body and "private" not in body
        now = int(time.time())
        token = issue_embed_token(EmbedClaims(
            workspace_id=workspace, agent_id="agt_starter", agent_version_id=thread["agent_version_id"],
            origin=headers["Origin"], allowed_actions=["thread:create"], issued_at=now, expires_at=now + 60,
        ))
        for endpoint in (path, path.removesuffix("/download")):
            assert client.get(endpoint.replace(thread["id"], other["id"]), headers=headers).status_code == 404
            assert client.get(endpoint, headers={"X-Alcuin-Workspace": "ws_other"}).status_code == 404
            assert client.get(endpoint, headers={"Origin": headers["Origin"], "Authorization": f"Bearer {token}"}).status_code == 403


def test_partial_reply_download_requires_persisted_visible_output():
    from test_api import make_client

    with make_client() as client:
        store = client.app.state.store
        workspace = "ws_demo"
        thread = store.create_thread(workspace, "agt_starter", "Conversation", {})
        headers = {"X-Alcuin-Workspace": workspace}
        for status in ("cancelled", "failed", "completed"):
            run = store.create_run(workspace, thread["id"], thread["agent_version_id"], "private")
            path = f"/v1/threads/{thread['id']}/runs/{run['id']}/reply/download"
            store.append_event(workspace, run["id"], "output.delta", {"delta": "transient"})
            store.set_run_status(workspace, run["id"], status)
            assert client.get(path, headers=headers).status_code == 409
            assert client.get(path.removesuffix("/download"), headers=headers).status_code == 409
            content = "  " if status == "completed" else "Saved partial"
            store.finalize_assistant_message(workspace, run["id"], status, content, 2)
            assert client.get(path.removesuffix("/download"), headers=headers).status_code == 409
            for extension in ("md", "docx"):
                response = client.get(path, params={"format": extension, "locale": "en"}, headers=headers)
                if status == "completed":
                    assert response.status_code == 409
                    continue
                assert response.status_code == 200
                body = response.text if extension == "md" else "\n".join(p.text for p in Document(BytesIO(response.content)).paragraphs)
                assert body.index("Incomplete reply") < body.index("Saved partial")
                assert status in body and "transient" not in body


@pytest.mark.parametrize("output_format", ["md", "docx"])
def test_download_renderer_redacts_private_answer_sources(output_format):
    from alcuin_api.reply_downloads import download_reply

    response = download_reply("Result [[cite:s2]]", output_format, "en", "completed", [
        {"citation_id": "s1", "label": "unused"},
        {"citation_id": "s2", "label": "private question", "locator": "answer://private/run/input",
         "metadata": {"kind": "human_answer"}, "snippet": "private answer"},
    ])
    content = bytes(response.body)
    visible = content.decode() if output_format == "md" else "\n".join(
        paragraph.text for paragraph in Document(BytesIO(content)).paragraphs
    )
    assert "[2] Confirmed answer" in visible
    assert "private" not in visible and "answer://" not in visible
