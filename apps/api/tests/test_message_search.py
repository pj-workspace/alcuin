import json
import time
from datetime import datetime

from alcuin_api.evidence import RunCitationRegistry
from alcuin_api.security import issue_embed_token
from alcuin_core.contracts import EmbedClaims
from test_api import make_client


def test_search_saved_visible_parts_with_literal_match_and_navigation():
    with make_client() as client:
        store = client.app.state.store
        thread = store.create_thread("ws_demo", "agt_starter", "Conversation", {})
        token = "针%_?\\X"
        run = store.create_run(
            "ws_demo", thread["id"], thread["agent_version_id"], "private-runtime-input",
            message_parts=[
                {"type": "text", "text": "甲" * 150 + token[:-1]},
                {"type": "text", "text": token[-1] + "乙" * 150},
            ],
        )
        store.append_event("ws_demo", run["id"], "reasoning.delta", {"delta": "private-reasoning"})
        assistant = store.finalize_run_with_assistant_message(
            "ws_demo", run["id"], "completed",
            [{"type": "text", "text": "answer " + token},
             {"type": "attachment", "name": "private-filename"}],
            estimated_tokens=4,
        )

        def search(query, headers=None):
            return client.post("/v1/search/messages", json={"query": query}, headers=headers or {"X-Alcuin-Workspace": "ws_demo"})

        assert client.get("/v1/search/messages").status_code == 405
        result = search(token.lower())
        assert result.status_code == 200
        assert "no-store" in result.headers["cache-control"]
        shared = {"thread_id": thread["id"], "thread_title": "Conversation", "run_id": run["id"]}
        assert result.json() == [
            {**shared, "role": "assistant", "start": 0, "end": 7 + len(token), "created_at": assistant["created_at"], "excerpt": "answer " + token},
            {**shared, "role": "user", "start": 86, "end": 214 + len(token), "created_at": run["created_at"], "excerpt": "…" + "甲" * 64 + token + "乙" * 64 + "…"},
        ]
        assert all(datetime.fromisoformat(row["created_at"]).utcoffset() is not None for row in result.json())
        assert search("甲" * 150).json()[0]["excerpt"] == "甲" * 150 + token + "乙" * (64 - len(token)) + "…"
        assert search("乙" * 150).json()[0]["excerpt"] == "…" + "甲" * (64 - len(token)) + token + "乙" * 150
        assert search(token, {"X-Alcuin-Workspace": "ws_other"}).json() == []
        for term in ["private", "针AA", " ", "\x00"]:
            assert search(term).json() == []
        assert search("x" * 201).status_code == 422
        now = int(time.time())
        bearer = issue_embed_token(EmbedClaims(
            workspace_id="ws_demo", agent_id="agt_starter", agent_version_id=thread["agent_version_id"],
            origin="http://localhost:3000", allowed_actions=["thread:create"],
            issued_at=now, expires_at=now + 60,
        ))
        assert search(token, {"Authorization": f"Bearer {bearer}", "Origin": "http://localhost:3000"}).status_code == 403


def test_cap_applies_after_match_and_returns_latest_messages_first():
    with make_client() as client:
        store = client.app.state.store
        thread = store.create_thread("ws_demo", "agt_starter", "History", {})
        older = store.create_thread("ws_demo", "agt_starter", "Older conversation", {})
        older_run = store.create_run("ws_demo", older["id"], older["agent_version_id"], "common")
        runs = []
        for index in range(33):
            content = "common old-only" if index == 0 else f"common {index}"
            run = store.create_run("ws_demo", thread["id"], thread["agent_version_id"], content)
            store.finalize_assistant_message("ws_demo", run["id"], "completed", "Done", 1)
            runs.append(run["id"])

        headers = {"X-Alcuin-Workspace": "ws_demo"}
        response = client.post("/v1/search/messages", json={"query": "common"}, headers=headers)
        assert [row["run_id"] for row in response.json()] == list(reversed(runs[-30:]))
        oldest = client.post("/v1/search/messages", json={"query": "old-only"}, headers=headers)
        assert [row["run_id"] for row in oldest.json()] == runs[:1]
        def scoped(thread_id, workspace="ws_demo"):
            return client.post("/v1/search/messages", headers={"X-Alcuin-Workspace": workspace},
                               json={"query": "common", "thread_id": thread_id})

        assert [row["run_id"] for row in scoped(older["id"]).json()] == [older_run["id"]]
        for response in [scoped("missing"), scoped(older["id"], "ws_other")]:
            assert response.status_code == 200
            assert response.json() == []
        for invalid in [None, "", " ", "\x00", "x" * 201, 42]:
            assert scoped(invalid).status_code == 422


def test_quote_saved_text_is_canonical_private_to_preview_and_shared_exactly_as_selected(monkeypatch):
    monkeypatch.setenv("ALCUIN_SECRET_OVERLAP_TEST", "ababa")
    with make_client() as client:
        store = client.app.state.store
        source = store.create_thread("ws_demo", "agt_starter", "Source", {})
        destination = store.create_thread("ws_demo", "agt_starter", "Destination", {})
        original = store.create_run(
            "ws_demo", source["id"], source["agent_version_id"], "runtime-only",
            message_parts=[
                {"type": "text", "text": "before🚀"},
                {"type": "text", "text": "选中after"},
            ],
        )
        store.finalize_assistant_message("ws_demo", original["id"], "failed", "unfinished", 1)
        pointer = dict(thread_id=source["id"], run_id=original["id"], role="user", start=6, end=9)
        headers = {"X-Alcuin-Workspace": "ws_demo"}
        preview = "/v1/search/messages/preview"
        runs = f"/v1/threads/{destination['id']}/runs"
        response = client.post(preview, json=pointer, headers=headers)
        assert response.status_code == 200
        assert "no-store" in response.headers["cache-control"]
        snapshot = {**pointer, "type": "message_reference", "thread_title": "Source",
                    "created_at": original["created_at"], "excerpt": "🚀选中"}
        assert response.json() == snapshot
        context = "/v1/search/messages/context"
        for bad in [
            {**pointer, "role": "assistant"}, {**pointer, "end": 90},
            {**pointer, "thread_id": destination["id"]},
        ]:
            assert client.post(preview, json=bad, headers=headers).status_code == 404
            assert client.post(context, json=bad, headers=headers).status_code == 404
        assert client.post(preview, json=pointer, headers={"X-Alcuin-Workspace": "ws_other"}).status_code == 404
        assert client.post(context, json=pointer, headers={"X-Alcuin-Workspace": "ws_other"}).status_code == 404
        for bad in [{**pointer, "start": True}, {**pointer, "excerpt": "spoofed"}, {**pointer, "end": 1300}]:
            assert client.post(preview, json=bad, headers=headers).status_code == 422
        credential = store.create_run(
            "ws_demo", source["id"], source["agent_version_id"], "saved test-provider-key text abababa🚀",
        )
        public_search = client.post("/v1/search/messages", headers=headers, json={"query": "saved"})
        assert any(row["run_id"] == credential["id"] for row in public_search.json())
        selection = client.post("/v1/search/messages", headers=headers, json={"query": "saved", "quotable_only": True})
        assert selection.json() == []
        for start, end in [(6, 23), (6, 10), (12, 23), (34, 36)]:
            protected = {**pointer, "run_id": credential["id"], "start": start, "end": end}
            assert client.post(preview, json=protected, headers=headers).status_code == 404
            assert client.post(context, json=protected, headers=headers).status_code == 404
        for start, end, expected in [(0, 6, "saved "), (23, 29, " text "), (36, 37, "🚀")]:
            adjacent = {**pointer, "run_id": credential["id"], "start": start, "end": end}
            assert client.post(preview, json=adjacent, headers=headers).json()["excerpt"] == expected
        sensitive_title = store.create_thread("ws_demo", "agt_starter", "ababa" * 24, {})
        other = store.create_run("ws_demo", sensitive_title["id"], sensitive_title["agent_version_id"], "OK")
        other_pointer = {**pointer, "thread_id": sensitive_title["id"], "run_id": other["id"], "start": 0, "end": 2}
        assert client.post(preview, json=other_pointer, headers=headers).json()["thread_title"] == "[REDACTED]"
        selection = client.post("/v1/search/messages", headers=headers, json={"query": "OK", "quotable_only": True})
        assert selection.json()[0]["thread_title"] == "[REDACTED]"
        store.finalize_assistant_message("ws_demo", other["id"], "completed", "boundary" + "x" * 62 + "ababa", 5)
        edges = client.post("/v1/search/messages", headers=headers, json={"query": "boundary", "quotable_only": True})
        assert edges.json() == []
        payload = {"input": "Compare", "message_references": [pointer]}
        for overrides in [{"input": " "}, {"message_references": [pointer, pointer]},
                          {"message_references": [pointer] * 5}]:
            assert client.post(runs, json={**payload, **overrides}, headers=headers).status_code == 422
        now = int(time.time())
        token = issue_embed_token(EmbedClaims(
            workspace_id="ws_demo", agent_id="agt_starter", agent_version_id=source["agent_version_id"],
            origin="http://localhost:3000", allowed_actions=["run:read", "run:create"],
            issued_at=now, expires_at=now + 60,
        ))
        embed = {"Authorization": f"Bearer {token}", "Origin": "http://localhost:3000"}
        assert client.post(preview, json=pointer, headers=embed).status_code == 403
        assert client.post(context, json=pointer, headers=embed).status_code == 403
        assert client.post(runs, json=payload, headers=embed).status_code == 403
        assert client.post(runs, json=payload, headers=headers).status_code == 202
        shared = client.get(f"/v1/threads/{destination['id']}", headers=embed)
        assert shared.status_code == 200
        assert shared.json()["messages"][0]["parts"] == [{"type": "text", "text": "Compare"}, snapshot]
        assert "runtime-only" not in shared.text and "before🚀" not in shared.text


def test_unicode_search_offsets_select_the_same_excerpt_as_preview():
    with make_client() as client:
        store = client.app.state.store
        thread = store.create_thread("ws_demo", "agt_starter", "Unicode", {})
        before, after = "İ🚀" * 100, "…结尾" * 100
        needle = "Google.*"
        text = before + needle + after
        run = store.create_run("ws_demo", thread["id"], thread["agent_version_id"], text)
        headers = {"X-Alcuin-Workspace": "ws_demo"}
        result = client.post("/v1/search/messages", json={"query": needle.lower()}, headers=headers)
        hit, = result.json()
        assert hit["start"] == len(before) - 64
        assert hit["end"] == len(before) + len(needle) + 64
        expected = text[hit["start"]:hit["end"]]
        assert hit["excerpt"] == "…" + expected + "…"
        pointer = {key: hit[key] for key in ("thread_id", "run_id", "role", "start", "end")}
        assert pointer["run_id"] == run["id"]
        assert client.post("/v1/search/messages/preview", json=pointer, headers=headers).json()["excerpt"] == expected


def test_quotable_filter_keeps_saved_partial_answers_in_normal_search():
    with make_client() as client:
        store = client.app.state.store
        thread = store.create_thread("ws_demo", "agt_starter", "Partial answers", {})
        runs = {}
        for status in ("completed", "failed", "cancelled"):
            run = store.create_run("ws_demo", thread["id"], thread["agent_version_id"], "shared question")
            store.finalize_assistant_message("ws_demo", run["id"], status, "shared answer", 2)
            runs[status] = run["id"]
        headers = {"X-Alcuin-Workspace": "ws_demo"}
        def search(**options):
            response = client.post("/v1/search/messages", headers=headers, json={"query": "shared", **options})
            assert response.status_code == 200
            return {(row["run_id"], row["role"]) for row in response.json()}
        normal = {(run_id, role) for run_id in runs.values() for role in ("user", "assistant")}
        assert search() == search(quotable_only=False) == normal
        assert search(quotable_only=True) == (
            {(run_id, "user") for run_id in runs.values()} | {(runs["completed"], "assistant")}
        )


def test_quote_whole_short_messages_and_keep_long_or_navigation_excerpts_bounded():
    with make_client() as client:
        store = client.app.state.store
        thread = store.create_thread("ws_demo", "agt_starter", "Handoff", {})
        headers = {"X-Alcuin-Workspace": "ws_demo"}
        short_en = "Handoff: " + "review " * 16 + "the change that appeared yesterday."
        short_zh = "交接" + "🚀中" * 119
        long_text = short_zh + "尾"
        protected = "private handoff " + "x" * 100 + "test-provider-key"
        runs = {}
        for text in (short_en, short_zh, long_text, protected):
            run = store.create_run("ws_demo", thread["id"], thread["agent_version_id"], text)
            store.finalize_assistant_message("ws_demo", run["id"], "completed", "Done", 1)
            runs[text] = run["id"]

        def results(query, selecting):
            response = client.post("/v1/search/messages", headers=headers,
                                   json={"query": query, "quotable_only": selecting})
            assert response.status_code == 200
            return {row["run_id"]: row for row in response.json()}

        for query, text in [("Handoff:", short_en), ("交接", short_zh)]:
            hit = results(query, True)[runs[text]]
            assert (hit["start"], hit["end"], hit["excerpt"]) == (0, len(text), text)
            pointer = {key: hit[key] for key in ("thread_id", "run_id", "role", "start", "end")}
            assert client.post("/v1/search/messages/preview", json=pointer, headers=headers).json()["excerpt"] == text
            navigation = results(query, False)[runs[text]]
            assert navigation["excerpt"] == text[:len(query) + 64] + "…"
        long = results("交接", True)[runs[long_text]]
        assert (long["start"], long["end"], long["excerpt"]) == (0, 66, long_text[:66] + "…")
        assert runs[protected] in results("private handoff", False)
        assert runs[protected] not in results("private handoff", True)


def test_context_bounds_unicode_and_stops_at_nearest_credential(monkeypatch):
    monkeypatch.setenv("ALCUIN_SECRET_OVERLAP_TEST", "ababa")
    with make_client() as client:
        store = client.app.state.store
        thread = store.create_thread("ws_demo", "agt_starter", "ababa", {})
        headers = {"X-Alcuin-Workspace": "ws_demo"}
        selected = "👩‍💻选"
        for left, right, before, after in [
            ("🚀" * 801, "乙" * 801, "🚀" * 800, "乙" * 800),
            ("ababa" + "🚀" * 798, "乙" * 798 + "ababa", "🚀" * 798, "乙" * 798),
            ("ababa🚀abababa近", "近ababa🚀ababa", "近", "近"),
            ("ababa", "ababa", "", ""),
            ("🚀", "尾", "🚀", "尾"),
        ]:
            run = store.create_run("ws_demo", thread["id"], thread["agent_version_id"], left + selected + right)
            store.finalize_assistant_message("ws_demo", run["id"], "completed", "Done", 1)
            pointer = dict(thread_id=thread["id"], run_id=run["id"], role="user",
                           start=len(left), end=len(left) + len(selected))
            result = client.post("/v1/search/messages/context", json=pointer, headers=headers)
            preview = client.post("/v1/search/messages/preview", json=pointer, headers=headers)
            assert result.status_code == preview.status_code == 200
            assert "no-store" in result.headers["cache-control"]
            assert result.json() == dict(
                reference=preview.json(), before=before, after=after, citation_markers=[], context_markers=[],
                has_earlier=len(left) > len(before), has_later=len(right) > len(after),
            )
            assert preview.json()["excerpt"] == selected
            assert "ababa" not in result.text


def test_reply_and_quote_paths_protect_signing_and_operator_secrets(monkeypatch):
    signing, operator = "test-signing-value", "test-operator-value"
    monkeypatch.setenv("ALCUIN_SIGNING_SECRET", signing)
    monkeypatch.setenv("ALCUIN_OPERATOR_API_KEY", operator)
    with make_client() as client:
        store = client.app.state.store
        headers = {"X-Alcuin-Workspace": "ws_demo"}
        search = "/v1/search/messages"
        for secret in (signing, operator):
            thread = store.create_thread("ws_demo", "agt_starter", secret, {})
            run = store.create_run("ws_demo", thread["id"], thread["agent_version_id"], "Question")
            text = secret + "前🚀后" + secret
            store.finalize_assistant_message("ws_demo", run["id"], "completed", text, 1)
            runs = f"/v1/threads/{thread['id']}/runs"
            assert client.get(f"{runs}/{run['id']}/reply", headers=headers).status_code == 404
            pointer = dict(thread_id=thread["id"], run_id=run["id"], role="assistant",
                           start=len(secret) + 1, end=len(secret) + 2)
            for start, end in [(0, len(secret)), (len(secret) - 1, len(secret) + 1)]:
                protected = {**pointer, "start": start, "end": end}
                for route in ("preview", "context"):
                    assert client.post(f"{search}/{route}", json=protected, headers=headers).status_code == 404
                payload = {"input": "Compare", "message_references": [protected]}
                assert client.post(runs, json=payload, headers=headers).status_code == 404

            context = client.post(f"{search}/context", json=pointer, headers=headers).json()
            assert context["reference"]["excerpt"] == "🚀"
            assert context["reference"]["thread_title"] == "[REDACTED]"
            assert (context["before"], context["after"]) == ("前", "后")
            assert context["has_earlier"] and context["has_later"]
            query = {"thread_id": thread["id"], "quotable_only": True}
            assert client.post(search, json={**query, "query": "🚀"}, headers=headers).json() == []
            safe = client.post(search, json={**query, "query": "Question"}, headers=headers).json()
            assert safe[0]["thread_title"] == "[REDACTED]"


def test_context_returns_only_complete_assistant_citations_relative_to_the_selection():
    with make_client() as client:
        store = client.app.state.store
        thread = store.create_thread("ws_demo", "agt_starter", "Sources", {})
        before = "[[cite:before]] `"
        prefix = "[[cite:code]]` 🚀见"
        marker = "[[cite:s1]]"
        selected = prefix + marker
        text = before + selected + " [[cite:after]]"
        run = store.create_run("ws_demo", thread["id"], thread["agent_version_id"], text)
        store.finalize_assistant_message("ws_demo", run["id"], "completed", text, 1)
        pointer = dict(thread_id=thread["id"], run_id=run["id"], role="assistant",
                       start=len(before), end=len(before) + len(selected))
        headers = {"X-Alcuin-Workspace": "ws_demo"}
        context = "/v1/search/messages/context"
        assert client.post(context, json=pointer, headers={"X-Alcuin-Workspace": "ws_other"}).status_code == 404
        result = client.post(context, json=pointer, headers=headers)
        assert result.status_code == 200
        assert result.json()["reference"]["excerpt"] == selected
        assert result.json()["citation_markers"] == [
            {"start": len(prefix), "end": len(selected), "citation_id": "s1"},
        ]
        markers = [
            {"start": 0, "end": len("[[cite:before]]"), "citation_id": "before"},
            {"start": len(before + prefix), "end": pointer["end"], "citation_id": "s1"},
            {"start": pointer["end"] + 1, "end": len(text), "citation_id": "after"},
        ]
        assert result.json()["context_markers"] == markers
        preview = client.post("/v1/search/messages/preview", json=pointer, headers=headers)
        assert preview.json() == result.json()["reference"]
        assert "citation_markers" not in preview.json()
        for change in [{"role": "user"}, {"end": pointer["end"] - 1}]:
            response = client.post(context, json={**pointer, **change}, headers=headers)
            assert response.status_code == 200
            assert response.json()["citation_markers"] == []
            assert response.json()["context_markers"] == ([] if change.get("role") == "user" else markers)


def test_quoted_code_without_its_fence_keeps_literal_markers_in_model_input():
    with make_client() as client:
        store = client.app.state.store
        source = store.create_thread("ws_demo", "agt_starter", "Source", {})
        run = store.create_run("ws_demo", source["id"], source["agent_version_id"], "Example")
        code = 'print("[[cite:s1]]")'
        prefix = "🚀\n\n~~~python\n"
        body = prefix + code + "\n~~~\n\nClaim [[cite:s1]]"
        store.finalize_assistant_message("ws_demo", run["id"], "completed", body, 1)
        pointer = dict(thread_id=source["id"], run_id=run["id"], role="assistant", start=len(prefix))
        headers = {"X-Alcuin-Workspace": "ws_demo"}
        for end in (len(prefix) + len(code), len(body)):
            destination = store.create_thread("ws_demo", "agt_starter", "Destination", {})
            path = f"/v1/threads/{destination['id']}"
            selection = {**pointer, "end": end}
            data = {"input": "Explain", "message_references": [selection]}
            forged = {**data, "message_references": [{**selection, "citation_markers": []}]}
            assert client.post(path + "/runs", json=forged, headers=headers).status_code == 422
            response = client.post(path + "/runs", json=data, headers=headers)
            assert response.status_code == 202
            messages = client.get(path, headers=headers).json()["messages"]
            part = next(m for m in reversed(messages) if m["role"] == "user")["parts"][-1]
            assert part["excerpt"] == body[len(prefix):end]
            assert len(part["citation_markers"]) == int(end == len(body))
            result = RunCitationRegistry("new").register_references([part])
            assert result.citation_events[0]["snippet"] == part["excerpt"]
            model = json.loads(result.model_content.split("JSON:\n", 1)[1])
            assert model["evidence"][0]["snippet"] == part["excerpt"].replace("Claim [[cite:s1]]", "Claim ")
