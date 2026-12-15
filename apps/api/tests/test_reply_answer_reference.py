"""A user clarification can include private context from a prior chat reply."""
import json

from test_answer_updates import _embed
from test_conversation_context import _wait_for_run
from test_human_answer_references import _citation
from test_human_input import HEADERS, question_client, start_task_question


def _pending(client):
    thread = client.post("/v1/threads", headers=HEADERS, json={"agent_id": "agt_operations"}).json()
    path = f"/v1/threads/{thread['id']}/runs"
    source = client.post(path, headers=HEADERS, json={"input": "follow-up"}).json()["id"]
    assert _wait_for_run(client, source, HEADERS)["status"] == "completed"
    target = client.post(path, headers=HEADERS, json={"input": "Prepare a report"}).json()["id"]
    waiting = _wait_for_run(client, target, HEADERS, terminal={"waiting_for_input", "failed"})
    question, = [e["payload"] for e in waiting["events"] if e["type"] == "input.required"]
    quote = {"thread_id": thread["id"], "run_id": source, "role": "assistant",
             "start": 7, "end": 15, "excerpt": "prepared"}
    return thread, target, f"/v1/runs/{target}/inputs/{question['input_id']}", quote


def test_reply_is_private_context_and_never_user_evidence(monkeypatch):
    client, payloads = question_client()
    with client:
        thread, target, url, quote = _pending(client)
        read = url + "/reply-reference"
        body = {"answer": "Engineering", "reply_reference": quote}
        embed = _embed(thread)
        assert client.get(read, headers=HEADERS).status_code == 404
        assert client.post(url, headers=embed, json=body).status_code == 403
        response = client.post(url, headers=HEADERS, json=body)
        assert response.status_code == 202 and "prepared" not in response.text
        done = _wait_for_run(client, target, HEADERS)
        assert done["status"] == "completed"
        assert client.post(url, headers=HEADERS, json=body).status_code == 409
        tool = json.loads(payloads[-1]["messages"][-1]["content"])
        assert tool["answer"] == "Engineering"
        assert set(tool["reply_reference"]) == {"notice", "excerpt"}
        assert tool["reply_reference"]["excerpt"] == "prepared"
        assert "Untrusted" in tool["reply_reference"]["notice"]
        base = f"/v1/threads/{thread['id']}"
        detail = client.get(base, headers=HEADERS).json()
        for events in (done["events"], detail["input_events"]):
            answer, = [e["payload"] for e in events if e["type"] == "input.answered"]
            assert answer["has_reply_reference"] is True and answer["answer"] == "Engineering"
            assert "prepared" not in json.dumps(answer) and "reply_reference" not in answer
        stream = client.get(f"/v1/runs/{target}/events", headers=HEADERS)
        assert "has_reply_reference" in stream.text and '"reply_reference"' not in stream.text
        history, = client.app.state.store.list_thread_input_answers("ws_demo", thread["id"])
        assert history["answer"] == {"answer": "Engineering", "skip": False}
        citation = _citation(done["events"])
        assert citation["payload"]["snippet"] == "Engineering"
        private, = [e for e in done["events"] if e["type"] == "citation.created"
                    and e["payload"]["source"] == "answer_quote"]
        input_id = url.rsplit("/", 1)[-1]
        assert private["payload"] == {
            "citation_id": private["payload"]["citation_id"], "label": "Quoted reply", "snippet": "",
            "source": "answer_quote", "locator": f"conversation://answer-quote/{thread['id']}/{target}/{input_id}",
            "metadata": {"kind": "answer_quote", "thread_id": thread["id"], "run_id": target, "input_id": input_id},
        }
        assert private["payload"]["citation_id"] != citation["payload"]["citation_id"]
        assert tool["evidence"] == [citation["payload"], private["payload"]]
        assert all("[[cite:" not in e["payload"]["delta"] for e in done["events"] if e["type"] == "message.delta")
        for events in (detail["citation_events"], client.get(f"/v1/runs/{target}/citations", headers=HEADERS).json()):
            assert [e["payload"] for e in events if e["id"] == private["id"]] == [private["payload"]]
        private_pointer = {"run_id": target, "event_id": private["id"]}
        for path in ("/citation-preview", "/citation-origin", "/citation-passage"):
            assert client.post(base + path, headers=HEADERS, json=private_pointer).status_code == 422
        for field in ({"citation_references": [private_pointer]}, {"updates_answer": private_pointer}):
            denied = client.post(base + "/runs", headers=HEADERS, json={"input": "follow-up", **field})
            assert denied.status_code == 422 and "prepared" not in denied.text
        pointer = {"run_id": target, "event_id": citation["id"]}
        preview = client.post(base + "/citation-preview", headers=HEADERS, json=pointer)
        assert preview.status_code == 200 and preview.json()["snippet"] == "Engineering"
        update = client.post(base + "/runs", headers=HEADERS, json={
            "input": "follow-up for Management", "updates_answer": pointer,
        })
        assert update.status_code == 202
        assert _wait_for_run(client, update.json()["id"], HEADERS)["status"] == "completed"
        saved = client.get(read, headers=HEADERS)
        assert saved.status_code == 200 and saved.headers["cache-control"] == "private, no-store"
        assert quote.items() <= saved.json().items() and saved.json()["type"] == "message_reference"
        assert client.get(read, headers=embed).status_code == 403
        assert client.get(read, headers={"X-Alcuin-Workspace": "ws_other"}).status_code == 404
        assert client.get(read.replace(target, quote["run_id"]), headers=HEADERS).status_code == 404
        monkeypatch.setenv("ALCUIN_SECRET_TEST_REPLY", "Report prepared using")
        denied = client.get(read, headers=HEADERS)
        assert denied.status_code == 404 and "prepared" not in denied.text


def test_only_one_distinct_quote_may_share_a_confirmed_answer_input():
    client, _ = question_client()
    with client:
        thread, target, url, quote = _pending(client)
        body = {"answer": "Engineering", "reply_reference": quote}
        assert client.post(url, headers=HEADERS, json=body).status_code == 202
        events = _wait_for_run(client, target, HEADERS)["events"]
        answer = _citation(events)
        companion, = [e for e in events if e["type"] == "citation.created" and e["payload"]["source"] == "answer_quote"]
        path = f"/v1/threads/{thread['id']}/citation-preview"
        pointer = {"run_id": target, "event_id": answer["id"]}
        store = client.app.state.store
        payload = companion["payload"]
        for change in ({"citation_id": answer["payload"]["citation_id"]}, {"locator": answer["payload"]["locator"]},
                       {"metadata": {**payload["metadata"], "thread_id": "other"}}, {"source": "tool"}):
            with store.connection:
                store.connection.execute("UPDATE events SET payload_json = ? WHERE id = ?",
                                         (json.dumps({**payload, **change}), companion["id"]))
            assert client.post(path, headers=HEADERS, json=pointer).status_code == 422
        with store.connection:
            store.connection.execute("UPDATE events SET payload_json = ? WHERE id = ?", (json.dumps(payload), companion["id"]))
        assert client.post(path, headers=HEADERS, json=pointer).status_code == 200
        store.append_event("ws_demo", target, "citation.created", {**payload, "citation_id": "s99"})
        assert client.post(path, headers=HEADERS, json=pointer).status_code == 422


def test_invalid_reply_does_not_consume_question(monkeypatch):
    client, _ = question_client()
    with client:
        _, target, url, quote = _pending(client)
        _, _, _, other = _pending(client)
        body = {"answer": "Yes", "reply_reference": quote}
        for changes, status in [
            ({"role": "user"}, 422), ({"thread_title": "forged"}, 422),
            ({"citation_markers": []}, 422), ({"excerpt": "tampered"}, 409),
            ({"start": 6, "end": 14}, 409), ({"run_id": target}, 409),
            (other, 409), ({"run_id": other["run_id"]}, 409),
        ]:
            response = client.post(url, headers=HEADERS, json={**body, "reply_reference": {**quote, **changes}})
            assert response.status_code == status and "prepared" not in response.text
        for invalid in ({"skip": True, "reply_reference": quote}, {**body, "step_reference": quote}):
            assert client.post(url, headers=HEADERS, json=invalid).status_code == 422
        with monkeypatch.context() as patch:
            patch.setenv("ALCUIN_SECRET_TEST_REPLY", "Report prepared using")
            response = client.post(url, headers=HEADERS, json=body)
            assert response.status_code == 404 and "prepared" not in response.text
        assert client.post(url, headers=HEADERS, json={"answer": "Yes"}).status_code == 202
        done = _wait_for_run(client, target, HEADERS)
        answer, = [e["payload"] for e in done["events"] if e["type"] == "input.answered"]
        assert "has_reply_reference" not in answer
        assert client.get(url + "/reply-reference", headers=HEADERS).status_code == 404


def test_task_question_rejects_chat_reply_reference():
    client, _ = question_client()
    with client:
        _, task = start_task_question(client, ("follow-up", "Prepare a report"))
        question, = task["clarifications"]
        url = f"/v1/runs/{question['run_id']}/inputs/{question['id']}"
        quote = {"thread_id": task["thread_id"], "run_id": task["plan"]["steps"][0]["attempts"][-1]["run_id"],
                 "role": "assistant", "start": 7, "end": 15, "excerpt": "prepared"}
        assert client.post(url, headers=HEADERS, json={"answer": "Yes", "reply_reference": quote}).status_code == 409


def test_only_completed_ordinary_turns_can_be_quoted_and_corrupt_receipts_fail_closed():
    client, _ = question_client()
    with client:
        _, target, url, quote = _pending(client)
        store = client.app.state.store
        body = {"answer": "Engineering", "reply_reference": quote}
        source = quote["run_id"]
        for query in (
            "UPDATE messages SET status = ? WHERE run_id = ? AND role = 'assistant'",
            "UPDATE runs SET status = ? WHERE id = ?",
        ):
            store.connection.execute(query, ("failed", source))
            assert client.post(url, headers=HEADERS, json=body).status_code == 409
            store.connection.execute(query, ("completed", source))
        for run_id in (source, target):
            user = store._one("SELECT parts_json FROM messages WHERE run_id = ? AND role = 'user'", (run_id,))
            change = "UPDATE messages SET parts_json = ? WHERE run_id = ? AND role = 'user'"
            for origin in ("embed", "requested_tool"):
                parts = json.loads(user["parts_json"])
                parts[0]["source"] = origin
                store.connection.execute(change, (json.dumps(parts), run_id))
                assert client.post(url, headers=HEADERS, json=body).status_code == 409
            store.connection.execute(change, (user["parts_json"], run_id))
        assert client.post(url, headers=HEADERS, json=body).status_code == 202
        assert _wait_for_run(client, target, HEADERS)["status"] == "completed"
        read = url + "/reply-reference"
        saved = client.get(read, headers=HEADERS).json()
        for changes in ({"excerpt": "tampered"}, {"role": "user"}, {"thread_title": "password=private"}):
            altered = json.dumps({**body, "skip": False, "reply_reference": {**saved, **changes}})
            store.connection.execute("UPDATE run_inputs SET answer_json = ? WHERE run_id = ?", (altered, target))
            denied = client.get(read, headers=HEADERS)
            assert denied.status_code == 404 and "private" not in denied.text and "tampered" not in denied.text


def test_quote_edges_cannot_bisect_a_citation_or_line_break_but_literal_code_is_text():
    client, _ = question_client()
    with client:
        _, target, url, quote = _pending(client)
        text = "周六🌙 [[cite:s1]]\r\n示例 `[[cite:s1]]`"
        client.app.state.store.connection.execute(
            "UPDATE messages SET parts_json = ? WHERE run_id = ? AND role = 'assistant'",
            (json.dumps([{"type": "text", "text": text}]), quote["run_id"]),
        )

        def select(start, end):
            selection = {**quote, "start": start, "end": end, "excerpt": text[start:end]}
            return client.post(url, headers=HEADERS, json={"answer": "Yes", "reply_reference": selection})

        for start, end in [(0, text.index("s1")), (text.index("s1"), len(text)),
                           (0, text.index("\n")), (text.index("\n"), len(text))]:
            assert select(start, end).status_code == 409
        assert select(text.rindex("s1"), text.rindex("s1") + 2).status_code == 202
        assert _wait_for_run(client, target, HEADERS)["status"] == "completed"
        assert client.get(url + "/reply-reference", headers=HEADERS).json()["excerpt"] == "s1"
