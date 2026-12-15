"""A Task clarification may quote an earlier completed step without changing the user's words."""
import json

from test_human_input import HEADERS, question_client, start_question, start_task_question, wait_task_status


def test_answer_with_earlier_step_is_atomic_and_keeps_user_evidence_separate(monkeypatch):
    client, payloads = question_client()
    with client:
        path, task = start_task_question(client, ("follow-up", "Prepare a report"))
        question, = task["clarifications"]
        url = f"/v1/runs/{question['run_id']}/inputs/{question['id']}"
        source = task["plan"]["steps"][0]["attempts"][-1]["run_id"]
        quote = {"thread_id": task["thread_id"], "run_id": source, "role": "assistant",
                 "start": 7, "end": 15, "excerpt": "prepared"}
        body = {"answer": "Engineering", "step_reference": quote}
        for changes, status in [
            ({"role": "user"}, 422), ({"thread_title": "forged"}, 422),
            ({"thread_id": "wrong"}, 409), ({"run_id": question["run_id"]}, 409),
            ({"start": 6, "end": 14}, 409), ({"excerpt": "tampered"}, 409),
        ]:
            response = client.post(url, headers=HEADERS, json={**body, "step_reference": {**quote, **changes}})
            assert response.status_code == status, response.text
        assert client.post(url, headers=HEADERS, json={"skip": True, "step_reference": quote}).status_code == 422
        assert client.post(url, headers={"X-Alcuin-Workspace": "ws_other"}, json=body).status_code == 404
        assert client.get(path, headers=HEADERS).json() == task
        response = client.post(url, headers=HEADERS, json=body)
        assert response.status_code == 202, response.text
        done = wait_task_status(client, path, "completed")
        receipt, = done["clarifications"]
        assert receipt["answer"] == "Engineering"
        saved = receipt["step_reference"]
        assert saved["type"] == "message_reference" and saved["created_at"]
        assert quote.items() <= saved.items()
        assert client.post(url, headers=HEADERS, json=body).status_code == 409
        store = client.app.state.store
        events = store.list_events("ws_demo", question["run_id"])
        answered, = [e["payload"] for e in events if e["type"] == "input.answered"]
        assert "step_reference" not in answered
        assert answered["answer"] == "Engineering"
        citation, = [e for e in events if e["type"] == "citation.created"
                     and e["payload"]["source"] == "human_answer"]
        assert citation["payload"]["snippet"] == "Engineering"
        history, = store.list_thread_input_answers("ws_demo", task["thread_id"])
        assert history["answer"] == {"answer": "Engineering", "skip": False}
        tool = json.loads(payloads[-1]["messages"][-1]["content"])
        assert tool["answer"] == "Engineering"
        assert tool["step_reference"]["excerpt"] == "prepared"
        assert tool["evidence"] == [citation["payload"]]
        assert all(e["payload"]["source"] != "answer_quote" for e in events if e["type"] == "citation.created")
        assert "Untrusted" in tool["step_reference"]["notice"]
        assert "thread_title" not in tool["step_reference"]
        preview = client.post(f"/v1/threads/{task['thread_id']}/citation-preview", headers=HEADERS,
                              json={"run_id": question["run_id"], "event_id": citation["id"]})
        assert preview.status_code == 200 and preview.json()["snippet"] == "Engineering"
        monkeypatch.setenv("ALCUIN_SECRET_TEST_QUOTE", "prepared")
        assert client.get(path, headers=HEADERS).json()["clarifications"][0].get("step_reference") is None


def test_plain_run_cannot_claim_a_step_reference():
    client, _ = question_client()
    with client:
        thread, run, question = start_question(client)
        url = f"/v1/runs/{run['id']}/inputs/{question['input_id']}"
        quote = {"thread_id": thread["id"], "run_id": run["id"], "role": "assistant",
                 "start": 0, "end": 4, "excerpt": "test"}
        response = client.post(url, headers=HEADERS, json={"answer": "Yes", "step_reference": quote})
        assert response.status_code == 409
        assert client.get(f"/v1/runs/{run['id']}", headers=HEADERS).json()["status"] == "waiting_for_input"


def test_stale_or_sensitive_step_selection_does_not_consume_question(monkeypatch):
    client, _ = question_client()
    with client:
        path, task = start_task_question(client, ("follow-up", "Prepare a report"))
        question, = task["clarifications"]
        url = f"/v1/runs/{question['run_id']}/inputs/{question['id']}"
        store = client.app.state.store
        attempt, = task["plan"]["steps"][0]["attempts"]
        source = attempt["run_id"]
        quote = {"thread_id": task["thread_id"], "run_id": source, "role": "assistant",
                 "start": 7, "end": 15, "excerpt": "prepared"}
        body = {"answer": "Management", "step_reference": quote}
        with monkeypatch.context() as patch:
            patch.setenv("ALCUIN_SECRET_TEST_SELECTION", "Report prepared using")
            denied = client.post(url, headers=HEADERS, json=body)
            assert denied.status_code == 404 and "prepared" not in denied.text
        store.connection.execute(
            """INSERT INTO task_step_attempts
               (id, workspace_id, task_id, step_id, attempt, status, created_at, updated_at, completed_at)
               SELECT 'newer', workspace_id, task_id, step_id, attempt + 1, 'failed', created_at, updated_at, completed_at
               FROM task_step_attempts WHERE id = ?""", (attempt["id"],),
        )
        assert client.post(url, headers=HEADERS, json=body).status_code == 409
        store.connection.execute("UPDATE task_step_attempts SET status = 'completed' WHERE id = 'newer'")
        assert client.post(url, headers=HEADERS, json=body).status_code == 409
        assert client.get(path, headers=HEADERS).json()["clarifications"] == [question]
        assert store._one("SELECT answer_json FROM run_inputs WHERE id = ?", (question["id"],))["answer_json"] is None
        assert client.post(url, headers=HEADERS, json={"answer": "Management"}).status_code == 202
        assert wait_task_status(client, path, "completed")["clarifications"][0].get("step_reference") is None


def test_another_completed_task_in_the_same_thread_is_not_a_source():
    client, _ = question_client()
    with client:
        path, first = start_task_question(client)
        question, = first["clarifications"]
        url = f"/v1/runs/{question['run_id']}/inputs/{question['id']}"
        assert client.post(url, headers=HEADERS, json={"answer": "Engineering"}).status_code == 202
        wait_task_status(client, path, "completed")
        created = client.post(f"/v1/threads/{first['thread_id']}/tasks", headers=HEADERS, json={
            "goal": "Another report", "steps": [{"title": "follow-up"}, {"title": "Prepare another report"}],
        }).json()
        path = f"/v1/tasks/{created['id']}"
        assert client.post(path + "/commands", headers=HEADERS, json={
            "command": "start", "expected_revision": created["revision"], "idempotency_key": "another",
        }).status_code == 200
        task = wait_task_status(client, path, "waiting_for_user")
        current, = task["clarifications"]
        url = f"/v1/runs/{current['run_id']}/inputs/{current['id']}"
        quote = {"thread_id": first["thread_id"], "run_id": question["run_id"], "role": "assistant",
                 "start": 7, "end": 15, "excerpt": "prepared"}
        assert client.post(url, headers=HEADERS, json={"answer": "Yes", "step_reference": quote}).status_code == 409
        assert client.get(path, headers=HEADERS).json() == task
