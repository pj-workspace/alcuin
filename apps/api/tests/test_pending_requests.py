from alcuin_api.security import RequestScope, resolve_scope
from test_api import make_client
from test_human_input import question_client, start_task_question
from test_task_hardening_races import _waiting_approval_fixture

PATH = "/v1/pending-requests"
WS = "ws_demo"
HEADERS = {"X-Alcuin-Workspace": WS}


def preview_path(item):
    return f"/v1/runs/{item['run_id']}/pending-requests/{item['request_id']}?kind={item['kind']}"


def cursor(item):
    return {"after_at": item["requested_at"], "after_id": item["request_id"]}


def test_pending_requests_reject_invalid_pagination_without_echoing_input():
    with make_client() as client:
        valid = {"after_at": "2021-01-01T00:00:00+00:00", "after_id": "private-id"}
        for params in (
            {"limit": 0}, {"limit": 51}, {"limit": "private-id"},
            {"after_at": valid["after_at"]}, {"after_id": valid["after_id"]},
            {**valid, "after_at": ""}, {**valid, "after_id": ""},
            {**valid, "after_at": " "}, {**valid, "after_id": "private-id\x00"},
            {**valid, "after_at": "a" * 65}, {**valid, "after_id": "b" * 129},
        ):
            response = client.get(PATH, headers=HEADERS, params=params)
            assert response.status_code == 422
            assert response.headers["cache-control"] == "private, no-store"
            assert "private-id" not in response.text


def test_pending_requests_are_bounded_scoped_and_read_only():
    with make_client() as client:
        store = client.app.state.store

        def new_run():
            thread = store.create_thread(WS, "agt_starter", "Private title", {})
            return store.create_run(WS, thread["id"], thread["agent_version_id"], "Private prompt")

        def get_index(**params):
            response = client.get(PATH, headers=HEADERS, params=params)
            assert response.status_code == 200
            assert response.headers["cache-control"] == "private, no-store"
            return response.json()

        run = new_run()
        run_id = run["id"]
        store.set_run_status(WS, run_id, "running")
        question = store.suspend_run_for_input(
            WS, run_id, {"question": "Private question?", "options": [], "call_id": "ask"}, {"next_step": 1},
        )
        input_id = question["payload"]["input_id"]
        old = "2020-01-01T00:00:00+00:00"
        store.connection.execute("UPDATE run_inputs SET created_at = ? WHERE id = ?", (old, input_id))
        approvals = []
        for _ in range(6):
            other_run = new_run()
            approval = store.create_approval(WS, other_run["id"], {"arguments": {"command": "private"}})
            store.set_run_status(WS, other_run["id"], "waiting_for_approval")
            approvals.append((approval["id"], other_run["id"], other_run["thread_id"]))
        same_time = "2021-01-01T00:00:00+00:00"
        store.connection.execute("UPDATE approvals SET created_at = ? WHERE workspace_id = ?", (same_time, WS))
        # A stale request row and a waiting status without a request are both ineligible.
        stale = new_run()["id"]
        store.create_approval(WS, stale, {})
        store.set_run_status(WS, stale, "failed")
        store.set_run_status(WS, new_run()["id"], "waiting_for_input")

        events = store.list_events(WS, run_id)
        expected_question = dict(thread_id=run["thread_id"], run_id=run_id, kind="question",
                                 request_id=input_id, requested_at=old)
        expected_approvals = [
            dict(thread_id=thread_id, run_id=owner, kind="approval", request_id=request, requested_at=same_time)
            for request, owner, thread_id in sorted(approvals)
        ]
        assert get_index() == get_index() == {"items": [expected_question, *expected_approvals[:4]], "total": 7}
        assert get_index(**cursor(expected_question)) == {"items": expected_approvals[:5], "total": 7}
        first = get_index(limit=2)
        assert first == {"items": [expected_question, expected_approvals[0]], "total": 7}
        boundary = cursor(first["items"][-1])
        assert get_index(limit=1, **boundary) == {"items": expected_approvals[1:2], "total": 7}
        assert get_index(limit=50, **boundary) == {"items": expected_approvals[1:], "total": 7}
        assert get_index(**cursor(expected_approvals[-1])) == {"items": [], "total": 7}
        other_page = client.get(PATH, headers={"X-Alcuin-Workspace": "ws_other"}, params=boundary)
        assert other_page.json() == {"items": [], "total": 0}
        path = preview_path(expected_question)
        preview = client.get(path, headers=HEADERS)
        assert "no-store" in preview.headers["cache-control"]
        assert preview.json() == {**expected_question, "origin_excerpt": "Private prompt", "question": "Private question?"}
        assert client.get(preview_path(expected_approvals[-1]), headers=HEADERS).json() == {
            **expected_approvals[-1], "origin_excerpt": "Private prompt",
        }
        assert client.get(path, headers={"X-Alcuin-Workspace": "ws_other"}).status_code == 404
        assert client.get(path.replace(run_id, approvals[0][1]), headers=HEADERS).status_code == 404
        assert client.get(path.replace("question", "approval"), headers=HEADERS).status_code == 404
        assert client.get(path.replace(input_id, "missing"), headers=HEADERS).status_code == 404
        assert store.list_events(WS, run_id) == events
        assert store.answer_run_input(WS, run_id, input_id, {"answer": "Private answer"})
        assert client.get(path, headers=HEADERS).status_code == 404
        assert get_index() == {"items": expected_approvals[:5], "total": 6}
        assert store.decide_approval(WS, expected_approvals[0]["request_id"], "denied", None)
        # Both first-page requests have left the queue, including the cursor row.
        assert get_index(limit=2, **boundary) == {"items": expected_approvals[1:3], "total": 5}
        assert client.get(preview_path(expected_approvals[0]), headers=HEADERS).status_code == 404
        assert get_index() == {"items": expected_approvals[1:], "total": 5}
        other = client.get(PATH, headers={"X-Alcuin-Workspace": "ws_other"})
        assert other.status_code == 200
        assert other.json() == {"items": [], "total": 0}

        session = client.post("/v1/embed/sessions", headers=HEADERS, json={
            "agent_id": "agt_operations", "origin": "http://localhost:3000",
        }).json()
        embed = {"Authorization": f"Bearer {session['token']}", "Origin": "http://localhost:3000"}
        assert client.get(PATH, headers=embed).status_code == 403
        active = preview_path(expected_approvals[-1])
        assert client.get(active, headers=embed).status_code == 403
        client.app.dependency_overrides[resolve_scope] = lambda: RequestScope(WS, allowed_actions=frozenset())
        assert client.get(PATH, headers=HEADERS, params=boundary).status_code == 403
        assert client.get(active, headers=HEADERS).status_code == 403


def test_task_question_and_approval_return_their_durable_owners():
    client, _ = question_client()
    with client:
        _, task = start_task_question(client)
        question, = task["clarifications"]
        fixture = _waiting_approval_fixture(client.app.state.store, with_labels=True)
        response = client.get(PATH, headers=HEADERS)
        assert response.status_code == 200
        assert response.json() == {"total": 2, "items": [
            dict(task_id=task["id"], thread_id=task["thread_id"], kind="question", run_id=question["run_id"],
                 request_id=question["id"], requested_at=question["created_at"]),
            dict(task_id=fixture["task"]["id"], thread_id=fixture["run"]["thread_id"], kind="approval",
                 run_id=fixture["run"]["id"], request_id=fixture["approval"]["id"],
                 requested_at=fixture["approval"]["created_at"]),
        ]}
        question_item, approval_item = response.json()["items"]
        assert client.get(preview_path(question_item), headers=HEADERS).json() == {
            **question_item, "origin_excerpt": task["goal"], "task_step_title": "Prepare a report",
            "question": "Who will read the report?",
        }
        approval_path = preview_path(approval_item)
        expected = {
            **approval_item, "origin_excerpt": fixture["task"]["goal"], "task_step_title": "Execute exactly once",
            "title": "Update record", "tool": "test.write", "approval_labels": {"zh": {"title": "更新记录"}},
        }
        assert client.get(approval_path, headers=HEADERS).json() == expected
        client.app.state.store.connection.execute(
            """UPDATE task_steps SET step_key = 'intervention-abc', input_json = '{"intervention_id":"abc"}',
               title = 'Internal follow-up' WHERE task_id = ?""", (fixture["task"]["id"],),
        )
        assert client.get(approval_path, headers=HEADERS).json() == {
            **expected, "task_step_title": "Apply follow-up instructions",
        }


def test_preview_redacts_before_truncation_and_rechecks_waiting_state():
    with make_client() as client:
        store = client.app.state.store
        thread = store.create_thread(WS, "agt_starter", "Private title", {})
        text = "🪴" * 239
        run = store.create_run(WS, thread["id"], thread["agent_version_id"], "Internal context",
                               message_parts=[{"type": "text", "text": text + "最后"}])
        store.create_approval(WS, run["id"], {
            "title": text + "test-provider-key", "tool": "Bearer hidden",
            "description": "Private description", "arguments": {"value": "Private value"},
            "approval_labels": {"en": {"title": "Confirm", "fields": {"value": "Private field"}},
                                "fr": {"title": "Private label"}},
        })
        store.set_run_status(WS, run["id"], "waiting_for_approval")
        item, = client.get(PATH, headers=HEADERS).json()["items"]
        path = preview_path(item)
        assert client.get(path, headers=HEADERS).json() == {
            **item, "origin_excerpt": text + "…", "title": "[REDACTED]", "tool": "[REDACTED]",
            "approval_labels": {"en": {"title": "Confirm"}},
        }
        store.set_run_status(WS, run["id"], "failed")
        assert client.get(path, headers=HEADERS).status_code == 404
