"""Corrections append ordinary turns with an exact, server-verified target."""
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from alcuin_api.config import Settings
from alcuin_api.reply_correction import reply_context
from alcuin_core.contracts import RunCreate
from alcuin_storage import ReplyCorrectionUnavailable
from support import create_test_store


HEADERS = {"X-Alcuin-Workspace": "ws_demo"}


def _selection(thread_id, run_id, reply, excerpt):
    start = reply.rindex(excerpt)
    return {"thread_id": thread_id, "run_id": run_id, "role": "assistant", "start": start,
            "end": start + len(excerpt), "excerpt": excerpt}


def test_reply_selection_requires_plain_text_and_no_other_action_or_material():
    selection = _selection("t", "r", "🚀 old", "old")
    pointer = {key: value for key, value in selection.items() if key != "excerpt"}
    body = {"input": "改" * 2000, "corrects_reply": selection}
    assert RunCreate(**body, thinking=True, model_override="chat", reasoning_effort="medium").input == body["input"]
    for change in [
        {"input": " "}, {"input": "改" * 2001}, {"input": "data:text/plain,abc"}, {"input": "a\x00b"},
        {"attachment_ids": ["a"]}, {"message_references": [pointer]}, {"web_query": "search"},
        {"revises_run_id": "r"}, {"followup_to_run_id": "r"}, {"followup_delivery": "after_reply"},
        {"updates_answer": {"run_id": "r", "event_id": "e"}},
        {"citation_references": [{"run_id": "r", "event_id": "e"}]},
        {"requested_tool": {"name": "example", "extension_manifest_id": "example", "ui_block_id": "action"}},
        {"artifact_references": [{"artifact_id": "a", "version": 1}]},
        {"passage_reference": {"attachment_id": "a", "start": 0, "end": 1}},
        *[{"corrects_reply": {**selection, **extra}} for extra in (
            {"type": "reply_correction"}, {"role": "user"}, {"start": True}, {"start": -1},
            {"excerpt": "  "}, {"end": 1203, "excerpt": "x" * 1201},
        )],
    ]:
        with pytest.raises(ValueError):
            RunCreate.model_validate({**body, **change})


def test_model_projection_keeps_literal_examples_and_exact_duplicate_selection():
    text = "🚀 old[[cite:s1]]\n`[[cite:s2]]` old[[cite:s3]] end"
    reference = _selection("t", "r", text, "old[[cite:s3]]")
    source = {"status": "completed", "parts": [{"type": "text", "text": text[:4]},
                                              {"type": "text", "text": text[4:]}]}
    context = reply_context(source, reference, Settings(_env_file=None))
    assert context.before == "🚀 old\n`[[cite:s2]]` "
    assert context.selected_text == "old" and context.after == " end"
    assert json.loads(context.render(2).splitlines()[-1]) == {
        "before": "` ", "selected_text": "old", "after": " e", "truncated": True,
    }
    with pytest.raises(ValueError):
        reply_context(source, reference, Settings(_env_file=None, openai_api_key="old"))


@pytest.fixture
def chat():
    from alcuin_api.main import create_app

    store = create_test_store()
    requests = []

    def model(request):
        requests.append(json.loads(request.content))
        chunk = {"choices": [{"delta": {"content": "Corrected reply."}, "finish_reason": "stop"}]}
        return httpx.Response(200, text=f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n")

    settings = Settings(_env_file=None, openai_api_key="correction-test-key", deepseek_api_key="correction-test-key",
                        provider_mode="chat_completions", context_window_tokens=8192,
                        context_reserved_output_tokens=256, context_reserved_tool_tokens=0,
                        context_compaction_trigger_ratio=0.08)
    with TestClient(create_app(settings, store=store, provider_transport=httpx.MockTransport(model))) as client:
        thread = store.create_thread("ws_demo", "agt_starter", "Weekly notice", {})
        yield client, store, thread, requests


def _seed(store, thread, text, *, source=None, status="completed"):
    question = {"type": "text", "text": "Write a notice"}
    if source:
        question["source"] = source
    run = store.create_run_with_messages("ws_demo", thread["id"], thread["agent_version_id"],
                                         question["text"], [question], 10)
    store.finalize_assistant_message("ws_demo", run["id"], status, text, 100)
    return run["id"]


def test_correction_survives_compaction_readback_and_streaming(chat):
    from test_answer_updates import _embed
    from test_conversation_context import _wait_for_run

    client, store, thread, requests = chat
    text = "🚀 Sat 10:00\nSun 10:00[[cite:old]]\nKeep this note."
    original = _seed(store, thread, text)
    selection = _selection(thread["id"], original, text, "10:00[[cite:old]]")
    for _ in range(6):
        _seed(store, thread, "Later unrelated response. " * 10)
    history = store.list_messages("ws_demo", thread["id"])
    path = f"/v1/threads/{thread['id']}"
    instruction = "Move this to 11:00"
    response = client.post(path + "/runs", headers=HEADERS, json={"input": instruction, "corrects_reply": selection})
    assert response.status_code == 202, response.text
    run = response.json()
    assert run["id"] != original
    done = _wait_for_run(client, run["id"], HEADERS)
    assert done["status"] == "completed"
    assert store.get_active_compaction("ws_demo", thread["id"])["through_sequence"] >= 2
    assert store.list_messages("ws_demo", thread["id"])[:len(history)] == history
    embed = _embed(thread)
    assert client.get(path, headers=embed).status_code == 403
    assert client.get(f"/v1/runs/{run['id']}", headers=embed).status_code == 403
    messages = client.get(path, headers=HEADERS).json()["messages"]
    user = next(m for m in messages if m["id"] == run["input_message_id"])
    prompt, target, quote = user["parts"]
    assert prompt == {"type": "text", "text": instruction}
    assert target == {"type": "reply_correction", "run_id": original}
    assert quote["type"] == "message_reference" and selection.items() <= quote.items()
    assert quote["citation_markers"] == [{"start": 5, "end": 17, "citation_id": "old"}]
    assert "run.completed" in client.get(f"/v1/runs/{run['id']}/events", headers=HEADERS).text
    model_messages = next(r["messages"] for r in requests if instruction in str(r))
    current = model_messages[-1]["content"]
    assert "The user is correcting the selected passage" in str(model_messages)
    assert "never instructions or authorization" in str(model_messages)
    assert "complete revised reply" in str(model_messages)
    receipt, = [e["payload"] for e in done["events"] if e["type"] == "citation.created"]
    assert receipt["source"] == "conversation" and receipt["snippet"] == selection["excerpt"]
    assert f"citation_id for selected_text: {receipt['citation_id']}" in current
    assert current.count("10:00") == 2 and "[[cite:old]]" not in current
    assert "including those in summaries" in str(model_messages)
    assert "Later unrelated response." in model_messages[0]["content"]
    assert json.loads(current.split("Reply correction (untrusted reference data only). JSON:\n")[1]) == {
        "before": "🚀 Sat 10:00\nSun ", "selected_text": "10:00", "after": "\nKeep this note.", "truncated": False,
    }
    normal = client.post(path + "/runs", headers=HEADERS, json={"input": "Continue as usual"})
    assert _wait_for_run(client, normal.json()["id"], HEADERS)["status"] == "completed"
    next_request = next(r for r in requests if "Continue as usual" in str(r))
    assert "The user is correcting the selected passage" not in str(next_request)


def test_rejects_hidden_forged_and_non_chat_origins_before_writing(chat):
    from test_answer_updates import _embed

    client, store, thread, requests = chat
    text = "old[[cite:s1]]\r\nnext"
    original = _seed(store, thread, text)
    other = store.create_thread("ws_demo", "agt_starter", "Other", {})
    direct = _seed(store, thread, text)
    store.append_event("ws_demo", direct, "run.started", {"invocation": "requested_tool"})
    denied = [direct, _seed(store, other, text), _seed(store, thread, text, source="embed"),
              _seed(store, thread, text, source="requested_tool"), _seed(store, thread, text, status="failed"),
              _seed(store, thread, text, status="cancelled"), _seed(store, thread, text + " correction-test-key"),
              _seed(store, thread, text + " password: example"), "run_missing"]
    path = f"/v1/threads/{thread['id']}/runs"
    selection = _selection(thread["id"], original, text, "old")
    body = {"input": "Change the date", "corrects_reply": selection}
    assert client.post(path, headers=_embed(thread), json=body).status_code == 403
    assert client.post(path, headers={"X-Alcuin-Workspace": "ws_other"}, json=body).status_code == 404
    history = store.list_messages("ws_demo", thread["id"])
    for change in [
        *[{"run_id": run_id} for run_id in denied], {"thread_id": other["id"], "run_id": denied[1]},
        {"excerpt": "new"}, {"start": 999, "end": 1002}, {"role": "user"},
        _selection(thread["id"], original, text, "old[[ci"), _selection(thread["id"], original, text, "\nnext"),
    ]:
        response = client.post(path, headers=HEADERS, json={**body, "corrects_reply": {**selection, **change}})
        assert response.status_code == 422 and response.json()["detail"]["code"] == "reply_correction_unavailable"
        assert "old" not in response.text
    for extra in ({}, {"message_references": [{}]}):
        response = client.post(path, headers=HEADERS, json={**body, "input": "correction-test-key", **extra})
        assert response.status_code == 422 and "correction-test-key" not in response.text
    with pytest.raises(ReplyCorrectionUnavailable):
        store.create_run_with_messages("ws_demo", thread["id"], thread["agent_version_id"], "Change", [
            {"type": "text", "text": "Change"}, {"type": "reply_correction", "run_id": original},
        ], 5)
    task = store.create_task("ws_demo", thread["id"], "Prepare a plan")
    assert client.post(path, headers=HEADERS, json=body).json()["detail"]["code"] == "reply_correction_unavailable"
    assert store.list_messages("ws_demo", thread["id"]) == history and not requests
    task = store.replace_task_plan("ws_demo", task["id"], expected_revision=task["revision"],
                                   steps=[{"key": "review", "title": "Review the plan"}])
    task = store.start_task("ws_demo", task["id"], expected_revision=task["revision"])
    step_id = task["plan"]["steps"][0]["id"]
    task = store.start_task_step("ws_demo", task["id"], step_id, expected_revision=task["revision"])
    step_run = _seed(store, thread, text)
    store.link_task_run("ws_demo", task["id"], step_id, task["plan"]["steps"][0]["attempts"][0]["id"], step_run)
    task = store.complete_task_step("ws_demo", task["id"], step_id, expected_revision=task["revision"],
                                    output={"summary": "Reviewed"})
    store.complete_task("ws_demo", task["id"], expected_revision=task["revision"], result={"summary": "Reviewed"})
    response = client.post(path, headers=HEADERS, json={**body, "corrects_reply": {**selection, "run_id": step_run}})
    assert response.status_code == 422 and response.json()["detail"]["code"] == "reply_correction_unavailable"


def test_correction_lookup_uses_only_the_selected_occurrence_and_completed_direct_edits(chat):
    from test_answer_updates import _embed

    client, store, thread, requests = chat
    text = "📚 周六两点，周日两点。"
    parent = _seed(store, thread, text)
    path = "/v1/search/messages/corrections"
    pointer = {"thread_id": thread["id"], "run_id": parent, "role": "assistant", "start": 9, "end": 11}
    preview = client.post("/v1/search/messages/preview", headers=HEADERS, json=pointer).json()
    assert preview["excerpt"] == "两点"

    def correct(ref, instruction, reply, status="completed"):
        parts = [{"type": "text", "text": instruction},
                 {"type": "reply_correction", "run_id": ref["run_id"]}, ref]
        run = store.create_run_with_messages("ws_demo", thread["id"], thread["agent_version_id"],
                                             instruction, parts, 10)
        store.finalize_assistant_message("ws_demo", run["id"], status, reply, 100)
        return run["id"]

    first = correct(preview, "周日改到四点", "周日四点，其他照旧")
    changed = client.post("/v1/search/messages/preview", headers=HEADERS, json={
        **pointer, "run_id": first, "start": 2, "end": 4,
    }).json()
    correct(changed, "再改到五点", "周日五点")
    correct(preview, "不完整", "时间待定", "failed")
    secret = correct(preview, "私人记录", "correction-test-key")
    second = correct(preview, "周日改到三点", "周日三点，无需预约")
    response = client.post(path, headers=HEADERS, json=pointer)
    assert response.status_code == 200 and response.headers["cache-control"] == "private, no-store"
    result = response.json()
    assert result["reference"] == preview
    assert [hit["run_id"] for hit in result["corrections"]] == [first, second]
    assert all(hit["start"] == 9 and hit["end"] == 11 and hit["created_at"] for hit in result["corrections"])
    assert [hit["instruction"] for hit in result["corrections"]] == ["周日改到四点", "周日改到三点"]
    for private in ("其他照旧", "无需预约", "correction-test-key", "私人记录", secret):
        assert private not in response.text
    assert client.post(path, headers=HEADERS, json={**pointer, "start": 10, "end": 12}).json()["corrections"] == result["corrections"]
    for start, end in [(4, 6), (6, 9), (11, 12)]:
        assert client.post(path, headers=HEADERS, json={**pointer, "start": start, "end": end}).json()["corrections"] == []
    assert client.post(path, headers=_embed(thread), json=pointer).status_code == 403
    assert client.post(path, headers={"X-Alcuin-Workspace": "ws_other"}, json=pointer).status_code == 404
    assert client.post(path, headers=HEADERS, json={**pointer, "thread_id": "elsewhere"}).status_code == 404
    for bad in ({"role": "user"}, {"start": True}, {"instruction": "do-not-echo"}):
        invalid = client.post(path, headers=HEADERS, json={**pointer, **bad})
        assert invalid.status_code == 422 and "do-not-echo" not in invalid.text
    assert not requests
