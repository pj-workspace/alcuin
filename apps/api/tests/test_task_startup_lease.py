from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from typing import Any

import pytest

from alcuin_api.tasks import TaskCoordinator
from alcuin_storage import PostgresStore
from support import create_test_store
from test_task_recovery_boundaries import (
    WORKSPACE_ID,
    _create_task,
    _ForbiddenReplayRunner,
    _wait_for_task,
)


def _claimed_step(store: PostgresStore) -> dict[str, Any]:
    task = _create_task(store)
    task_id = task["id"]
    task = store.start_task(WORKSPACE_ID, task_id, expected_revision=task["revision"])
    assert store.claim_task_dispatch(WORKSPACE_ID, task_id, "previous-worker")
    return store.start_task_step(
        WORKSPACE_ID, task_id, task["current_step_id"], expected_revision=task["revision"]
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("completed_run", [False, True])
async def test_startup_rechecks_only_the_observed_lease(completed_run: bool) -> None:
    store = create_test_store()
    runner = _ForbiddenReplayRunner()
    coordinator = TaskCoordinator(store, runner)
    try:
        task = _claimed_step(store)
        task_id = task["id"]
        step = task["plan"]["steps"][0]
        attempt_id = step["attempts"][0]["id"]
        queued = store.intervene_task(
            WORKSPACE_ID, task_id, expected_revision=task["revision"],
            kind="queue", content="Keep the result short.",
        )
        store.apply_task_intervention(
            WORKSPACE_ID, task_id, queued["pending_intervention"]["id"],
            expected_revision=queued["revision"],
        )
        if completed_run:
            thread = store.get_thread(WORKSPACE_ID, task["thread_id"])
            assert thread
            run = store.create_run(
                WORKSPACE_ID, task["thread_id"], thread["agent_version_id"], "Completed step",
            )
            store.link_task_run(WORKSPACE_ID, task_id, step["id"], attempt_id, run["id"])
            store.set_run_status(WORKSPACE_ID, run["id"], "completed")

        # Simulate a restart near the end of a normal dispatch lease.
        with store.lock, store.connection:
            store.connection.execute(
                "UPDATE task_dispatch SET lease_expires_at = ? WHERE task_id = ?",
                ((datetime.now(timezone.utc) + timedelta(milliseconds=400)).isoformat(), task_id),
            )
        assert coordinator.recover() == []
        later = _create_task(store)
        later = store.start_task(WORKSPACE_ID, later["id"], expected_revision=later["revision"])
        expected = "completed" if completed_run else "paused"
        recovered = await _wait_for_task(store, task_id, expected)
        assert recovered["interventions"][0]["target_attempt_id"] == attempt_id
        assert store.get_task(WORKSPACE_ID, later["id"])["status"] == "running"
        assert runner.calls == 0
    finally:
        await coordinator.close()
        store.close()


@pytest.mark.asyncio
async def test_renewal_invalidates_startup_snapshot_even_if_new_lease_expires(monkeypatch) -> None:
    store = create_test_store()
    coordinator = TaskCoordinator(store, _ForbiddenReplayRunner())
    try:
        task = _claimed_step(store)
        deferred = []
        assert store.recover_nonterminal_tasks(deferred_leases=deferred) == []
        (lease,) = deferred
        assert store.recover_nonterminal_tasks(expected_lease=lease) == []
        assert store.renew_task_dispatch(WORKSPACE_ID, task["id"], "previous-worker")
        assert coordinator.recover() == []
        checks = list(coordinator._lease_checks)
        assert len(checks) == 1
        await asyncio.sleep(0)
        await coordinator.close()
        assert checks[0].cancelled()

        future = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
        monkeypatch.setattr("alcuin_storage.repository.utc_now", lambda: future)
        assert store.recover_nonterminal_tasks(expected_lease=lease) == []
        assert store.get_task(WORKSPACE_ID, task["id"])["status"] == "running"
    finally:
        await coordinator.close()
        store.close()
