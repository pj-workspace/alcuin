from test_api import make_client
from test_human_input import question_client, start_task_question
from test_task_hardening_races import _waiting_approval_fixture

PATH = "/v1/pending-requests"
WS = "ws_demo"
HEADERS = {"X-Alcuin-Workspace": WS}


def test_pending_requests_are_bounded_scoped_and_read_only():
    with make_client() as client:
        store = client.app.state.store

        def new_run():
            thread = store.create_thread(WS, "agt_starter", "Private title", {})
            return store.create_run(WS, thread["id"], thread["agent_version_id"], "Private prompt")

        def get_index():
            response = client.get(PATH, headers=HEADERS)
            assert response.status_code == 200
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
        assert store.list_events(WS, run_id) == events
        assert store.answer_run_input(WS, run_id, input_id, {"answer": "Private answer"})
        assert get_index() == {"items": expected_approvals[:5], "total": 6}
        assert store.decide_approval(WS, expected_approvals[0]["request_id"], "denied", None)
        assert get_index() == {"items": expected_approvals[1:], "total": 5}
        other = client.get(PATH, headers={"X-Alcuin-Workspace": "ws_other"})
        assert other.status_code == 200
        assert other.json() == {"items": [], "total": 0}

        session = client.post("/v1/embed/sessions", headers=HEADERS, json={
            "agent_id": "agt_operations", "origin": "http://localhost:3000",
        }).json()
        assert client.get(PATH, headers={
            "Authorization": f"Bearer {session['token']}", "Origin": "http://localhost:3000",
        }).status_code == 403


def test_task_question_and_approval_return_their_durable_owners():
    client, _ = question_client()
    with client:
        _, task = start_task_question(client)
        question, = task["clarifications"]
        fixture = _waiting_approval_fixture(client.app.state.store)
        response = client.get(PATH, headers=HEADERS)
        assert response.status_code == 200
        assert response.json() == {"total": 2, "items": [
            dict(task_id=task["id"], thread_id=task["thread_id"], kind="question", run_id=question["run_id"],
                 request_id=question["id"], requested_at=question["created_at"]),
            dict(task_id=fixture["task"]["id"], thread_id=fixture["run"]["thread_id"], kind="approval",
                 run_id=fixture["run"]["id"], request_id=fixture["approval"]["id"],
                 requested_at=fixture["approval"]["created_at"]),
        ]}
