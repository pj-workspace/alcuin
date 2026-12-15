from __future__ import annotations

import asyncio
import time
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from alcuin_api import context_composition as composition
from alcuin_api.config import Settings
from alcuin_api.security import issue_embed_token
from alcuin_api.tasks import RuntimeTaskStepRunner, TaskCoordinator
from alcuin_context import ContextMessage, compaction_source_digest
from alcuin_core.contracts import AgentDefinition, EmbedClaims
from alcuin_storage import PostgresStore
from support import create_test_store
from test_task_run_profile import _CapturingRuntime
from test_tasks import (
    HEADERS, OTHER_HEADERS, _create_api_task, _create_service_task, _task_app, _wait_for_task,
)


def _running_task(client: TestClient, store: PostgresStore) -> dict[str, Any]:
    task = _create_api_task(client, steps=[{"title": "Collect evidence"}])
    assert task["interventions"] == []
    return store.start_task("ws_demo", task["id"], expected_revision=task["revision"])


def test_withdraw_is_scoped_idempotent_and_preserves_other_pending_guidance() -> None:
    store = create_test_store()
    try:
        with TestClient(_task_app(store)) as client:
            task = _running_task(client, store)
            url = f"/v1/tasks/{task['id']}/commands"
            for kind in ("queue", "steer"):
                response = client.post(
                    url,
                    headers=HEADERS,
                    json={
                        "command": kind,
                        "message": f"Check {kind}",
                        "expected_revision": task["revision"],
                        "idempotency_key": kind,
                    },
                )
                assert response.status_code == 200
                task = response.json()
            first, second = task["interventions"]
            assert [first["kind"], second["kind"]] == ["queue", "steer"]
            withdraw = {
                "command": "withdraw",
                "expected_revision": task["revision"],
                "expected_status": "running",
                "idempotency_key": "withdraw-first",
                "intervention_id": first["id"],
            }
            assert (
                client.post(url, headers=OTHER_HEADERS, json=withdraw).status_code
                == 404
            )
            thread = store.get_thread("ws_demo", task["thread_id"])
            assert thread
            now = int(time.time())
            token = issue_embed_token(
                EmbedClaims(
                    workspace_id="ws_demo",
                    agent_id="agt_starter",
                    agent_version_id=thread["agent_version_id"],
                    origin="http://localhost:3000",
                    allowed_actions=["run:create"],
                    issued_at=now,
                    expires_at=now + 60,
                )
            )
            embed = {
                "Authorization": f"Bearer {token}",
                "Origin": "http://localhost:3000",
            }
            assert client.post(url, headers=embed, json=withdraw).status_code == 403
            other = _running_task(client, store)
            assert (
                client.post(
                    f"/v1/tasks/{other['id']}/commands",
                    headers=HEADERS,
                    json={**withdraw, "expected_revision": other["revision"]},
                ).status_code
                == 409
            )

            accepted = client.post(url, headers=HEADERS, json=withdraw)
            assert accepted.status_code == 200
            latest = accepted.json()
            assert latest["revision"] == task["revision"] + 1
            assert latest["pending_intervention"] == second
            assert latest["interventions"] == [
                {**first, "status": "rejected", "reason": "withdrawn"},
                second,
            ]
            assert client.post(url, headers=HEADERS, json=withdraw).json() == latest
            assert (
                client.post(
                    url,
                    headers=HEADERS,
                    json={
                        **withdraw,
                        "intervention_id": second["id"],
                    },
                ).status_code
                == 409
            )
            events = store.list_task_events("ws_demo", task["id"])
            rejected = [e for e in events if e["type"] == "task.intervention.rejected"]
            assert len(rejected) == 1
            assert rejected[0]["payload"]["intervention_id"] == first["id"]
            assert rejected[0]["payload"]["reason"] == "withdrawn"
    finally:
        store.close()


def test_withdraw_loses_to_applied_guidance_even_after_refresh() -> None:
    store = create_test_store()
    try:
        with TestClient(_task_app(store)) as client:
            task = _running_task(client, store)
            task = store.intervene_task(
                "ws_demo",
                task["id"],
                expected_revision=task["revision"],
                kind="queue",
                content="Check the output.",
            )
            target = task["pending_intervention"]["id"]
            started = store.start_task_step(
                "ws_demo",
                task["id"],
                task["current_step_id"],
                expected_revision=task["revision"],
            )
            applied = store.apply_task_intervention(
                "ws_demo", task["id"], target, expected_revision=started["revision"]
            )
            for revision in (started["revision"], applied["revision"]):
                response = client.post(
                    f"/v1/tasks/{task['id']}/commands",
                    headers=HEADERS,
                    json={
                        "command": "withdraw",
                        "intervention_id": target,
                        "expected_revision": revision,
                        "idempotency_key": f"late-{revision}",
                    },
                )
                assert response.status_code == 409
            current = client.get(f"/v1/tasks/{task['id']}", headers=HEADERS).json()
            assert current["revision"] == applied["revision"]
            (receipt,) = current["interventions"]
            assert receipt["status"] == "applied"
            assert receipt["target_step_id"] == started["current_step_id"]
            assert (
                receipt["target_attempt_id"]
                == started["plan"]["steps"][0]["attempts"][0]["id"]
            )
    finally:
        store.close()


def test_configured_secrets_are_redacted_before_guidance_is_recorded(
    monkeypatch,
) -> None:
    secret = "fake-configured-value"
    monkeypatch.setenv("ALCUIN_SECRET_GUIDANCE_TEST", secret)
    store = create_test_store()
    try:
        with TestClient(_task_app(store)) as client:
            task = _running_task(client, store)
            url = f"/v1/tasks/{task['id']}/commands"
            queue = {
                "command": "queue",
                "message": f"Check {secret}",
                "idempotency_key": "guidance",
                "expected_revision": task["revision"],
            }
            response = client.post(url, headers=HEADERS, json=queue)
            assert response.status_code == 200
            assert response.json()["interventions"][0]["message"] == "Check [REDACTED]"
            assert secret not in response.text
            assert secret not in str(
                store.get_task_command("ws_demo", task["id"], "guidance")
            )
            assert secret not in str(store.list_task_events("ws_demo", task["id"]))
            invalid = client.post(
                url, headers=HEADERS, json={**queue, "command": "withdraw"}
            )
            assert invalid.status_code == 422
            assert secret not in invalid.text

            # Simulate guidance recorded before the current secret was configured.
            legacy = store.intervene_task(
                "ws_demo",
                task["id"],
                expected_revision=response.json()["revision"],
                kind="queue",
                content=f"Legacy {secret}",
            )
            assert secret in legacy["interventions"][-1]["message"]
            for path in (f"/v1/tasks/{task['id']}", "/v1/tasks"):
                readback = client.get(path, headers=HEADERS)
                assert readback.status_code == 200
                assert "Legacy [REDACTED]" in readback.text
                assert secret not in readback.text
            events = store.list_task_events("ws_demo", task["id"])
            replay = client.app.state.task_service.public_event(events[-1])
            assert replay["payload"]["content"] == "Legacy [REDACTED]"
    finally:
        store.close()


def test_retry_carries_only_guidance_received_by_this_step() -> None:
    first = {"id": "one", "title": "Collect"}
    second = {"id": "two", "title": "Draft"}
    task = {
        "goal": "Prepare a handover",
        "interventions": [
            {
                "kind": "steer",
                "message": "Use a table",
                "status": "applied",
                "target_step_id": "two",
                "target_attempt_id": "original",
            },
            {
                "kind": "queue",
                "message": "Keep it short",
                "status": "applied",
                "target_step_id": "two",
                "target_attempt_id": "retry",
            },
            {"kind": "steer", "message": "Omit dates", "status": "rejected"},
            {"kind": "queue", "message": "Add a chart", "status": "pending"},
        ],
    }
    prompt = RuntimeTaskStepRunner._step_instruction(task, second)
    assert prompt.index("Use a table") < prompt.index("Keep it short")
    assert "Omit dates" not in prompt and "Add a chart" not in prompt
    other = RuntimeTaskStepRunner._step_instruction(task, first)
    assert "User adjustment" not in other


def test_continuation_keeps_stored_credentials_out_of_steps_runs_and_history(
    monkeypatch,
) -> None:
    store = create_test_store()
    secret = "example-old-token"
    monkeypatch.setenv("ALCUIN_SECRET_GUIDANCE_TEST", secret)
    try:
        with TestClient(_task_app(store)) as client:
            service = client.app.state.task_service
            task = _running_task(client, store)
            key = ("ws_demo", task["id"])
            step_id = task["current_step_id"]
            task = store.start_task_step(
                *key, step_id, expected_revision=task["revision"]
            )
            task = store.complete_task_step(
                *key,
                step_id,
                expected_revision=task["revision"],
                output={"summary": "Ready"},
            )
            task = store.intervene_task(
                *key,
                kind="queue",
                content=f"Check {secret}",
                expected_revision=task["revision"],
            )
            task = store.complete_task(
                *key, expected_revision=task["revision"], result={"summary": "Done"}
            )
            assert secret not in str(task["plan"])
            assert secret not in str(service.get(*key))
            for event in store.list_task_events(*key):
                assert secret not in str(service.public_event(event))
            # Old installations also duplicated the message into step metadata.
            legacy = {
                "steps": [
                    {
                        "title": f"Apply guidance: {secret}",
                        "description": f"Check {secret}",
                    }
                ]
            }
            assert secret not in str(
                service.public_event({"type": "task.plan.updated", "payload": legacy})
            )
            assert secret not in str(
                service._public_task({"plan": legacy, "result": legacy})
            )
            note = task["pending_intervention"]
            step_id = task["current_step_id"]
            task = store.start_task_step(
                *key, step_id, expected_revision=task["revision"]
            )
            task = store.apply_task_intervention(
                *key, note["id"], expected_revision=task["revision"]
            )
            step = task["plan"]["steps"][-1]
            runtime = _CapturingRuntime(store)
            runner = RuntimeTaskStepRunner(store, service.settings, runtime)
            asyncio.run(runner("ws_demo", task, step, step["attempts"][0]["id"]))
            assert secret not in runtime.requests[0].prompt
            assert runtime.requests[0].prompt.count("Check [REDACTED]") == 1
            # A value newly designated as a credential is hidden on both read APIs.
            monkeypatch.setenv("ALCUIN_SECRET_GUIDANCE_SECOND", "Check")
            for suffix in ("", "/messages"):
                response = client.get(
                    f"/v1/threads/{task['thread_id']}{suffix}", headers=HEADERS
                )
                assert response.status_code == 200
                assert "[REDACTED] [REDACTED]" in response.text
                assert "Check [REDACTED]" not in response.text
    finally:
        store.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("legacy_summary", [False, True])
async def test_only_current_task_prompt_enters_model_history(
    monkeypatch, legacy_summary
) -> None:
    old = {
        "type": "task_instruction",
        "text": "Write a table only",
        "task_id": "task",
        "step_id": "step1",
    }
    new = {**old, "step_id": "step2", "text": "Write a paragraph"}
    records = [
        {"id": "q1", "sequence": 1, "role": "user", "run_id": "r1", "parts": [old]},
        {
            "id": "a1",
            "sequence": 2,
            "role": "assistant",
            "run_id": "r1",
            "parts": [{"type": "text", "text": "Verified result"}],
        },
        {"id": "q2", "sequence": 3, "role": "user", "run_id": "r2", "parts": [new]},
    ]
    answers = (
        [
            {
                "id": "input1",
                "run_id": "r1",
                "question": {"question": "Audience?"},
                "answer": {"text": "Management"},
            }
        ]
        if not legacy_summary
        else []
    )
    legacy = tuple(
        ContextMessage(
            id=r["id"],
            sequence=r["sequence"],
            run_id=r["run_id"],
            role=r["role"],
            content=composition.message_content(r),
        )
        for r in records[:2]
    )
    summary = (
        {
            "id": "legacy",
            "through_sequence": 2,
            "source_message_ids": ["q1", "a1"],
            "source_digest": compaction_source_digest(legacy),
            "summary": old["text"],
            "strategy": "extractive",
        }
        if legacy_summary
        else None
    )
    store = SimpleNamespace(
        list_messages=lambda *args, **kwargs: records,
        list_message_attachments=lambda *args: [],
        list_thread_input_answers=lambda *args: answers,
        get_run_customization_snapshot=lambda *args: None,
        get_active_compaction=lambda *args: summary,
    )
    monkeypatch.setattr(
        composition,
        "resolve_customization_context",
        lambda *args, **kwargs: SimpleNamespace(
            sections=[],
            thread_configuration_revision=0,
            workspace_preferences_revision=None,
        ),
    )
    composer = composition.RunContextComposer(store, Settings(_env_file=None))
    request = {
        "workspace_id": "ws",
        "run": {"id": "r2", "input_message_id": "q2", "agent_version_id": "v1"},
        "thread": {"id": "thread", "context": {}},
        "definition": AgentDefinition.model_validate(
            {"identity": {"name": "Agent"}, "instructions": "Respond."}
        ),
        "platform_protocol": "Be accurate.",
    }
    context = await composer.compose(**request)
    assembled = context.assembly
    assert [m.id for m in assembled.messages] == ["q1", "a1", "q2"]
    assert old["text"] not in str(assembled.normalized_input())
    assert "Verified result" in assembled.messages[1].content
    assert new["text"] in assembled.messages[2].content
    if answers:
        assert "Management" in assembled.messages[0].content
    assert records[0]["parts"] == [old]
    if summary:
        summary["source_digest"] = "mismatched"
        with pytest.raises(ValueError, match="compaction source digest"):
            await composer.compose(**request)


def test_targeted_commands_are_scoped_and_withdrawable_until_claimed() -> None:
    store = create_test_store()
    try:
        with TestClient(_task_app(store)) as client:
            task = _running_task(client, store)
            other = _running_task(client, store)
            path = f"/v1/tasks/{task['id']}/commands"
            command = {
                "command": "queue",
                "requested_step_id": task["current_step_id"],
                "message": "Check sources",
                "expected_revision": task["revision"],
                "idempotency_key": "reserve",
            }
            assert client.post(path, headers=OTHER_HEADERS, json=command).status_code == 404
            foreign = {**command, "requested_step_id": other["current_step_id"]}
            assert client.post(path, headers=HEADERS, json=foreign).status_code == 409
            response = client.post(path, headers=HEADERS, json=command)
            assert response.status_code == 200
            task = response.json()
            assert client.post(path, headers=HEADERS, json=command).json() == task
            (pending,) = task["interventions"]
            assert pending["requested_step_id"] == task["current_step_id"]
            assert pending["target_step_id"] is None
            replacement = {
                **command,
                "command": "steer",
                "expected_revision": task["revision"],
                "idempotency_key": "replacement",
            }
            assert client.post(path, headers=HEADERS, json=replacement).status_code == 409
            withdrawn = client.post(
                path, headers=HEADERS, json={
                    "command": "withdraw",
                    "intervention_id": pending["id"],
                    "expected_revision": task["revision"],
                    "idempotency_key": "withdraw",
                },
            )
            assert withdrawn.status_code == 200
            assert withdrawn.json()["interventions"] == [
                {**pending, "status": "rejected", "reason": "withdrawn"}
            ]
            replacement["expected_revision"] = withdrawn.json()["revision"]
            assert client.post(path, headers=HEADERS, json=replacement).status_code == 200
    finally:
        store.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("generic", [[], ["First", "Follow-up"]])
async def test_coordinator_reserves_later_step_without_blocking_fifo(generic: list[str]) -> None:
    store = create_test_store()
    received = []

    async def runner(workspace_id, task, step, attempt_id):
        guidance = task["pending_intervention"]
        received.append((step["id"], guidance["message"] if guidance else None))
        return {"id": f"run_test_{attempt_id}", "status": "completed", "output_message_id": None}

    coordinator = TaskCoordinator(store, runner)
    try:
        task = _create_service_task(store)
        key = ("ws_demo", task["id"])
        first, second = [step["id"] for step in task["plan"]["steps"]]
        task = store.start_task(*key, expected_revision=task["revision"])
        # Place the reservation before the generic queue for the first step.
        task = store.intervene_task(
            *key, expected_revision=task["revision"], kind="steer",
            requested_step_id=second, content="Second only",
        )
        for message in generic:
            task = store.intervene_task(
                *key, expected_revision=task["revision"], kind="queue", content=message
            )
        coordinator.schedule(*key)
        task = await _wait_for_task(
            store, task["id"], lambda current: current["status"] in {"completed", "failed"}
        )
        assert task["status"] == "completed", task.get("error")
        expected = [(first, "First" if generic else None), (second, "Second only")]
        if generic:
            expected.append((task["plan"]["steps"][-1]["id"], "Follow-up"))
        assert received == expected
        assert task["pending_intervention"] is None
        reserved = task["interventions"][0]
        assert reserved["requested_step_id"] == reserved["target_step_id"] == second
    finally:
        await coordinator.close()
        store.close()
