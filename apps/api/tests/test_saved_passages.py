import json
import time
from datetime import datetime

from alcuin_api.security import issue_embed_token
from alcuin_core.contracts import EmbedClaims
from test_api import make_client

SAVE = "/v1/saved-passages"
SEARCH = SAVE + "/search"
WS = "ws_demo"


def reply(client, text, title="History", status="completed"):
    client.headers.update({"X-Alcuin-Workspace": WS})
    store = client.app.state.store
    thread = store.create_thread(WS, "agt_starter", title, {})
    run = store.create_run(WS, thread["id"], thread["agent_version_id"], "private input")
    message = store.finalize_run_with_assistant_message(
        WS, run["id"], status, [
            {"type": "text", "text": text[:3]}, {"type": "text", "text": text[3:]},
        ], estimated_tokens=1,
    )
    return dict(thread_id=thread["id"], run_id=run["id"], role="assistant",
                start=0, end=len(text)), message


def test_save_idempotent_exact_unicode_with_real_markers_only_and_no_copied_text():
    with make_client() as client:
        selected = "  🚀中文 `[[cite:code]]` [[cite:s1]] \n"
        pointer, message = reply(client, "前" + selected + "后")
        pointer.update(start=1, end=1 + len(selected))
        result = client.post(SAVE, json=pointer)
        assert result.status_code == 200
        assert result.headers["cache-control"] == "private, no-store"
        item = result.json()
        assert datetime.fromisoformat(item["saved_at"]).tzinfo is not None
        start = selected.index("[[cite:s1]]")
        assert item == {
            **pointer, "id": item["id"], "saved_at": item["saved_at"], "excerpt": selected,
            "created_at": message["created_at"], "thread_title": "History",
            "citation_markers": [{"start": start, "end": start + len("[[cite:s1]]"), "citation_id": "s1"}],
        }
        assert client.post(SAVE, json=pointer).json() == item
        store = client.app.state.store
        rows = store.connection.execute("SELECT * FROM saved_passages").fetchall()
        assert len(rows) == 1 and "中文" not in str(rows) and "History" not in str(rows)
        result = client.post(SEARCH, json={})
        assert result.headers["cache-control"] == "private, no-store"
        assert result.json() == {"items": [item], "next_cursor": None}
        removed = client.delete(f"{SAVE}/{item['id']}")
        assert removed.status_code == 204 and not removed.content
        assert removed.headers["cache-control"] == "private, no-store"
        assert client.post(SEARCH, json={}).json()["items"] == []
        assert client.post("/v1/search/messages/preview", json=pointer).json()["excerpt"] == selected


def test_workspace_and_embed_isolation():
    with make_client() as client:
        pointer, message = reply(client, "private reply")
        item = client.post(SAVE, json=pointer).json()
        other = {"X-Alcuin-Workspace": "ws_other"}
        assert client.post(SAVE, json=pointer, headers=other).status_code == 404
        assert client.post(SEARCH, json={}, headers=other).json()["items"] == []
        path = f"{SAVE}/{item['id']}"
        assert client.delete(path, headers=other).status_code == 404
        now = int(time.time())
        token = issue_embed_token(EmbedClaims(
            workspace_id=WS, agent_id="agt_starter", agent_version_id=message["agent_version_id"],
            origin="http://localhost:3000", allowed_actions=["run:read"],
            issued_at=now, expires_at=now + 60,
        ))
        embed = {"Authorization": f"Bearer {token}", "Origin": "http://localhost:3000"}
        assert client.post(SAVE, json=pointer, headers=embed).status_code == 403
        assert client.post(SEARCH, json={}, headers=embed).status_code == 403
        assert client.delete(path, headers=embed).status_code == 403
        assert client.post(SEARCH, json={}).json()["items"] == [item]


def test_eligibility_and_safe_validation():
    with make_client() as client:
        pointer, _ = reply(client, "🚀" * 1200)
        failed, _ = reply(client, "failed", status="failed")
        blank, _ = reply(client, " \n ")
        for invalid in [failed, blank, {**pointer, "thread_id": failed["thread_id"]},
                        {**pointer, "start": 1, "end": 1201}]:
            assert client.post(SAVE, json=invalid).status_code == 404
        for changes in [{"role": "user"}, {"start": False}, {"end": 1201}, {"end": 0},
                        {"excerpt": "pasted-secret"}]:
            response = client.post(SAVE, json={**pointer, **changes})
            assert response.status_code == 422 and "pasted-secret" not in response.text
        for invalid in [{"query": "pasted-secret" * 20}, {"before": "pasted-secret"}, {"query": "\x00"}]:
            response = client.post(SEARCH, json=invalid)
            assert response.status_code == 422 and "pasted-secret" not in response.text
        assert client.post(SAVE, json=pointer).json()["excerpt"] == "🚀" * 1200


def test_refresh_credentials_titles_and_hide_stale_or_deleted_sources(monkeypatch):
    with make_client() as client:
        pointer, message = reply(client, "safe abababax", title="test-provider-key")
        safe = {**pointer, "end": 5}
        edge = {**pointer, "start": 11}
        assert client.post(SAVE, json=edge).status_code == 200
        monkeypatch.setenv("ALCUIN_SECRET_ROTATED", "ababa")
        assert client.post(SAVE, json=edge).status_code == 404
        item = client.post(SAVE, json=safe).json()
        assert item["thread_title"] == "[REDACTED]"
        assert client.post(SEARCH, json={"query": "provider"}).json()["items"] == []
        assert client.post(SEARCH, json={}).json()["items"] == [item]
        execute = client.app.state.store.connection.execute
        execute("UPDATE threads SET title = 'Updated' WHERE id = ?", (pointer["thread_id"],))
        assert client.post(SEARCH, json={"query": "uPdAtEd"}).json()["items"] == [
            {**item, "thread_title": "Updated"},
        ]
        execute("UPDATE messages SET parts_json = ? WHERE id = ?",
                (json.dumps([{"type": "text", "text": "same length!!"}]), message["id"]))
        assert client.post(SEARCH, json={}).json()["items"] == []
        assert client.post(SAVE, json=safe).json()["excerpt"] == "same "
        execute("DELETE FROM messages WHERE id = ?", (message["id"],))
        assert client.post(SEARCH, json={}).json()["items"] == []
        assert execute("SELECT * FROM saved_passages").fetchall() == []


def test_literal_search_matches_before_pagination_and_cursor_survives_removal():
    with make_client() as client:
        pointer, _ = reply(client, "Needle%_ " + "界" * 34)
        ids = []
        for start in range(34):
            row = client.post(SAVE, json={**pointer, "start": start})
            ids.append(row.json()["id"])
        assert client.post(SEARCH, json={"query": "NEEDLE%_"}).json()["items"][0]["id"] == ids[0]
        assert client.post(SEARCH, json={"query": "NeedleAA"}).json()["items"] == []
        first = client.post(SEARCH, json={}).json()
        assert [item["id"] for item in first["items"]] == ids[::-1][:30]
        assert client.delete(f"{SAVE}/{ids[4]}").status_code == 204
        second = client.post(SEARCH, json={"before": first["next_cursor"]}).json()
        assert [item["id"] for item in second["items"]] == ids[:4][::-1]
        assert second["next_cursor"] is None
