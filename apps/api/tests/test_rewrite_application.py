from concurrent.futures import ThreadPoolExecutor

import pytest

from alcuin_api.artifact_references import resolve_artifact_references
from alcuin_core.contracts import ArtifactReferenceInput
from test_artifacts import HEADERS, artifact_client


def saved_passage(store):
    workspace = "ws_demo"
    agent = store.list_agents(workspace)[0]
    thread = store.create_thread(workspace, agent["id"], "Rewrite test", {})
    run = store.create_run(workspace, thread["id"], thread["agent_version_id"], "Write")
    artifact = store.append_artifact_event(
        workspace,
        run["id"],
        {
            "title": "Doc",
            "content": "😀same\r\n\r\nsame\nEND",
        },
    )["payload"]["artifact"]
    store.finalize_run_with_event(
        workspace, run["id"], "completed", "Done", 1, "run.completed", {}
    )
    reference = resolve_artifact_references(
        store,
        workspace,
        thread["id"],
        [
            ArtifactReferenceInput(
                artifact_id=artifact["id"],
                expected_version=1,
                selection={"start": 10, "end": 14},
            ),
        ],
    )[0]
    return thread, artifact, reference


def proposal(store, thread, references, answer="  **新**  ", status="completed"):
    run = store.create_run(
        "ws_demo",
        thread["id"],
        thread["agent_version_id"],
        "Rewrite",
        message_parts=[
            {"type": "text", "text": "Rewrite"},
            *references,
        ],
    )
    if status:
        store.finalize_run_with_event(
            "ws_demo", run["id"], status, answer, 2, f"run.{status}", {}
        )
    return f"/v1/runs/{run['id']}"


def test_review_and_idempotent_apply_uses_the_same_persisted_replacement():
    with artifact_client() as (client, store):
        thread, artifact, ref = saved_passage(store)
        path = proposal(store, thread, [ref])
        stale = proposal(store, thread, [ref], "Another proposal")
        preview = client.get(f"{path}/rewrite-preview", headers=HEADERS)
        assert preview.status_code == 200, preview.text
        assert preview.json() == {
            "artifact_id": artifact["id"],
            "source_version": 1,
            "replacement": "  **新**  ",
        }
        assert client.get(f"{path}/rewrite-receipt", headers=HEADERS).json() is None
        assert store.get_artifact("ws_demo", artifact["id"]) == artifact

        def apply(_):
            response = client.post(f"{path}/apply-rewrite", headers=HEADERS)
            assert response.status_code == 200, response.text
            return response.json()

        receipt = {"artifact_id": artifact["id"], "applied_version": 2}
        with ThreadPoolExecutor(max_workers=2) as pool:
            assert list(pool.map(apply, range(2))) == [receipt, receipt]
        updated = store.get_artifact("ws_demo", artifact["id"])
        assert updated["content"] == "😀same\r\n\r\n  **新**  \nEND"
        assert updated["title"] == "Doc"
        assert updated["source_run_id"] == artifact["source_run_id"]
        assert client.post(f"{stale}/apply-rewrite", headers=HEADERS).status_code == 409
        assert (
            client.get(f"{stale}/rewrite-preview", headers=HEADERS).json()[
                "replacement"
            ]
            == "Another proposal"
        )
        store.update_artifact(
            "ws_demo", artifact["id"], expected_version=2, content="Later manual edit"
        )
        assert apply(0) == receipt
        assert client.get(f"{path}/rewrite-receipt", headers=HEADERS).json() == receipt
        assert (
            store.get_artifact("ws_demo", artifact["id"])["content"]
            == "Later manual edit"
        )

        session = client.post(
            "/v1/embed/sessions",
            headers=HEADERS,
            json={
                "agent_id": "agt_starter",
                "origin": "http://localhost:3000",
            },
        )
        assert session.status_code == 201
        bearer = {
            "Authorization": f"Bearer {session.json()['token']}",
            "Origin": "http://localhost:3000",
        }
        for operation, request in [
            ("apply-rewrite", client.post),
            ("rewrite-preview", client.get),
            ("rewrite-receipt", client.get),
        ]:
            assert (
                request(
                    f"{path}/{operation}", headers={"X-Alcuin-Workspace": "ws_other"}
                ).status_code
                == 404
            )
            assert request(f"{path}/{operation}", headers=bearer).status_code == 403


@pytest.mark.parametrize(
    "case",
    [
        "unbound",
        "ambiguous",
        "cancelled",
        "running",
        "empty",
        "large",
        "citation",
        "citation_link",
        "citation_fragment",
        "wrong_thread",
        "wrong_snapshot",
        "unconfirmed",
        "wrong_output",
    ],
)
def test_unusable_suggestions_cannot_change_the_document(case):
    with artifact_client() as (client, store):
        thread, artifact, ref = saved_passage(store)
        refs = [ref]
        if case == "unbound":
            refs = [{k: v for k, v in ref.items() if k != "selection"}]
        elif case == "ambiguous":
            refs.append(ref)
        elif case == "wrong_thread":
            thread = store.create_thread("ws_demo", thread["agent_id"], "Other", {})
        elif case == "wrong_snapshot":
            refs = [{**ref, "title": "Another document"}]
        path = proposal(
            store,
            thread,
            refs,
            {
                "large": "x" * 500_001,
                "empty": " ",
                "citation": "[[cite:s1]]",
                "citation_link": "[source](alcuin-citation:s1)",
                "citation_fragment": "[source](#alcuin-citation-s1)",
            }.get(case, "new"),
            {
                "cancelled": "cancelled",
                "running": None,
                "unconfirmed": None,
                "wrong_output": None,
            }.get(case, "completed"),
        )
        if case in {"unconfirmed", "wrong_output"}:
            run_id = path.rsplit("/", 1)[-1]
            store.finalize_assistant_message(
                "ws_demo", run_id, "completed", "Looks finished", 2
            )
            if case == "wrong_output":
                store.append_event(
                    "ws_demo",
                    run_id,
                    "run.completed",
                    {"output_message_id": "another_message"},
                )
        assert client.post(f"{path}/apply-rewrite", headers=HEADERS).status_code == 409
        assert client.get(f"{path}/rewrite-preview", headers=HEADERS).status_code == 409
        assert store.get_artifact("ws_demo", artifact["id"]) == artifact


def test_identical_suggestion_can_be_reviewed_but_creates_no_revision_or_receipt():
    with artifact_client() as (client, store):
        thread, artifact, ref = saved_passage(store)
        path = proposal(store, thread, [ref], "same")
        preview = client.get(f"{path}/rewrite-preview", headers=HEADERS)
        assert preview.status_code == 200
        assert preview.json()["replacement"] == "same"
        assert client.post(f"{path}/apply-rewrite", headers=HEADERS).status_code == 409
        assert client.get(f"{path}/rewrite-receipt", headers=HEADERS).json() is None
        assert store.get_artifact("ws_demo", artifact["id"]) == artifact
        revisions = store._all(
            "SELECT version FROM artifact_versions WHERE workspace_id = ? AND artifact_id = ?",
            ("ws_demo", artifact["id"]),
        )
        assert revisions == [{"version": 1}]
