from io import BytesIO
from unittest.mock import Mock, call
from urllib.parse import unquote

import pytest
from docx import Document
from fastapi import FastAPI
from fastapi.testclient import TestClient

from alcuin_api.security import RequestScope, resolve_scope
from alcuin_api.tasks import TaskService, create_task_router

PATH = "/v1/tasks/task/result/download"


@pytest.fixture
def report():
    repo = Mock()
    steps, outputs, links, runs, messages = [], [], {}, {}, {}
    for i in range(3):
        step, run, attempt, message = f"step{i}", f"run{i}", f"attempt{i}", f"message{i}"
        identity = dict(task_id="task", step_id=step, run_id=run)
        steps.append(dict(id=step, ordinal=i, task_id="task", status="completed", title=f"Part {i}",
                          description="private instructions", attempts=[dict(id=attempt, status="completed", **identity)]))
        outputs.append(dict(step_id=step, run_id=run, message_id=message, summary="private summary"))
        links[run] = dict(workspace_id="ws", attempt_id=attempt, **identity)
        runs[run] = dict(workspace_id="ws", id=run, status="completed", thread_id="thread", output_message_id=message)
        messages[message] = dict(workspace_id="ws", id=message, thread_id="thread", run_id=run,
                                 role="assistant", status="completed", parts=[
                                     {"type": "text", "text": "长" * 4001},
                                     {"type": "task_instruction", "text": "private guidance"},
                                     {"type": "text", "text": f"Tail {i} [[cite:one]] [[cite:two]]"},
                                 ])
    task = dict(id="task", workspace_id="ws", thread_id="thread", status="completed",
                plan=dict(id="plan", task_id="task", steps=steps), result=dict(steps=outputs),
                clarifications=[{"question": "private question"}])
    repo.get_task.return_value = task
    repo.get_task_run_link.side_effect = lambda ws, run: links.get(run)
    repo.get_run.side_effect = lambda ws, run: runs.get(run)
    repo.get_message.side_effect = lambda ws, message: messages.get(message)
    repo.list_reply_citation_payloads.side_effect = lambda ws, run: [
        dict(citation_id="one", title=f"Source {run[-1]}", url="https://example.org"),
        dict(citation_id="two", locator="answer://private", label="private question", snippet="private answer"),
    ]
    body = dict(title="  工作成果  ", format="md", locale="zh", plan_id="plan",
                steps=[dict(step_id=f"step{i}", run_id=f"run{i}") for i in (2, 0)])
    app = FastAPI()
    app.include_router(create_task_router(TaskService(repo)))
    app.dependency_overrides[resolve_scope] = lambda: RequestScope("ws")
    with TestClient(app) as client:
        yield client, repo, task, body


@pytest.mark.parametrize("extension", ["md", "docx"])
def test_selected_outputs_only_in_plan_order(report, extension):
    client, repo, task, body = report
    del task["result"]["steps"][0]["message_id"]  # Legacy snapshot
    response = client.post(PATH, json={**body, "format": extension})
    assert response.status_code == 200
    assert "no-store" in response.headers["cache-control"]
    header = unquote(response.headers["content-disposition"])
    assert f'filename="alcuin-task.{extension}"' in header and header.endswith(f"''工作成果.{extension}")
    text = response.text if extension == "md" else "\n".join(
        paragraph.text for paragraph in Document(BytesIO(response.content)).paragraphs
    )
    assert text.index("第 1 步") < text.index("Tail 0") < text.index("第 3 步") < text.index("Tail 2")
    assert text.index("Source 0") < text.index("Source 2")
    assert text.count("长") == 8002
    assert all(hidden not in text for hidden in ("private", "Part 1", "Tail 1", "run0", "answer://"))
    assert repo.list_reply_citation_payloads.call_args_list == [call("ws", "run0"), call("ws", "run2")]


@pytest.mark.parametrize("status", ["running", "paused", "cancelled", "failed", "waiting_for_user"])
def test_completed_steps_available_without_final_snapshot(report, status):
    client, repo, task, body = report
    task.update(status=status, result=None)
    task["plan"]["steps"][1]["status"] = "pending"
    repo.get_run("ws", "run0")["task_step_title"] = "Apply follow-up instructions"
    task["plan"]["steps"][0]["title"] = "private guidance"
    response = client.post(PATH, json=body)
    assert response.status_code == 200 and "private" not in response.text
    assert "Apply follow-up instructions" in response.text


@pytest.mark.parametrize("change", [
    "plan", "duplicate", "missing", "step", "attempt", "retry", "link", "run", "message",
    "snapshot", "empty", "secret", "citation",
])
def test_invalid_selection_rejects_whole_document(report, change, monkeypatch):
    client, repo, task, body = report
    monkeypatch.setenv("ALCUIN_SECRET_REPORT_KEY", "private-value")
    step = task["plan"]["steps"][2]
    message = repo.get_message("ws", "message2")
    if change == "plan":
        body["plan_id"] = "old"
    elif change == "duplicate":
        body["steps"].append(body["steps"][0])
    elif change == "missing":
        body["steps"][0]["step_id"] = "another"
    elif change == "step":
        step["status"] = "skipped"
    elif change == "attempt":
        step["attempts"][-1]["status"] = "failed"
    elif change == "retry":
        step["attempts"].append({**step["attempts"][-1], "run_id": "new"})
    elif change == "link":
        repo.get_task_run_link("ws", "run2")["attempt_id"] = "old"
    elif change == "run":
        repo.get_run("ws", "run2")["thread_id"] = "other"
    elif change == "message":
        message["role"] = "user"
    elif change == "snapshot":
        task["result"]["steps"][2]["message_id"] = "other"
    elif change == "empty":
        message["parts"] = [{"type": "text", "text": " "}]
    elif change == "secret":
        message["parts"] = [{"type": "text", "text": part} for part in ("private-", "value")]
    elif change == "citation":
        repo.list_reply_citation_payloads.side_effect = lambda *_: [{"citation_id": "one", "label": "private-value"}]
    response = client.post(PATH, json=body)
    assert response.status_code == 409 and "private" not in response.text
    assert "content-disposition" not in response.headers


def test_only_workspace_operator_with_read_permission(report):
    client, repo, _, body = report
    for scope in (RequestScope("ws", embed=True), RequestScope("ws", allowed_actions=frozenset())):
        client.app.dependency_overrides[resolve_scope] = lambda: scope
        assert client.post(PATH, json=body).status_code == 403
    repo.get_task.assert_not_called()
    client.app.dependency_overrides[resolve_scope] = lambda: RequestScope("other")
    assert client.post(PATH, json=body).status_code == 404
    repo.get_task.assert_called_once_with("other", "task")
    repo.get_run.assert_not_called()


@pytest.mark.parametrize("invalid", [
    {"title": " "}, {"title": "a\nb"}, {"title": "a\u202eb"}, {"title": "🙂" * 101},
    {"title": "token=private"}, {"steps": []}, {"steps": [{"step_id": "a", "run_id": "b"}] * 65},
    {"format": "pdf"}, {"locale": "fr"}, {"instructions": "extra"},
])
def test_invalid_request(report, invalid):
    client, _, _, body = report
    assert client.post(PATH, json={**body, **invalid}).status_code == 422


def test_unicode_limit_and_filename_safety(report):
    client, _, _, body = report
    title = "🙂" * 100
    response = client.post(PATH, json={**body, "title": title})
    assert response.status_code == 200 and title in response.text
    assert response.headers["content-disposition"].endswith("''alcuin-task.md")
    response = client.post(PATH, json={**body, "title": "CON"})
    assert unquote(response.headers["content-disposition"]).endswith("''Alcuin CON.md")


def test_aggregate_limit_never_truncates_or_partially_downloads(report, monkeypatch):
    client, _, _, body = report
    monkeypatch.setattr("alcuin_api.tasks.downloads.MAX_EXPORT_CHARS", 6000)
    response = client.post(PATH, json=body)
    assert response.status_code == 422 and "content-disposition" not in response.headers


RECEIPTS = "/v1/tasks/task/result/receipts"


def _with_receipts(task):
    task["clarifications"] = [
        dict(id="input0", run_id="run0", step_id="step0", attempt_id="attempt0",
             status="answered", question="Who will read the brief?", answer="Night team",
             step_reference={"excerpt": "private excerpt"}, options=["private option"],
             answered_at="2026-12-05T16:00:00+08:00"),
        dict(id="input1", run_id="run1", step_id="step1", attempt_id="attempt1",
             status="skipped", question="Preferred format?", answer="private skipped text"),
    ]
    task["approvals"] = [dict(
        id="action2", run_id="run2", step_id="step2", attempt_id="attempt2",
        state="succeeded", decision="approved", title="Send notice", tool="private_tool",
        approval_labels={"zh": {"title": "发送通知"}}, note="private note",
        arguments={"destination": "private recipient"}, description="private details",
        decided_at="2026-12-05T08:01:00Z",
    )]


def _choices(client, locale="zh"):
    response = client.get(RECEIPTS, params={"plan_id": "plan", "locale": locale})
    assert response.status_code == 200
    assert "private" in response.headers["Cache-Control"] and "no-store" in response.headers["Cache-Control"]
    assert "private" not in response.text
    return response.json()


def test_report_receipts_bound_to_selected_step_with_no_implicit_inclusions(report):
    client, _, task, body = report
    _with_receipts(task)
    choices = _choices(client)
    assert [entry["status"] for entry in choices] == ["answered", "skipped", "succeeded"]
    assert choices[0] == {
        "key": choices[0]["key"], "status": "answered", "step_id": "step0", "run_id": "run0",
        "prompt": "Who will read the brief?", "answer": "Night team", "at": "2026-12-05T08:00:00+00:00",
    }
    assert choices[1]["answer"] is None and choices[1]["at"] is None
    assert choices[2]["prompt"] == "发送通知" and choices[2]["answer"] is None
    assert _choices(client, "en")[2]["prompt"] == "Send notice"
    assert choices == _choices(client)

    for record in (None, choices[0], choices[2]):
        keys = [record["key"]] if record else []
        response = client.post(PATH, json={**body, "receipt_keys": keys})
        assert response.status_code == 200
        assert "private" not in response.text
        assert ("回答与决定" in response.text) == bool(keys)
        assert ("Night team" in response.text) == (record == choices[0])
        assert ("发送通知" in response.text) == (record == choices[2])
        assert "Preferred format?" not in response.text
        assert all(entry["key"] not in response.text for entry in choices)
    response = client.post(PATH, json={**body, "receipt_keys": [choices[2]["key"], choices[0]["key"]]})
    assert response.status_code == 200
    assert response.text.index("Night team") < response.text.index("发送通知") < response.text.index("引用来源")


@pytest.mark.parametrize("change", [
    "answer", "question", "time", "action", "attempt", "different_step", "pending",
    "unselected", "duplicate", "forged", "configured_secret", "invalid_link",
])
def test_changed_or_unrelated_record_blocks_entire_download(report, change, monkeypatch):
    client, repo, task, body = report
    _with_receipts(task)
    first, skipped, action = _choices(client)
    keys = [first["key"], action["key"]]
    row = task["clarifications"][0]
    if change == "answer":
        row.update(answer="Another team")
    elif change == "question":
        row.update(question="Who?")
    elif change == "time":
        row.update(answered_at="2026-12-05T08:30:00Z")
    elif change == "action":
        task["approvals"][0].update(state="failed")
    elif change == "attempt":
        row.update(attempt_id="attempt1")
    elif change == "different_step":
        row.update(step_id="step2")
    elif change == "pending":
        row.update(status="pending")
    elif change == "unselected":
        keys.append(skipped["key"])
    elif change == "duplicate":
        keys.append(first["key"])
    elif change == "forged":
        keys.append("a" * 64)
    elif change == "configured_secret":
        monkeypatch.setenv("ALCUIN_SECRET_TEST_RECEIPT", "Night team")
    elif change == "invalid_link":
        repo.get_task_run_link("ws", "run0")["attempt_id"] = "stale"
    response = client.post(PATH, json={**body, "receipt_keys": keys})
    assert response.status_code == 409
    assert "content-disposition" not in response.headers and "Night team" not in response.text


def test_export_records_hide_unsafe_values_and_only_verified_human_decisions(report):
    client, _, task, body = report
    _with_receipts(task)
    question = task["clarifications"][0]
    action = task["approvals"][0]
    task["clarifications"] = [question]
    for answer in ["password=demo-value", "answer://local", "[[cite:one]]", "", "changed\u202e"]:
        question.update(answer=answer)
        action.update(state="succeeded", decision=None)
        assert _choices(client) == []
    for state in ("pending", "unavailable", "denied"):
        action.update(state=state, decision="approved")
        assert _choices(client) == []
    action.update(state="approved")
    assert _choices(client)[0]["status"] == "approved"
    action.update(state="failed")
    assert _choices(client)[0]["status"] == "failed"
    action.update(state="denied", decision="denied")
    assert _choices(client)[0]["status"] == "denied"
    task["approvals"].append(dict(action))
    assert _choices(client) == []
    assert client.post(PATH, json=body).status_code == 200


def test_receipt_preview_checks_authority_plan_and_completed_output(report):
    client, repo, task, body = report
    _with_receipts(task)
    for scope in (RequestScope("ws", embed=True), RequestScope("ws", allowed_actions=frozenset())):
        client.app.dependency_overrides[resolve_scope] = lambda: scope
        assert client.get(RECEIPTS, params={"plan_id": "plan"}).status_code == 403
    repo.get_task.assert_not_called()
    client.app.dependency_overrides[resolve_scope] = lambda: RequestScope("other")
    assert client.get(RECEIPTS, params={"plan_id": "plan"}).status_code == 404
    client.app.dependency_overrides[resolve_scope] = lambda: RequestScope("ws")
    assert client.get(RECEIPTS, params={"plan_id": "wrong"}).status_code == 409
    assert client.get(RECEIPTS, params={"plan_id": "plan", "locale": "invalid"}).status_code == 422
    for invalid in [["abc"], ["a" * 64] * 129, [{"answer": "forged"}]]:
        assert client.post(PATH, json={**body, "receipt_keys": invalid}).status_code == 422
    task["plan"]["steps"][0]["status"] = "running"
    assert [item["step_id"] for item in _choices(client)] == ["step1", "step2"]
    repo.get_message("ws", "message2")["thread_id"] = "wrong"
    response = client.get(RECEIPTS, params={"plan_id": "plan"})
    assert response.status_code == 409 and "Night team" not in response.text
