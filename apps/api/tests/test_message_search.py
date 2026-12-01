import time
from datetime import datetime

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
            {**shared, "role": "assistant", "created_at": assistant["created_at"], "excerpt": "answer " + token},
            {**shared, "role": "user", "created_at": run["created_at"], "excerpt": "…" + "甲" * 64 + token + "乙" * 64 + "…"},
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
