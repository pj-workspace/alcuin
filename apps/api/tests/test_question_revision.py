import hashlib
import json
from time import monotonic, sleep, time

import httpx
import pytest
from fastapi.testclient import TestClient

from alcuin_api.config import Settings
from alcuin_api.main import create_app
from alcuin_api.security import issue_embed_token
from alcuin_core.contracts import EmbedClaims, QuestionRevision
from alcuin_storage import QuestionRevisionUnavailable
from support import create_test_store


HEADERS = {"X-Alcuin-Workspace": "ws_demo"}


def test_revisions_resolve_only_original_user_questions_without_replaying_sources():
    store = create_test_store()
    requests = []

    def model(request):
        requests.append(json.loads(request.content))
        chunk = {"choices": [{"delta": {"content": "Revised answer."}, "finish_reason": "stop"}]}
        return httpx.Response(200, text=f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n")

    settings = Settings(_env_file=None, openai_api_key="revision-mock-key",
                        deepseek_api_key="revision-mock-key", provider_mode="chat_completions")
    with TestClient(create_app(settings, store=store, provider_transport=httpx.MockTransport(model))) as client:
        def new_thread():
            return client.post("/v1/threads", headers=HEADERS, json={"agent_id": "agt_starter"}).json()

        thread, other = new_thread(), new_thread()
        url = f"/v1/threads/{thread['id']}"

        def seed(thread, text, status="completed", source=None, parts=(), attachments=()):
            text_part = {"type": "text", "text": text}
            if source:
                text_part["source"] = source
            run = store.create_run_with_messages("ws_demo", thread["id"], thread["agent_version_id"],
                                                 text, [text_part, *parts], 12, attachment_ids=attachments)
            store.set_run_status("ws_demo", run["id"], status)
            return run["id"]

        question = "Original proposal\nwith context"
        content = b"Old source document"
        attachment = store.create_attachment(
            "ws_demo", upload_id="revision-document", name="old.txt", media_type="text/plain", kind="document",
            content=content, sha256=hashlib.sha256(content).hexdigest(), expires_at="2099-01-01T00:00:00Z",
            extracted_text=content.decode(),
        )
        source = seed(thread, question, "cancelled", attachments=(attachment["id"],), parts=[
            {"type": "web_query", "query": "previous terms"},
            {"type": "attachment", "attachment_id": attachment["id"], "kind": "document", "name": "old.txt"},
        ])
        failed = seed(thread, "Earlier failed question", "failed")
        direct = seed(thread, "Legacy explicit action")
        store.append_event("ws_demo", direct, "run.started", {"invocation": "requested_tool"})
        store.append_event("ws_demo", failed, "input.answered", {"answer": {"text": "A clarification"}})
        forbidden = [seed(other, question), seed(thread, "Direct invocation", source="requested_tool"),
                     seed(thread, "Embedded question", source="embed"), seed(thread, "revision-mock-key"),
                     direct, "run_missing"]
        messages = client.get(url, headers=HEADERS).json()["messages"]
        allowed = {m["run_id"] for m in messages if m["can_revise_question"]}
        assert allowed == {source, failed}
        for run_id in [source, failed, *forbidden[1:-1]]:
            assert client.get(f"/v1/runs/{run_id}", headers=HEADERS).json()["can_revise_question"] == (run_id in allowed)
        original_rows = store.list_messages("ws_demo", thread["id"])
        token = issue_embed_token(EmbedClaims(
            workspace_id="ws_demo", agent_id="agt_starter", agent_version_id=thread["agent_version_id"],
            origin="http://localhost:3000", allowed_actions=["run:create", "run:read"],
            issued_at=int(time()), expires_at=int(time()) + 60,
        ))
        embed = {"Authorization": f"Bearer {token}", "Origin": "http://localhost:3000"}
        assert client.post(url + "/runs", headers=embed, json={"input": "Revise", "revises_run_id": source}).status_code == 403
        for pointer in forbidden:
            rejected = client.post(url + "/runs", headers=HEADERS,
                                   json={"input": "Revise", "revises_run_id": pointer})
            assert rejected.status_code == 422
            assert rejected.json()["detail"]["code"] == "question_revision_unavailable"
        for extra in [{"excerpt": "forgery"}, {"input": " "}, {"followup_to_run_id": source}]:
            assert client.post(url + "/runs", headers=HEADERS, json={
                "input": "Revise", "revises_run_id": source, **extra,
            }).status_code == 422
        with pytest.raises(QuestionRevisionUnavailable):
            store.create_run_with_messages("ws_demo", thread["id"], thread["agent_version_id"], "Revise", [
                {"type": "text", "text": "Revise"},
                {"type": "question_revision", "run_id": source, "excerpt": "Forged excerpt"},
            ], 10)
        assert store.list_messages("ws_demo", thread["id"]) == original_rows
        response = client.post(url + "/runs", headers=HEADERS,
                               json={"input": "Narrow it to June", "revises_run_id": source})
        assert response.status_code == 202, response.text
        run = response.json()
        deadline = monotonic() + 5
        while monotonic() < deadline and store.get_run("ws_demo", run["id"])["status"] != "completed":
            sleep(.02)
        assert store.get_run("ws_demo", run["id"])["status"] == "completed"
        stored = store.get_message("ws_demo", run["input_message_id"])
        assert stored["parts"] == [{"type": "text", "text": "Narrow it to June"}, {
            "type": "question_revision", "run_id": source, "excerpt": "Original proposal with context",
        }]
        assert any("Narrow it to June" in str(req) and "Original proposal with context" in str(req) for req in requests)
        request = next(req for req in requests if "Narrow it to June" in str(req))
        assert "Old source document" not in str(request) and "previous terms" not in str(request)
        assert store.list_messages("ws_demo", thread["id"])[:len(original_rows)] == original_rows
        new_content = b"Explicitly selected new document"
        new_file = store.create_attachment(
            "ws_demo", upload_id="new-revision-doc", name="new.txt", media_type="text/plain", kind="document",
            content=new_content, sha256=hashlib.sha256(new_content).hexdigest(), expires_at="2099-01-01T00:00:00Z",
            extracted_text=new_content.decode(),
        )
        followup = client.post(url + "/runs", headers=HEADERS, json={
            "input": "Review my new file", "revises_run_id": source, "attachment_ids": [new_file["id"]],
        })
        assert followup.status_code == 202
        end = monotonic() + 5
        while monotonic() < end and store.get_run("ws_demo", followup.json()["id"])["status"] != "completed":
            sleep(.02)
        assert any("Review my new file" in str(req) and new_content.decode() in str(req) for req in requests)
        task = store.create_task("ws_demo", thread["id"], "Prepare a task plan")
        assert client.post(url + "/runs", headers=HEADERS, json={
            "input": "Revise", "revises_run_id": source,
        }).json()["detail"]["code"] == "question_revision_unavailable"
        task = store.replace_task_plan("ws_demo", task["id"], expected_revision=task["revision"],
                                       steps=[{"key": "review", "title": "Review the plan"}])
        task = store.start_task("ws_demo", task["id"], expected_revision=task["revision"])
        step_id = task["plan"]["steps"][0]["id"]
        task = store.start_task_step("ws_demo", task["id"], step_id, expected_revision=task["revision"])
        step_run = seed(thread, "Review the plan")
        store.link_task_run("ws_demo", task["id"], step_id, task["plan"]["steps"][0]["attempts"][0]["id"], step_run)
        task = store.complete_task_step("ws_demo", task["id"], step_id, expected_revision=task["revision"],
                                        output={"summary": "Reviewed"})
        completed = store.complete_task("ws_demo", task["id"], expected_revision=task["revision"], result={"summary": "Reviewed"})
        assert completed["status"] == "completed"
        eligible = {m["run_id"] for m in client.get(url, headers=HEADERS).json()["messages"] if m.get("can_revise_question")}
        assert source in eligible and step_run not in eligible
        assert client.post(url + "/runs", headers=HEADERS, json={
            "input": "Revise the step", "revises_run_id": step_run,
        }).json()["detail"]["code"] == "question_revision_unavailable"
        resumed = client.post(url + "/runs", headers=HEADERS, json={"input": "Revise after the task", "revises_run_id": source})
        assert resumed.status_code == 202, resumed.text


def test_revision_excerpt_is_bounded_and_unicode_safe():
    source = "A\nB " + "🙂" * 250
    revision = QuestionRevision.from_question("r1", source)
    assert len(revision.excerpt) == 240 and revision.excerpt.endswith("🙂…")
    assert revision.excerpt.startswith("A B ")
