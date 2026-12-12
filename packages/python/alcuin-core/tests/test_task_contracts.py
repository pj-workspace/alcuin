from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from alcuin_core.tasks import (
    InvalidTaskTransition,
    Task,
    TaskCommand,
    TaskCommandName,
    TaskCreate,
    TaskEvent,
    TaskEventType,
    TaskPlan,
    TaskPlanProposalRequest,
    TaskPlanUpdate,
    TaskStatus,
    TaskStep,
    TaskStepDraft,
    TaskStepStatus,
    can_complete_task,
    can_transition_task,
    next_task_guidance,
    transition_task_status,
)


def test_task_create_and_plan_update_are_strict_api_contracts() -> None:
    create = TaskCreate(goal="Investigate the checkout incident")
    update = TaskPlanUpdate(
        expected_revision=3,
        steps=[TaskStepDraft(title="Collect evidence")],
    )

    assert create.steps == []
    assert update.expected_revision == 3
    assert update.steps[0].description == ""

    with pytest.raises(ValidationError):
        TaskCreate.model_validate({"goal": "Investigate", "unexpected": True})
    with pytest.raises(ValidationError):
        TaskCreate(goal="   ")


def test_submission_id_is_optional_and_requires_a_uuid4() -> None:
    assert TaskCreate(goal="Plan").submission_id is None
    assert TaskCreate(goal="Plan", submission_id=None).submission_id is None
    key = "acf3c793-803e-4024-b7e3-f9c7570d0684"
    assert TaskCreate(goal="Plan", submission_id=key).submission_id == key
    for invalid in ("", "draft", key.replace("-4024-", "-1024-"), key.replace("-b7e3-", "-17e3-")):
        with pytest.raises(ValidationError):
            TaskCreate(goal="Plan", submission_id=invalid)


def test_refinement_is_optional_and_normalizes_only_the_instruction() -> None:
    assert TaskPlanProposalRequest(goal="Plan").refinement is None
    assert TaskPlanProposalRequest(goal="Plan", refinement=None).refinement is None
    draft = TaskPlanProposalRequest.model_validate(
        {
            "goal": "Plan",
            "refinement": {
                "instruction": " " + "改" * 2_000 + "\n",
                "steps": [{"title": " Read "}] * 8,
            },
        }
    ).refinement
    assert draft is not None
    assert draft.instruction == "改" * 2_000
    assert draft.steps == [TaskStepDraft(title=" Read ", description="")] * 8


@pytest.mark.parametrize(
    "overrides",
    [
        {"instruction": " \n "},
        {"instruction": "x" * 2_001},
        {"goal": "Override"},
        {"steps": []},
        {"steps": [{"title": "Read"}] * 9},
        {"steps": [{"title": " "}]},
        {"steps": [{"title": "Read", "id": "persisted"}]},
    ],
)
def test_refinement_requires_a_valid_instruction_and_draft(overrides: dict) -> None:
    refinement = {"instruction": "Split", "steps": [{"title": "Read"}], **overrides}
    with pytest.raises(ValidationError):
        TaskPlanProposalRequest.model_validate({"goal": "Plan", "refinement": refinement})


def test_task_status_vocabulary_is_stable() -> None:
    assert {status.value for status in TaskStatus} == {
        "draft",
        "planning",
        "ready",
        "running",
        "pause_requested",
        "paused",
        "waiting_for_approval",
        "waiting_for_user",
        "cancel_requested",
        "cancelled",
        "completed",
        "failed",
    }


def test_task_model_controls_share_run_vocabulary_and_default_to_agent_settings() -> (
    None
):
    default = TaskCreate(goal="Create a brief")
    assert default.model_override is None
    assert default.reasoning_effort is None
    selected = TaskCreate(
        goal="Create a brief", model_override="deepseek-v4-pro", reasoning_effort="none"
    )
    assert selected.model_dump(mode="json")["reasoning_effort"] == "none"
    for controls in (
        {"model_override": ""},
        {"model_override": "model with spaces"},
        {"reasoning_effort": "ultra"},
    ):
        with pytest.raises(ValidationError):
            TaskCreate.model_validate({"goal": "Create a brief", **controls})


def test_task_control_events_have_explicit_stable_types() -> None:
    assert TaskEventType.STEP_RETRY_REQUESTED == "task.step.retry_requested"
    assert TaskEventType.INTERVENTION_STEERED == "task.intervention.steered"
    assert (
        TaskEventType.INTERVENTION_INTERRUPT_REQUESTED
        == "task.intervention.interrupt_requested"
    )


def test_task_transition_matrix_rejects_illegal_and_terminal_transitions() -> None:
    assert (
        transition_task_status(TaskStatus.DRAFT, TaskStatus.READY) is TaskStatus.READY
    )
    assert can_transition_task(TaskStatus.RUNNING, TaskStatus.PAUSE_REQUESTED)
    assert not can_transition_task(TaskStatus.DRAFT, TaskStatus.COMPLETED)

    with pytest.raises(InvalidTaskTransition):
        transition_task_status(TaskStatus.DRAFT, TaskStatus.COMPLETED)
    with pytest.raises(InvalidTaskTransition, match="Terminal Task status"):
        transition_task_status(TaskStatus.COMPLETED, TaskStatus.RUNNING)


def test_task_completion_requires_every_declared_step_to_be_safe() -> None:
    result = {"summary": "Incident contained"}
    assert can_complete_task([], result=result)
    assert can_complete_task(
        [TaskStepStatus.COMPLETED, TaskStepStatus.SKIPPED], result=result
    )
    assert not can_complete_task(
        [TaskStepStatus.COMPLETED, TaskStepStatus.PENDING], result=result
    )
    assert not can_complete_task([TaskStepStatus.COMPLETED], result=None)
    assert (
        transition_task_status(
            TaskStatus.RUNNING,
            TaskStatus.COMPLETED,
            step_statuses=[TaskStepStatus.COMPLETED, TaskStepStatus.SKIPPED],
            result=result,
        )
        is TaskStatus.COMPLETED
    )

    with pytest.raises(InvalidTaskTransition, match="non-empty result"):
        transition_task_status(
            TaskStatus.RUNNING,
            TaskStatus.COMPLETED,
            step_statuses=[TaskStepStatus.COMPLETED, TaskStepStatus.RUNNING],
            result=result,
        )
    with pytest.raises(InvalidTaskTransition, match="non-empty result"):
        transition_task_status(
            TaskStatus.RUNNING,
            TaskStatus.COMPLETED,
            step_statuses=[TaskStepStatus.COMPLETED],
        )


def test_completed_task_projection_cannot_hide_unfinished_steps() -> None:
    step = TaskStep(
        id="stp_1",
        task_id="tsk_1",
        ordinal=0,
        title="Collect evidence",
        status="running",
    )
    plan = TaskPlan(
        id="plan_1",
        task_id="tsk_1",
        steps=[step],
        updated_at="2026-08-30T00:00:00Z",
    )

    with pytest.raises(ValidationError, match="non-empty result"):
        Task(
            id="tsk_1",
            workspace_id="ws_1",
            thread_id="thr_1",
            goal="Investigate",
            status="completed",
            plan=plan,
            result={"summary": "Incomplete"},
            revision=2,
            created_at="2026-08-30T00:00:00Z",
            updated_at="2026-08-30T00:00:00Z",
        )


def test_task_command_schema_distinguishes_control_and_intervention_payloads() -> None:
    pause = TaskCommand(
        command="pause",
        idempotency_key="pause:tsk_1:1",
        expected_revision=2,
        expected_status="running",
    )
    steer = TaskCommand(
        command="steer",
        idempotency_key="steer:tsk_1:1",
        expected_revision=2,
        message="Check the new incident window before continuing.",
    )
    retry = TaskCommand(
        command="retry",
        idempotency_key="retry:stp_1:2",
        expected_revision=2,
        step_id="stp_1",
    )

    assert pause.command is TaskCommandName.PAUSE
    assert steer.message
    assert retry.step_id == "stp_1"

    with pytest.raises(ValidationError, match="require message"):
        TaskCommand(
            command="queue", idempotency_key="queue:tsk_1:1", expected_revision=2
        )
    with pytest.raises(ValidationError, match="require step_id"):
        TaskCommand(
            command="retry", idempotency_key="retry:tsk_1:1", expected_revision=2
        )
    with pytest.raises(ValidationError, match="only valid for retry"):
        TaskCommand(
            command="pause",
            idempotency_key="pause:tsk_1:2",
            expected_revision=2,
            step_id="stp_1",
        )


def test_withdraw_requires_only_an_intervention_target() -> None:
    payload = {
        "command": "withdraw",
        "idempotency_key": "withdraw:tsk_1:1",
        "expected_revision": 3,
    }
    valid = {**payload, "intervention_id": "tint_1"}
    assert TaskCommand.model_validate(valid).command is TaskCommandName.WITHDRAW
    for invalid in (
        payload,
        {**valid, "intervention_id": "  "},
        {**valid, "step_id": "stp_1"},
        {**valid, "message": "Replacement"},
        {**valid, "command": "cancel"},
        {**valid, "command": "queue", "message": "New guidance"},
    ):
        with pytest.raises(ValidationError):
            TaskCommand.model_validate(invalid)


def test_task_interventions_are_ordered_and_scoped_to_their_task() -> None:
    timestamp = "2026-08-30T00:00:00Z"
    task = Task(
        id="tsk_1",
        workspace_id="ws_1",
        thread_id="thr_1",
        goal="Investigate",
        status="draft",
        revision=0,
        plan=TaskPlan(id="plan_1", task_id="tsk_1", steps=[], updated_at=timestamp),
        created_at=timestamp,
        updated_at=timestamp,
    )
    assert task.interventions == []
    item = dict(task_id=task.id, kind="queue", created_at=timestamp, message="Check")
    payload = task.model_dump()
    payload["interventions"] = [
        dict(item, id="tint_z", status="rejected", reason="withdrawn"),
        dict(
            item,
            id="tint_a",
            status="applied",
            target_step_id="stp_1",
            target_attempt_id="attempt_1",
            target_run_id="run_1",
        ),
    ]
    history = Task.model_validate(payload).interventions
    assert [entry.id for entry in history] == ["tint_z", "tint_a"]
    payload["interventions"][0]["task_id"] = "other"
    with pytest.raises(ValidationError, match="interventions must belong"):
        Task.model_validate(payload)


def test_public_task_schemas_do_not_expose_private_reasoning_fields() -> None:
    forbidden = {"reasoning", "raw_reasoning", "chain_of_thought", "thought"}

    def property_names(value: Any) -> set[str]:
        if isinstance(value, dict):
            names = set(value.get("properties", {}))
            for nested in value.values():
                names.update(property_names(nested))
            return names
        if isinstance(value, list):
            names: set[str] = set()
            for nested in value:
                names.update(property_names(nested))
            return names
        return set()

    for model in (Task, TaskPlan, TaskStep, TaskCommand, TaskEvent):
        assert property_names(model.model_json_schema()).isdisjoint(forbidden)

    with pytest.raises(ValidationError, match="private reasoning"):
        TaskEvent(
            id="tevt_1",
            workspace_id="ws_1",
            task_id="tsk_1",
            sequence=1,
            type="task.started",
            timestamp="2026-08-30T00:00:00Z",
            payload={"nested": {"raw_reasoning": "never public"}},
        )


def test_approval_labels_only_describe_visible_fields() -> None:
    from alcuin_core.tasks import approval_display_labels

    preview = {"item_id": "A-1", "token": "hidden", "other": {"private": True}, "unsafe": "sk-example"}
    labels = {
        "zh": {"title": "更新记录", "fields": {"item_id": "编号", "missing": "不存在"}, "extra": "hidden"},
        "en": {"fields": {"item_id": "Item ID", "token": "Key", "other": "Extra", "unsafe": "Unsafe"}},
        "fr": {"title": "Modifier"},
    }
    assert approval_display_labels(labels, preview) == {
        "zh": {"title": "更新记录", "fields": {"item_id": "编号"}},
        "en": {"fields": {"item_id": "Item ID"}},
    }
    assert preview["item_id"] == "A-1" and "编号" not in preview
    assert approval_display_labels(labels, None) == {"zh": {"title": "更新记录"}}
    assert approval_display_labels(None, preview) == {}
    assert approval_display_labels({"en": [], "zh": {"fields": "invalid"}}, preview) == {}


@pytest.mark.parametrize("unsafe", [
    "Line\nbreak", "Tab\t", "Title\u202e", "a" * 49, "<b>Run</b>", "[Run](url)", "  ", "密码",
    "API key", "Bearer example", "sk-example", "ghp_example", "AKIAexample", "abc123" * 5, {}, None,
])
def test_approval_labels_reject_unsafe_text(unsafe: Any) -> None:
    from alcuin_core.tasks import approval_display_labels

    labels = {"en": {"title": unsafe, "fields": {"name": unsafe}}}
    assert approval_display_labels(labels, {"name": "Example"}) == {}


def test_requested_step_is_only_valid_for_guidance() -> None:
    payload = {
        "idempotency_key": "guide-1",
        "expected_revision": 3,
        "message": "Use a table",
        "requested_step_id": "step_2",
    }
    for name in ("queue", "steer"):
        assert TaskCommand(command=name, **payload).requested_step_id == "step_2"
    for invalid in (
        {"command": "queue", "requested_step_id": " "},
        {"command": "interrupt"},
        {"command": "retry", "step_id": "step_1"},
        {"command": "withdraw", "message": None, "intervention_id": "tint_1"},
    ):
        with pytest.raises(ValidationError, match="requested_step_id"):
            TaskCommand.model_validate({**payload, **invalid})


def test_next_guidance_prioritizes_assignment_then_request_then_fifo() -> None:
    first = {"kind": "queue", "status": "pending"}
    later = {**first, "kind": "steer"}
    reserved = {**first, "requested_step_id": "step_2"}
    assigned = {**first, "target_step_id": "step_2"}
    assert next_task_guidance([reserved, assigned], "step_1") is None
    assert next_task_guidance([reserved, first, later], "step_1") is first
    assert next_task_guidance([first, later, reserved], "step_2") is reserved
    assert next_task_guidance([first, reserved, assigned], "step_2") is assigned
