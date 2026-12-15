from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import os
from threading import Barrier
from urllib.parse import urlsplit

import psycopg
import pytest

from alcuin_core.tasks import Task, TaskCreate, TaskEvent, TaskStepDraft
from alcuin_storage import (
    PostgresStore,
    RepositoryConflict,
    TaskRepository,
    TaskRevisionConflict,
    TaskTransitionConflict,
)


DATABASE_URL = os.environ.get("ALCUIN_TEST_POSTGRES_URL")


def require_test_database(url: str | None) -> str | None:
    if url is None:
        return None
    if not urlsplit(url).path.removeprefix("/").endswith("_test"):
        raise RuntimeError(
            "Refusing to reset a PostgreSQL database whose name does not end in '_test'"
        )
    return url


DATABASE_URL = require_test_database(DATABASE_URL)
pytestmark = pytest.mark.skipif(
    not DATABASE_URL,
    reason="ALCUIN_TEST_POSTGRES_URL is required for PostgreSQL Task tests",
)


def reset_database() -> None:
    assert DATABASE_URL is not None
    with psycopg.connect(DATABASE_URL) as connection:
        connection.execute("TRUNCATE TABLE workspaces CASCADE")


@pytest.fixture
def store() -> PostgresStore:
    assert DATABASE_URL is not None
    reset_database()
    repository = PostgresStore(DATABASE_URL, pool_max_size=4)
    try:
        yield repository
    finally:
        repository.close()


def create_task(store: PostgresStore, *, title: str = "Risk review") -> dict:
    agent = store.list_agents("ws_demo")[0]
    thread = store.create_thread("ws_demo", agent["id"], title, {})
    return store.create_task(
        "ws_demo",
        thread["id"],
        "Assess the supplied operational evidence and produce a verified brief.",
        title=title,
        metadata={"source": "test"},
    )


def add_plan(store: PostgresStore, task: dict, count: int = 2) -> dict:
    return store.replace_task_plan(
        "ws_demo",
        task["id"],
        expected_revision=task["revision"],
        goal="Produce an evidence-backed operational brief.",
        steps=[
            {
                "key": f"step-{index + 1}",
                "title": title,
                "description": f"Execute {title.lower()}.",
                "input": {"index": index},
            }
            for index, title in enumerate(
                ["Collect evidence", "Synthesize brief"][:count]
            )
        ],
    )


def test_submission_serializes_concurrent_connections_and_preserves_running_task(
    store: PostgresStore,
) -> None:
    assert DATABASE_URL is not None
    thread = store.create_thread("ws_demo", store.list_agents("ws_demo")[0]["id"], "Plan", {})
    payload = TaskCreate(
        goal="Collect evidence",
        steps=[TaskStepDraft(title="Read")],
        submission_id="acf3c793-803e-4024-b7e3-f9c7570d0684",
    )
    barrier = Barrier(2)
    validations = []

    def submit(repository: PostgresStore) -> tuple[dict, bool]:
        barrier.wait(timeout=5)
        return repository.submit_task(
            "ws_demo", thread["id"], payload, validate_model=lambda: validations.append(True),
        )

    # Independent stores also have independent process-local locks.
    peer = PostgresStore(DATABASE_URL, pool_max_size=4)
    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(submit, [store, peer]))
    finally:
        peer.close()
    assert sorted(created for _, created in results) == [False, True]
    assert validations == [True]
    task = results[0][0]
    assert results[1][0] == task
    assert len(store.list_tasks("ws_demo", thread_id=thread["id"])) == 1
    edited = add_plan(store, task)
    running = store.start_task("ws_demo", task["id"], expected_revision=edited["revision"])
    events = store.list_task_events("ws_demo", task["id"])
    replay, created = store.submit_task(
        "ws_demo", thread["id"], payload, validate_model=lambda: pytest.fail("revalidated"),
    )
    assert not created
    assert replay == running
    assert store.list_task_events("ws_demo", task["id"]) == events
    with pytest.raises(RepositoryConflict):
        store.submit_task("ws_other", thread["id"], payload, validate_model=lambda: None)


def test_postgres_adapter_satisfies_task_port_and_scopes_projection(
    store: PostgresStore,
) -> None:
    assert isinstance(store, TaskRepository)
    created = create_task(store)
    assert created["status"] == "draft"
    assert created["revision"] == 1
    assert created["plan"]["steps"] == []
    assert created["latest_checkpoint"]["task_revision"] == 1
    assert created["pending_intervention"] is None
    Task.model_validate(created)
    assert store.get_task("ws_other", created["id"]) is None
    assert store.list_tasks("ws_other") == []
    assert store.list_task_events("ws_other", created["id"]) == []

    planned = add_plan(store, created)
    assert planned["goal"] == "Produce an evidence-backed operational brief."
    assert planned["status"] == "ready"
    assert planned["plan"]["task_id"] == planned["id"]
    assert planned["plan"]["updated_at"]
    assert [step["ordinal"] for step in planned["plan"]["steps"]] == [0, 1]
    assert all(step["attempts"] == [] for step in planned["plan"]["steps"])
    Task.model_validate(planned)
    assert store.list_tasks("ws_demo")[0]["plan"]["id"] == planned["plan"]["id"]

    events = store.list_task_events("ws_demo", created["id"])
    assert [event["type"] for event in events] == [
        "task.created",
        "task.plan.updated",
    ]
    assert [event["sequence"] for event in events] == [1, 2]
    assert all(event["workspace_id"] == "ws_demo" for event in events)
    for event in events:
        TaskEvent.model_validate(event)


def test_plan_events_preserve_complete_text_snapshots_across_edits(
    store: PostgresStore,
) -> None:
    created = create_task(store)
    first = store.replace_task_plan(
        "ws_demo",
        created["id"],
        expected_revision=created["revision"],
        goal="  Review the original evidence  ",
        steps=[
            {"title": "Read sources", "description": "Compare source A with source B."}
        ],
    )
    first_events = store.list_task_events("ws_demo", created["id"])
    second = store.replace_task_plan(
        "ws_demo",
        created["id"],
        expected_revision=first["revision"],
        goal="Produce the revised report",
        steps=[
            {"title": "Verify sources", "description": "Check source C before writing."}
        ],
    )
    # A description-only edit must still record the canonical, unchanged goal.
    store.replace_task_plan(
        "ws_demo",
        created["id"],
        expected_revision=second["revision"],
        steps=[
            {"title": "Verify sources", "description": "Check source C and its date."}
        ],
    )
    events = store.list_task_events("ws_demo", created["id"])
    assert events[:2] == first_events
    snapshots = [
        {
            "goal": event["payload"]["goal"],
            "steps": [
                {key: step[key] for key in ("title", "description", "position")}
                for step in event["payload"]["steps"]
            ],
        }
        for event in events
        if event["type"] in {"task.created", "task.plan.updated"}
    ]
    assert snapshots == [
        {"goal": created["goal"], "steps": []},
        {
            "goal": "Review the original evidence",
            "steps": [
                {
                    "title": "Read sources",
                    "description": "Compare source A with source B.",
                    "position": 0,
                }
            ],
        },
        {
            "goal": "Produce the revised report",
            "steps": [
                {
                    "title": "Verify sources",
                    "description": "Check source C before writing.",
                    "position": 0,
                }
            ],
        },
        {
            "goal": "Produce the revised report",
            "steps": [
                {
                    "title": "Verify sources",
                    "description": "Check source C and its date.",
                    "position": 0,
                }
            ],
        },
    ]
    assert [event["payload"]["generation"] for event in events] == [1, 2, 3, 4]
    assert store.list_task_events("ws_other", created["id"]) == []
    for event in events:
        TaskEvent.model_validate(event)


def test_task_revision_cas_and_transition_guards_are_canonical(
    store: PostgresStore,
) -> None:
    created = create_task(store)
    planned = add_plan(store, created)

    with pytest.raises(TaskRevisionConflict) as stale:
        store.start_task(
            "ws_demo",
            planned["id"],
            expected_revision=created["revision"],
        )
    assert stale.value.current_revision == planned["revision"]
    assert stale.value.current_status == "ready"

    started = store.start_task(
        "ws_demo",
        planned["id"],
        expected_revision=planned["revision"],
    )
    with pytest.raises(TaskTransitionConflict):
        store.start_task(
            "ws_demo",
            started["id"],
            expected_revision=started["revision"],
        )


def test_empty_plan_stays_non_runnable_and_workspace_scoped(
    store: PostgresStore,
) -> None:
    task = create_task(store)
    task = store.replace_task_plan(
        "ws_demo",
        task["id"],
        expected_revision=task["revision"],
        steps=[],
    )
    assert task["status"] == "planning"
    assert task["current_step_id"] is None
    assert task["plan"]["steps"] == []
    assert store.list_task_dispatches("ws_demo", status="blocked")[0][
        "task_id"
    ] == task["id"]
    Task.model_validate(task)
    with pytest.raises(TaskTransitionConflict):
        store.start_task(
            "ws_demo",
            task["id"],
            expected_revision=task["revision"],
        )


def test_sequential_steps_runs_attempts_and_completion_are_durable(
    store: PostgresStore,
) -> None:
    task = add_plan(store, create_task(store))
    task = store.start_task("ws_demo", task["id"], expected_revision=task["revision"])
    first_step = task["plan"]["steps"][0]
    task = store.start_task_step(
        "ws_demo",
        task["id"],
        first_step["id"],
        expected_revision=task["revision"],
        input={"query": "current evidence"},
    )
    attempt = task["plan"]["steps"][0]["attempts"][0]
    assert attempt["number"] == 1

    thread_id = task["thread_id"]
    thread = store.get_thread("ws_demo", thread_id)
    assert thread is not None
    run = store.create_run(
        "ws_demo",
        thread_id,
        thread["agent_version_id"],
        "Collect evidence",
    )
    link = store.link_task_run(
        "ws_demo",
        task["id"],
        first_step["id"],
        attempt["id"],
        run["id"],
    )
    assert store.get_task_run_link("ws_demo", run["id"]) == link
    assert store.get_task_run_link("ws_other", run["id"]) is None
    assert store.get_thread_run_task_step("ws_demo", thread_id, run["id"]) == {
        "title": first_step["title"], "goal": task["goal"],
    }
    assert store.get_thread_run_task_step("ws_other", thread_id, run["id"]) is None
    assert store.get_thread_run_task_step("ws_demo", "other-thread", run["id"]) is None

    task = store.complete_task_step(
        "ws_demo",
        task["id"],
        first_step["id"],
        expected_revision=task["revision"],
        output={"summary": "Evidence collected"},
        evidence=[{"uri": "https://example.test/source"}],
    )
    assert task["plan"]["steps"][0]["status"] == "completed"
    assert task["plan"]["steps"][0]["attempts"][0]["run_id"] == run["id"]
    second_step = task["plan"]["steps"][1]
    assert task["current_step_id"] == second_step["id"]
    events = store.list_task_events("ws_demo", task["id"])
    assert events[-2]["payload"]["run_id"] == run["id"]
    first_types = [event["type"] for event in events]
    assert first_types[-4:] == [
        "task.step.started",
        "task.attempt.started",
        "task.attempt.completed",
        "task.step.completed",
    ]

    task = store.start_task_step(
        "ws_demo",
        task["id"],
        second_step["id"],
        expected_revision=task["revision"],
    )
    task = store.complete_task_step(
        "ws_demo",
        task["id"],
        second_step["id"],
        expected_revision=task["revision"],
        output={"artifact_id": "art_test", "run_id": "unbound"},
    )
    assert "run_id" not in store.list_task_events("ws_demo", task["id"])[-2]["payload"]
    assert task["current_step_id"] is None
    with pytest.raises(RepositoryConflict, match="non-empty result"):
        store.complete_task(
            "ws_demo",
            task["id"],
            expected_revision=task["revision"],
            result={},
        )
    task = store.complete_task(
        "ws_demo",
        task["id"],
        expected_revision=task["revision"],
        result={"artifact_id": "art_test"},
    )
    assert task["status"] == "completed"
    assert task["result"] == {"artifact_id": "art_test"}
    assert task["completed_at"]
    Task.model_validate(task)
    for event in store.list_task_events("ws_demo", task["id"]):
        TaskEvent.model_validate(event)
    assert store.list_task_dispatches("ws_demo", status="terminal")[0][
        "task_id"
    ] == task["id"]


def test_step_failure_waits_for_user_and_retry_creates_a_new_attempt(
    store: PostgresStore,
) -> None:
    task = add_plan(store, create_task(store), count=1)
    task = store.start_task("ws_demo", task["id"], expected_revision=task["revision"])
    step_id = task["current_step_id"]
    task = store.start_task_step(
        "ws_demo",
        task["id"],
        step_id,
        expected_revision=task["revision"],
    )
    task = store.fail_task_step(
        "ws_demo",
        task["id"],
        step_id,
        expected_revision=task["revision"],
        error={"code": "provider_timeout", "message": "Timed out"},
    )
    assert task["status"] == "waiting_for_user"
    assert task["completed_at"] is None
    assert task["plan"]["steps"][0]["status"] == "failed"
    Task.model_validate(task)
    assert [
        event["type"] for event in store.list_task_events("ws_demo", task["id"])
    ][-2:] == ["task.attempt.failed", "task.step.failed"]

    task = store.retry_task_step(
        "ws_demo",
        task["id"],
        step_id,
        expected_revision=task["revision"],
    )
    assert task["status"] == "running"
    assert task["plan"]["steps"][0]["status"] == "pending"
    task = store.start_task_step(
        "ws_demo",
        task["id"],
        step_id,
        expected_revision=task["revision"],
    )
    assert [attempt["number"] for attempt in task["plan"]["steps"][0]["attempts"]] == [
        1,
        2,
    ]


def test_pause_request_survives_step_safe_boundary_and_restart_recovery(
    store: PostgresStore,
) -> None:
    task = add_plan(store, create_task(store))
    task = store.start_task("ws_demo", task["id"], expected_revision=task["revision"])
    step_id = task["current_step_id"]
    task = store.start_task_step(
        "ws_demo",
        task["id"],
        step_id,
        expected_revision=task["revision"],
    )
    task = store.request_task_pause(
        "ws_demo",
        task["id"],
        expected_revision=task["revision"],
        reason="User requested a checkpoint",
    )
    task = store.complete_task_step(
        "ws_demo",
        task["id"],
        step_id,
        expected_revision=task["revision"],
        output={"safe_boundary": True},
    )
    assert task["status"] == "pause_requested"
    next_step_id = task["current_step_id"]
    task = store.mark_task_paused(
        "ws_demo",
        task["id"],
        expected_revision=task["revision"],
    )
    assert task["status"] == "paused"
    assert task["current_step_id"] == next_step_id
    task = store.resume_task(
        "ws_demo",
        task["id"],
        expected_revision=task["revision"],
    )
    assert task["status"] == "running"

    recovered = store.recover_nonterminal_tasks()
    assert recovered == [
        {
            "workspace_id": "ws_demo",
            "task_id": task["id"],
            "previous_status": "running",
            "status": "paused",
            "revision": task["revision"] + 2,
            "event_id": recovered[0]["event_id"],
        }
    ]
    persisted = store.get_task("ws_demo", task["id"])
    assert persisted is not None
    assert persisted["status"] == "paused"
    Task.model_validate(persisted)


def test_intervention_suspend_cancel_and_idempotency_records_are_scoped(
    store: PostgresStore,
) -> None:
    task = add_plan(store, create_task(store), count=1)
    task = store.start_task("ws_demo", task["id"], expected_revision=task["revision"])
    step_id = task["current_step_id"]
    task = store.start_task_step(
        "ws_demo",
        task["id"],
        step_id,
        expected_revision=task["revision"],
    )
    task = store.mark_task_waiting_for_approval(
        "ws_demo",
        task["id"],
        step_id,
        "apr_test",
        expected_revision=task["revision"],
    )
    assert task["status"] == "waiting_for_approval"
    task = store.resume_task(
        "ws_demo",
        task["id"],
        expected_revision=task["revision"],
    )
    with pytest.raises(ValueError, match="40000"):
        store.intervene_task(
            "ws_demo",
            task["id"],
            expected_revision=task["revision"],
            kind="queue",
            content="x" * 40_001,
        )
    long_message = "x" * 20_001
    task = store.intervene_task(
        "ws_demo",
        task["id"],
        expected_revision=task["revision"],
        kind="queue",
        content=long_message,
    )
    pending = task["pending_intervention"]
    assert pending["kind"] == "queue"
    assert pending["message"] == long_message
    assert len(store.list_task_interventions("ws_demo", task["id"], pending_only=True)) == 1
    task = store.apply_task_intervention(
        "ws_demo",
        task["id"],
        pending["id"],
        expected_revision=task["revision"],
    )
    assert task["pending_intervention"] is None

    task = store.execute_task_command(
        "ws_demo",
        task["id"],
        {
            "command": "cancel",
            "idempotency_key": "cancel-1",
            "expected_revision": task["revision"],
            "expected_status": "running",
        },
    )
    assert store.get_task_command("ws_other", task["id"], "cancel-1") is None
    task = store.mark_task_cancelled(
        "ws_demo",
        task["id"],
        expected_revision=task["revision"],
    )
    assert task["status"] == "cancelled"
    assert task["plan"]["steps"][0]["status"] == "cancelled"
    Task.model_validate(task)


def test_concurrent_task_commands_have_one_cas_winner(store: PostgresStore) -> None:
    task = add_plan(store, create_task(store))

    def start_once() -> str:
        try:
            return store.start_task(
                "ws_demo",
                task["id"],
                expected_revision=task["revision"],
            )["status"]
        except TaskRevisionConflict:
            return "stale"

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(lambda _index: start_once(), range(2)))
    assert sorted(results) == ["running", "stale"]
    assert [event["type"] for event in store.list_task_events("ws_demo", task["id"])].count(
        "task.started"
    ) == 1


def test_execute_task_command_atomically_replays_the_canonical_result(
    store: PostgresStore,
) -> None:
    task = add_plan(store, create_task(store))
    command = {
        "command": "start",
        "idempotency_key": f"start:{task['id']}:1",
        "expected_revision": task["revision"],
        "expected_status": "ready",
        "step_id": None,
        "message": None,
    }
    with ThreadPoolExecutor(max_workers=2) as executor:
        started, replay = list(
            executor.map(
                lambda _index: store.execute_task_command(
                    "ws_demo", task["id"], command
                ),
                range(2),
            )
        )

    assert replay == started
    assert started["status"] == "running"
    assert [event["type"] for event in store.list_task_events("ws_demo", task["id"])].count(
        "task.started"
    ) == 1
    recorded = store.get_task_command(
        "ws_demo",
        task["id"],
        command["idempotency_key"],
    )
    assert recorded is not None
    assert recorded["result"] == started

    with pytest.raises(RepositoryConflict, match="different command"):
        store.execute_task_command(
            "ws_demo",
            task["id"],
            {**command, "expected_status": None},
        )


def test_withdraw_only_unassigned_guidance_and_replay_once(
    store: PostgresStore,
) -> None:
    task = add_plan(store, create_task(store), count=1)
    key = ("ws_demo", task["id"])
    task = store.start_task(*key, expected_revision=task["revision"])
    for kind in ("queue", "steer"):
        task = store.intervene_task(
            *key,
            expected_revision=task["revision"],
            kind=kind,
            content=f"Adjust {kind}",
        )
    first, second = task["interventions"]
    assert first["target_step_id"] is None
    withdraw = {
        "command": "withdraw",
        "idempotency_key": "withdraw-1",
        "expected_revision": task["revision"],
        "intervention_id": first["id"],
    }
    with pytest.raises(TaskRevisionConflict):
        store.execute_task_command(*key, {**withdraw, "expected_revision": 1})
    with pytest.raises(RepositoryConflict):
        store.execute_task_command(
            *key, {**withdraw, "intervention_id": "tint_unknown"}
        )
    task = store.execute_task_command(*key, withdraw)
    assert store.execute_task_command(*key, withdraw) == task
    assert task["interventions"][0]["reason"] == "withdrawn"
    assert task["interventions"][0]["status"] == "rejected"
    assert task["pending_intervention"] == second
    events = store.list_task_events(*key)
    assert [
        event["payload"]
        for event in events
        if event["type"] == "task.intervention.rejected"
    ] == [{"intervention_id": first["id"], "kind": "queue", "reason": "withdrawn"}]
    step_id = task["current_step_id"]
    task = store.start_task_step(*key, step_id, expected_revision=task["revision"])
    with pytest.raises(RepositoryConflict):
        store.apply_task_intervention(
            *key, first["id"], expected_revision=task["revision"]
        )
    task = store.complete_task_step(
        *key, step_id, expected_revision=task["revision"], output={"summary": "Done"}
    )
    task = store.complete_task(
        *key, expected_revision=task["revision"], result={"summary": "Done"}
    )
    assert task["pending_intervention"]["target_step_id"] == task["current_step_id"]
    assert task["current_step_id"] is not None
    with pytest.raises(RepositoryConflict, match="already assigned"):
        store.execute_task_command(
            *key,
            {
                **withdraw,
                "idempotency_key": "withdraw-2",
                "expected_revision": task["revision"],
                "intervention_id": second["id"],
            },
        )


def test_replacing_a_plan_retires_only_its_reserved_continuation(store: PostgresStore) -> None:
    task = add_plan(store, create_task(store), count=1)
    key = ("ws_demo", task["id"])
    task = store.start_task(*key, expected_revision=task["revision"])
    step_id = task["current_step_id"]
    task = store.start_task_step(*key, step_id, expected_revision=task["revision"])
    for note in ("Old plan", "Next", "Later"):
        task = store.intervene_task(
            *key, expected_revision=task["revision"], kind="queue", content=note
        )
    task = store.complete_task_step(
        *key, step_id, expected_revision=task["revision"], output={"summary": "Done"}
    )
    task = store.complete_task(
        *key, expected_revision=task["revision"], result={"summary": "Done"}
    )
    reserved_id = task["current_step_id"]
    with pytest.raises(RepositoryConflict, match="continuation"):
        store.intervene_task(
            *key, kind="queue", content="Duplicate", expected_revision=task["revision"],
            requested_step_id=reserved_id,
        )
    task = store.request_task_pause(*key, expected_revision=task["revision"])
    task = store.mark_task_paused(*key, expected_revision=task["revision"])
    task = add_plan(store, task)
    retired, queued, later = task["interventions"]
    assert retired["target_step_id"] == reserved_id
    assert retired["status"] == "rejected" and retired["reason"] == "plan_replaced"
    assert queued == task["pending_intervention"]
    assert queued["target_step_id"] is None
    task = store.resume_task(*key, expected_revision=task["revision"])
    task = store.start_task_step(
        *key, task["current_step_id"], expected_revision=task["revision"]
    )
    task = store.apply_task_intervention(
        *key, queued["id"], expected_revision=task["revision"]
    )
    with pytest.raises(RepositoryConflict, match="already received"):
        store.apply_task_intervention(*key, later["id"], expected_revision=task["revision"])


def test_guidance_receipt_follows_receiving_attempt_and_link(
    store: PostgresStore,
) -> None:
    task = add_plan(store, create_task(store))
    key = ("ws_demo", task["id"])
    task = store.start_task(*key, expected_revision=task["revision"])
    original = task["current_step_id"]
    task = store.start_task_step(*key, original, expected_revision=task["revision"])
    task = store.intervene_task(
        *key,
        expected_revision=task["revision"],
        kind="steer",
        content="Review changes",
        payload={"target_run_id": "untrusted", "target_step_id": original},
    )
    pending = task["pending_intervention"]
    assert pending["target_run_id"] is pending["target_step_id"] is None
    task = store.complete_task_step(
        *key, original, expected_revision=task["revision"], output={"summary": "Done"}
    )
    receiving = task["current_step_id"]
    assert receiving != original
    task = store.start_task_step(*key, receiving, expected_revision=task["revision"])
    attempt_id = task["plan"]["steps"][1]["attempts"][0]["id"]
    task = store.apply_task_intervention(
        *key, pending["id"], expected_revision=task["revision"]
    )
    receipt = task["interventions"][0]
    assert receipt["target_step_id"] == receiving
    assert receipt["target_attempt_id"] == attempt_id
    assert receipt["target_run_id"] is None
    thread = store.get_thread("ws_demo", task["thread_id"])
    assert thread
    run = store.create_run(
        "ws_demo", thread["id"], thread["agent_version_id"], "Review changes"
    )
    store.link_task_run(*key, receiving, attempt_id, run["id"])
    task = store.get_task(*key)
    assert task["interventions"] == [{**receipt, "target_run_id": run["id"]}]
    assert task["interventions"] == store.list_task_interventions(*key)
    assert not store.list_task_interventions("ws_other", task["id"])
    with pytest.raises(RepositoryConflict):
        store.execute_task_command(
            *key,
            {
                "command": "withdraw",
                "idempotency_key": "withdraw-applied",
                "expected_revision": task["revision"],
                "intervention_id": receipt["id"],
            },
        )


@pytest.mark.parametrize("terminal", ["cancelled", "failed"])
def test_terminal_task_rejects_all_unapplied_guidance(
    store: PostgresStore, terminal: str
) -> None:
    task = add_plan(store, create_task(store))
    key = ("ws_demo", task["id"])
    task = store.start_task(*key, expected_revision=task["revision"])
    for kind in ("queue", "steer"):
        task = store.intervene_task(
            *key,
            expected_revision=task["revision"],
            kind=kind,
            content=f"Adjust {kind}",
        )
    if terminal == "cancelled":
        task = store.request_task_cancel(*key, expected_revision=task["revision"])
        task = store.mark_task_cancelled(*key, expected_revision=task["revision"])
    else:
        task = store.fail_task(
            *key, expected_revision=task["revision"], error={"message": "Failed"}
        )
    assert task["pending_intervention"] is None
    assert [item["reason"] for item in task["interventions"]] == [
        f"task_{terminal}"
    ] * 2
    assert not store.list_task_interventions(*key, pending_only=True)
    assert [event["type"] for event in store.list_task_events(*key)][-2:] == [
        "task.intervention.rejected",
        "task.intervention.rejected",
    ]


def test_restart_applies_interrupt_without_hiding_queued_guidance(
    store: PostgresStore,
) -> None:
    task = add_plan(store, create_task(store))
    key = ("ws_demo", task["id"])
    task = store.start_task(*key, expected_revision=task["revision"])
    task = store.intervene_task(
        *key, expected_revision=task["revision"], kind="interrupt", content="Stop here"
    )
    with pytest.raises(RepositoryConflict):
        store.execute_task_command(
            *key,
            {
                "command": "withdraw",
                "idempotency_key": "withdraw-interrupt",
                "expected_revision": task["revision"],
                "intervention_id": task["pending_intervention"]["id"],
            },
        )
    store.intervene_task(
        *key,
        expected_revision=task["revision"],
        kind="queue",
        content="Check after resume",
    )
    store.recover_nonterminal_tasks()
    recovered = store.get_task(*key)
    assert recovered is not None and recovered["status"] == "paused"
    interrupt, queued = recovered["interventions"]
    assert interrupt["status"] == "applied"
    assert queued["status"] == "pending"
    assert recovered["pending_intervention"] == queued


def test_reserved_guidance_cannot_be_redirected_or_bypassed(store: PostgresStore) -> None:
    task = add_plan(store, create_task(store))
    key = ("ws_demo", task["id"])
    first, second = [step["id"] for step in task["plan"]["steps"]]
    task = store.start_task(*key, expected_revision=task["revision"])
    task = store.intervene_task(
        *key, kind="queue", content="Generic", expected_revision=task["revision"],
        payload={"_guidance_receipt": {"requested_step_id": first}},
    )
    task = store.intervene_task(
        *key, kind="steer", content="Second only", expected_revision=task["revision"],
        requested_step_id=second,
    )
    generic, reserved = task["interventions"]
    assert generic["requested_step_id"] is None
    assert reserved["requested_step_id"] == second and reserved["target_step_id"] is None
    with pytest.raises(RepositoryConflict, match="already has reserved"):
        store.intervene_task(
            *key, kind="queue", content="Duplicate", expected_revision=task["revision"],
            requested_step_id=second,
        )
    with pytest.raises(ValueError, match="requested_step_id"):
        store.execute_task_command(*key, {
            "command": "pause", "idempotency_key": "pause", "expected_revision": task["revision"],
            "requested_step_id": second,
        })
    task = store.start_task_step(*key, first, expected_revision=task["revision"])
    with pytest.raises(RepositoryConflict, match="unstarted"):
        store.intervene_task(
            *key, kind="queue", content="Too late", expected_revision=task["revision"],
            requested_step_id=first,
        )
    with pytest.raises(RepositoryConflict, match="not next"):
        store.apply_task_intervention(*key, reserved["id"], expected_revision=task["revision"])
    task = store.complete_task_step(
        *key, first, expected_revision=task["revision"], output={"summary": "Done"}
    )
    task = store.start_task_step(*key, second, expected_revision=task["revision"])
    with pytest.raises(RepositoryConflict, match="not next"):
        store.apply_task_intervention(*key, generic["id"], expected_revision=task["revision"])
    task = store.apply_task_intervention(*key, reserved["id"], expected_revision=task["revision"])
    receipt = task["interventions"][1]
    assert receipt["requested_step_id"] == receipt["target_step_id"] == second
    assert receipt["target_attempt_id"] == task["plan"]["steps"][1]["attempts"][0]["id"]
    task = store.fail_task_step(
        *key, second, expected_revision=task["revision"], error={"message": "Try again"}
    )
    task = store.execute_task_command(*key, {
        "command": "retry", "step_id": second,
        "idempotency_key": "retry", "expected_revision": task["revision"],
    })
    assert task["plan"]["steps"][1]["status"] == "pending"
    with pytest.raises(RepositoryConflict, match="unstarted"):
        store.intervene_task(
            *key, kind="queue", content="Too late", expected_revision=task["revision"],
            requested_step_id=second,
        )
    assert task["interventions"][1] == receipt


@pytest.mark.parametrize("action", ["replace", "complete", "cancel"])
def test_unused_reservation_never_extends_or_moves_to_another_plan(
    store: PostgresStore, action: str
) -> None:
    task = add_plan(store, create_task(store), count=1)
    key = ("ws_demo", task["id"])
    task = store.start_task(*key, expected_revision=task["revision"])
    step = task["current_step_id"]
    task = store.intervene_task(
        *key, kind="queue", content="Only here", expected_revision=task["revision"],
        requested_step_id=step,
    )
    if action == "replace":
        task = store.request_task_pause(*key, expected_revision=task["revision"])
        task = store.mark_task_paused(*key, expected_revision=task["revision"])
        task = add_plan(store, task)
        with pytest.raises(RepositoryConflict, match="active plan"):
            store.intervene_task(
                *key, kind="queue", content="Old step", expected_revision=task["revision"],
                requested_step_id=step,
            )
        reason = "plan_replaced"
    elif action == "cancel":
        task = store.request_task_cancel(*key, expected_revision=task["revision"])
        task = store.mark_task_cancelled(*key, expected_revision=task["revision"])
        reason = "task_cancelled"
    else:
        task = store.start_task_step(*key, step, expected_revision=task["revision"])
        task = store.complete_task_step(
            *key, step, expected_revision=task["revision"], output={"summary": "Done"}
        )
        task = store.complete_task(
            *key, expected_revision=task["revision"], result={"summary": "Done"}
        )
        assert task["status"] == "completed" and len(task["plan"]["steps"]) == 1
        reason = "step_not_applied"
    (receipt,) = task["interventions"]
    assert receipt["status"] == "rejected" and receipt["reason"] == reason
    assert receipt["requested_step_id"] == step and receipt["target_step_id"] is None
    assert task["pending_intervention"] is None
