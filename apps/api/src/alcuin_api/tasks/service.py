"""Application service for Workspace-scoped, durable Agent Tasks.

Task orchestration deliberately sits above ``AgentRuntime``. A Task can span several
Runs, while provider adapters continue to expose the stable single-Run stream contract.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from alcuin_core.contracts import AgentDefinition, RunCreate
from alcuin_core.tasks import (
    TaskCommand,
    TaskCreate,
    TaskPlanUpdate,
    TaskPlanProposal,
    TaskPlanProposalRequest,
)
from alcuin_storage import ControlPlaneRepository, RepositoryConflict

from ..config import Settings
from ..run_profile import resolve_run_model_controls
from ..security import answer_update_contains_credentials, redact_text, thread_title_secrets
from .activity import ActivityScope, TaskActivityPage, activity_page
from .planning import TaskPlanner


class TaskNotFound(LookupError):
    """Raised when a Task or its owning Thread is outside the current Workspace."""


class TaskStateConflict(RuntimeError):
    """Raised when a command targets a stale or incompatible Task state."""


DispatchCallback = Callable[[str, str], None]


class TaskService:
    """Authorize semantic Task commands and delegate atomic transitions to storage."""

    def __init__(
        self,
        repository: ControlPlaneRepository,
        *,
        settings: Settings | None = None,
        dispatch: DispatchCallback | None = None,
        planner: TaskPlanner | None = None,
        name_thread: DispatchCallback | None = None,
    ) -> None:
        self.repository = repository
        self.settings = settings if settings is not None else Settings()
        self._dispatch = dispatch
        self.planner = planner or TaskPlanner(repository, self.settings)
        self._name_thread = name_thread

    async def propose_plan(
        self,
        workspace_id: str,
        thread_id: str,
        payload: TaskPlanProposalRequest,
    ) -> TaskPlanProposal:
        thread = self.repository.get_thread(workspace_id, thread_id)
        if thread is None:
            raise TaskNotFound("Thread not found")
        record = self.repository.get_agent_version(
            workspace_id, str(thread["agent_version_id"])
        )
        if record is None:
            raise TaskNotFound("Task Agent definition not found")
        return await self.planner.propose(
            workspace_id,
            thread,
            AgentDefinition.model_validate(record["definition"]),
            payload,
        )

    def set_dispatch(self, dispatch: DispatchCallback) -> None:
        self._dispatch = dispatch

    def create(
        self,
        workspace_id: str,
        thread_id: str,
        payload: TaskCreate,
    ) -> dict[str, Any]:
        task, _ = self.submit(workspace_id, thread_id, payload)
        return task

    def submit(
        self,
        workspace_id: str,
        thread_id: str,
        payload: TaskCreate,
    ) -> tuple[dict[str, Any], bool]:
        thread = self.repository.get_thread(workspace_id, thread_id)
        if thread is None:
            raise TaskNotFound("Thread not found")
        definition_record = self.repository.get_agent_version(
            workspace_id, str(thread["agent_version_id"])
        )
        if definition_record is None:
            raise TaskNotFound("Task Agent definition not found")

        def validate_model() -> None:
            # Validate before creating any durable resource. These same controls are
            # revalidated for every Step, including retries and restart recovery.
            resolve_run_model_controls(
                self.settings,
                AgentDefinition.model_validate(definition_record["definition"]),
                RunCreate(
                    input=payload.goal,
                    provider_override=payload.provider_override,
                    model_override=payload.model_override,
                    reasoning_effort=payload.reasoning_effort,
                ),
                operator_thread=(self.repository, workspace_id, thread["agent_id"]),
            )

        try:
            task, created = self.repository.submit_task(
                workspace_id, thread_id, payload, validate_model=validate_model,
            )
        except RepositoryConflict as exc:
            raise TaskStateConflict(str(exc)) from exc
        if created and self._name_thread is not None:
            self._name_thread(workspace_id, thread_id)
        return self._public_task(task), created

    def _public_task(self, task: dict[str, Any]) -> dict[str, Any]:
        # Legacy continuations also copied messages into titles, descriptions
        # and step summaries. Redact display text without changing resource IDs.
        secrets = thread_title_secrets(self.settings)
        limits = {"title": 160, "step_title": 160, "description": 2_000, "message": 40_000}

        def clean(value: Any) -> Any:
            if isinstance(value, list):
                return [clean(entry) for entry in value]
            if not isinstance(value, dict):
                return value
            result = {}
            for name, item in value.items():
                if isinstance(item, str) and (name in limits or name in {"content", "summary", "goal"}):
                    safe = redact_text(item, secrets)
                    result[name] = item if item == safe else safe[:limits.get(name)]
                else:
                    result[name] = clean(item)
            return result

        public = clean(task)
        # A newly configured secret can invalidate a saved quote. Rewriting
        # the excerpt in place would invalidate offsets and marker positions.
        for receipt in public.get("clarifications", []):
            if reference := receipt.get("step_reference"):
                if answer_update_contains_credentials(reference["excerpt"], secrets):
                    receipt["step_reference"] = None
                else:
                    reference["thread_title"] = redact_text(reference["thread_title"], secrets)[:300]
        return public

    def public_event(self, event: dict[str, Any]) -> dict[str, Any]:
        return {**event, "payload": self._public_task(event["payload"])}

    def submitted_task(self, workspace_id: str, thread_id: str, submission_id: str) -> str | None:
        try:
            return self.repository.task_submission_id(workspace_id, thread_id, submission_id)
        except RepositoryConflict as exc:
            raise TaskNotFound("Thread not found") from exc

    def get(self, workspace_id: str, task_id: str) -> dict[str, Any]:
        task = self.repository.get_task(workspace_id, task_id)
        if task is None:
            raise TaskNotFound("Task not found")
        return self._public_task(task)

    def activity(
        self,
        workspace_id: str,
        *,
        scope: ActivityScope,
        before: tuple[str, str] | None,
        limit: int,
    ) -> TaskActivityPage:
        count, rows = self.repository.task_activity(
            workspace_id, scope=scope, before=before, limit=limit + 1,
        )
        return activity_page(count, rows, limit, thread_title_secrets(self.settings))

    def list(
        self,
        workspace_id: str,
        *,
        thread_id: str | None = None,
        statuses: tuple[str, ...] = (),
        limit: int = 50,
        current_first: bool = False,
    ) -> list[dict[str, Any]]:
        tasks = self.repository.list_tasks(
            workspace_id,
            thread_id=thread_id,
            statuses=statuses,
            limit=limit,
            current_first=current_first,
        )
        return [self._public_task(task) for task in tasks]

    def replace_plan(
        self,
        workspace_id: str,
        task_id: str,
        payload: TaskPlanUpdate,
    ) -> dict[str, Any]:
        if self.repository.get_task_status(workspace_id, task_id) is None:
            raise TaskNotFound("Task not found")
        try:
            task = self.repository.replace_task_plan(
                workspace_id,
                task_id,
                expected_revision=payload.expected_revision,
                steps=[step.model_dump(mode="json") for step in payload.steps],
                goal=payload.goal.strip() if payload.goal is not None else None,
            )
        except RepositoryConflict as exc:
            raise TaskStateConflict(str(exc)) from exc
        return self._public_task(task)

    def command(
        self,
        workspace_id: str,
        task_id: str,
        payload: TaskCommand,
    ) -> dict[str, Any]:
        if self.repository.get_task_status(workspace_id, task_id) is None:
            raise TaskNotFound("Task not found")
        command_request = payload.model_dump(mode="json", exclude_none=True)
        if payload.message is not None:
            # The request, event and guidance are persisted together.
            command_request["message"] = redact_text(
                payload.message, thread_title_secrets(self.settings)
            )
            if len(command_request["message"]) > 40_000:
                raise ValueError("Redacted Task command exceeds the message limit")
        try:
            command_result = self.repository.execute_task_command(
                workspace_id,
                task_id,
                command_request,
                include_replay_metadata=True,
            )
        except RepositoryConflict as exc:
            raise TaskStateConflict(str(exc)) from exc

        if self._dispatch is not None and not command_result["replayed"]:
            self._dispatch(workspace_id, task_id)
        # Idempotency preserves the command transition exactly once, while callers
        # still receive the latest resource projection if the Task has advanced.
        return self.get(workspace_id, task_id)
