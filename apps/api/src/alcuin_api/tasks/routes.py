"""FastAPI routes for durable Task resources and replayable Task events."""

from __future__ import annotations

import asyncio
import json
from typing import Annotated, Literal

from alcuin_core.tasks import Task, TaskCommand, TaskCreate, TaskPlanUpdate, TaskStatus
from alcuin_core.tasks import TaskPlanProposal, TaskPlanProposalRequest
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from fastapi.responses import StreamingResponse
from pydantic import UUID4

from ..security import RequestScope, resolve_scope
from .activity import ActivityScope, TaskActivityPage, activity_position
from .downloads import ResourceId, TaskDownload, download_task_result, report_receipts
from .report_receipts import ReportReceiptOption
from .service import TaskNotFound, TaskService, TaskStateConflict
from .planning import PlanningError


ScopeDependency = Annotated[RequestScope, Depends(resolve_scope)]


def _ensure_operator(scope: RequestScope) -> None:
    # Task orchestration currently belongs to Studio. The frozen Embed compatibility
    # surface is deliberately not expanded while the core Agent experience is hardened.
    if scope.embed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Task orchestration is unavailable to embedded sessions",
        )


def _task_error(error: Exception) -> HTTPException:
    if isinstance(error, TaskNotFound):
        return HTTPException(status_code=404, detail=str(error))
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={"code": "task_state_conflict", "message": str(error)},
    )


def _event_cursor(after: int, last_event_id: str | None) -> int:
    if last_event_id is None:
        return after
    normalized = last_event_id.strip()
    if not normalized or not normalized.isascii() or not normalized.isdecimal():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Last-Event-ID must be a non-negative Task event sequence",
        )
    return max(after, int(normalized))


def create_task_router(service: TaskService) -> APIRouter:
    router = APIRouter(tags=["tasks"])

    @router.post(
        "/v1/threads/{thread_id}/task-plan-proposals", response_model=TaskPlanProposal
    )
    async def propose_task_plan(
        thread_id: str,
        payload: TaskPlanProposalRequest,
        scope: ScopeDependency,
    ) -> TaskPlanProposal:
        _ensure_operator(scope)
        scope.require("run:create")
        try:
            return await service.propose_plan(scope.workspace_id, thread_id, payload)
        except TaskNotFound as exc:
            raise _task_error(exc) from exc
        except PlanningError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    @router.post(
        "/v1/threads/{thread_id}/tasks",
        status_code=201,
        responses={
            200: {"model": Task, "description": "Replayed Task submission"},
            409: {"description": "Submission ID already used with different Task content"},
        },
        response_model=Task,
    )
    async def create_task(
        thread_id: str,
        payload: TaskCreate,
        response: Response,
        scope: ScopeDependency,
    ) -> dict:
        _ensure_operator(scope)
        scope.require("run:create")
        try:
            task, created = service.submit(scope.workspace_id, thread_id, payload)
            if not created:
                response.status_code = status.HTTP_200_OK
            return task
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="Invalid Task submission") from exc
        except (TaskNotFound, TaskStateConflict) as exc:
            raise _task_error(exc) from exc

    @router.get("/v1/threads/{thread_id}/task-submissions/{submission_id}")
    async def check_submission(
        thread_id: str, submission_id: UUID4, response: Response, scope: ScopeDependency,
    ) -> dict[str, str | None]:
        _ensure_operator(scope)
        scope.require("run:read")
        response.headers["Cache-Control"] = "no-store"
        try:
            return {"task_id": service.submitted_task(scope.workspace_id, thread_id, str(submission_id))}
        except TaskNotFound as exc:
            raise _task_error(exc) from exc

    @router.get("/v1/task-activity")
    def task_activity(
        response: Response,
        scope: ScopeDependency,
        activity_scope: ActivityScope = Query(default="all", alias="scope"),
        limit: int = Query(default=20, ge=1, le=50),
        cursor: str | None = Query(default=None, min_length=1, max_length=128),
    ) -> TaskActivityPage:
        _ensure_operator(scope)
        scope.require("run:read")
        response.headers["Cache-Control"] = "no-store"
        return service.activity(
            scope.workspace_id, scope=activity_scope, before=activity_position(cursor), limit=limit,
        )

    @router.get("/v1/tasks", response_model=list[Task], response_model_exclude={"__all__": {"approvals"}})
    async def list_tasks(
        scope: ScopeDependency,
        thread_id: str | None = None,
        status_filter: list[TaskStatus] = Query(default=[], alias="status"),
        limit: int = Query(default=50, ge=1, le=100),
        current_first: bool = False,
    ) -> list[dict]:
        _ensure_operator(scope)
        scope.require("run:read")
        return service.list(
            scope.workspace_id,
            thread_id=thread_id,
            statuses=tuple(item.value for item in status_filter),
            limit=limit,
            current_first=current_first,
        )

    @router.get("/v1/tasks/{task_id}", response_model=Task)
    async def get_task(task_id: str, scope: ScopeDependency) -> dict:
        _ensure_operator(scope)
        scope.require("run:read")
        try:
            return service.get(scope.workspace_id, task_id)
        except TaskNotFound as exc:
            raise _task_error(exc) from exc

    @router.get("/v1/tasks/{task_id}/result/receipts")
    def get_report_receipts(
        task_id: str, plan_id: ResourceId, response: Response, scope: ScopeDependency,
        locale: Literal["en", "zh"] = "en",
    ) -> list[ReportReceiptOption]:
        _ensure_operator(scope)
        scope.require("run:read")
        response.headers["Cache-Control"] = "private, no-store"
        try:
            return report_receipts(service, scope.workspace_id, task_id, plan_id, locale)
        except (TaskNotFound, TaskStateConflict) as exc:
            raise _task_error(exc) from exc

    @router.post("/v1/tasks/{task_id}/result/download", response_class=Response)
    def download_result(task_id: str, payload: TaskDownload, scope: ScopeDependency) -> Response:
        # A synchronous endpoint keeps both the repository reads and rendering off the event loop.
        _ensure_operator(scope)
        scope.require("run:read")
        try:
            return download_task_result(service, scope.workspace_id, task_id, payload)
        except (TaskNotFound, TaskStateConflict) as exc:
            raise _task_error(exc) from exc

    @router.patch("/v1/tasks/{task_id}/plan", response_model=Task)
    async def replace_task_plan(
        task_id: str,
        payload: TaskPlanUpdate,
        scope: ScopeDependency,
    ) -> dict:
        _ensure_operator(scope)
        scope.require("run:create")
        try:
            return service.replace_plan(scope.workspace_id, task_id, payload)
        except (TaskNotFound, TaskStateConflict) as exc:
            raise _task_error(exc) from exc

    @router.post("/v1/tasks/{task_id}/commands", response_model=Task)
    async def command_task(
        task_id: str,
        payload: TaskCommand,
        scope: ScopeDependency,
    ) -> dict:
        _ensure_operator(scope)
        scope.require("run:create")
        try:
            return service.command(scope.workspace_id, task_id, payload)
        except ValueError as exc:
            # The repository rejects credential-shaped values. Never echo them.
            raise HTTPException(status_code=422, detail="Invalid Task command") from exc
        except (TaskNotFound, TaskStateConflict) as exc:
            raise _task_error(exc) from exc

    @router.get("/v1/tasks/{task_id}/events")
    async def stream_task_events(
        task_id: str,
        request: Request,
        scope: ScopeDependency,
        after: int = Query(default=0, ge=0),
        last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
    ) -> StreamingResponse:
        _ensure_operator(scope)
        scope.require("run:read")
        if service.repository.get_task_status(scope.workspace_id, task_id) is None:
            raise _task_error(TaskNotFound("Task not found"))
        cursor = _event_cursor(after, last_event_id)

        async def event_stream():
            nonlocal cursor
            idle_ticks = 0
            while True:
                if await request.is_disconnected():
                    return
                events = service.repository.list_task_events(
                    scope.workspace_id,
                    task_id,
                    after=cursor,
                    limit=500,
                )
                if events:
                    idle_ticks = 0
                    for event in events:
                        cursor = int(event["sequence"])
                        yield (
                            f"id: {cursor}\n"
                            f"event: {event['type']}\n"
                            f"data: {json.dumps(service.public_event(event), ensure_ascii=False)}\n\n"
                        )
                else:
                    idle_ticks += 1
                    current_status = service.repository.get_task_status(scope.workspace_id, task_id)
                    if current_status in {"cancelled", "completed", "failed"}:
                        terminal_events = service.repository.list_task_events(
                            scope.workspace_id,
                            task_id,
                            after=cursor,
                            limit=500,
                        )
                        for event in terminal_events:
                            cursor = int(event["sequence"])
                            yield (
                                f"id: {cursor}\n"
                                f"event: {event['type']}\n"
                                f"data: {json.dumps(service.public_event(event), ensure_ascii=False)}\n\n"
                            )
                        yield "data: [DONE]\n\n"
                        return
                    if idle_ticks % 20 == 0:
                        yield ": heartbeat\n\n"
                    await asyncio.sleep(0.1)

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    return router
