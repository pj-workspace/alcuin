"""Read-only export of completed outputs from a single current Task plan."""

from __future__ import annotations

import re
import unicodedata
from typing import Annotated, Any, Literal

from alcuin_documents import DocumentExportError, TaskReportSection, export_task_report
from alcuin_documents.export import MAX_EXPORT_CHARS
from fastapi import HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..reply_downloads import attachment_response, public_reply_sources, reply_text
from ..security import answer_update_contains_credentials, thread_title_secrets
from .service import TaskNotFound, TaskService, TaskStateConflict

ResourceId = Annotated[str, Field(min_length=1, max_length=160, pattern=r"^[^\s\p{Cc}]+$")]
_UNAVAILABLE = "A selected Task result is no longer available"


class TaskDownloadStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    step_id: ResourceId
    run_id: ResourceId


class TaskDownload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    plan_id: ResourceId
    steps: list[TaskDownloadStep] = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=100)
    format: Literal["docx", "md"]
    locale: Literal["zh", "en"]

    @field_validator("title", mode="before")
    @classmethod
    def plain_title(cls, value: Any) -> Any:
        if not isinstance(value, str):
            return value
        if (any(unicodedata.category(c) in {"Cc", "Cs", "Cf", "Zl", "Zp"} for c in value)
                or re.search(r"://|\[\[cite:|alcuin-citation:", value, re.I)):
            raise ValueError("Provide a plain, single-line title")
        return value.strip()


def _selected_steps(task: dict, payload: TaskDownload) -> list[dict]:
    plan = task.get("plan") or {}
    selected = {item.step_id: item.run_id for item in payload.steps}
    if (plan.get("id") != payload.plan_id or plan.get("task_id") != task["id"]
            or len(selected) != len(payload.steps) or len(set(selected.values())) != len(selected)):
        raise TaskStateConflict(_UNAVAILABLE)
    steps = [step for step in plan["steps"] if step["id"] in selected]
    if {step["id"] for step in steps} != selected.keys() or len(steps) != len(selected):
        raise TaskStateConflict(_UNAVAILABLE)
    for step in steps:
        # Storage returns attempts in ascending attempt number. Never fall back to an earlier Run.
        latest = step["attempts"][-1] if step["attempts"] else None
        if (step["task_id"] != task["id"] or step["status"] != "completed"
                or not latest or latest["status"] != "completed" or latest["task_id"] != task["id"]
                or latest["step_id"] != step["id"] or latest["run_id"] != selected[step["id"]]):
            raise TaskStateConflict(_UNAVAILABLE)
    return sorted(steps, key=lambda step: step["ordinal"])


def _completed_reply(service: TaskService, task: dict, step: dict) -> tuple[str, str]:
    workspace = task["workspace_id"]
    attempt = step["attempts"][-1]
    run_id = attempt["run_id"]
    link = service.repository.get_task_run_link(workspace, run_id)
    if (not link or link["workspace_id"] != workspace or link["task_id"] != task["id"]
            or link["step_id"] != step["id"] or link["attempt_id"] != attempt["id"] or link["run_id"] != run_id):
        raise TaskStateConflict(_UNAVAILABLE)
    run = service.repository.get_run(workspace, run_id)
    if (not run or run["id"] != run_id or run["workspace_id"] != workspace
            or run["thread_id"] != task["thread_id"] or run["status"] != "completed"
            or not (message_id := run.get("output_message_id"))):
        raise TaskStateConflict(_UNAVAILABLE)
    if task["status"] == "completed":
        # Legacy final snapshots omit message_id. The Run has exactly one assistant output.
        saved = (task.get("result") or {}).get("steps")
        if not isinstance(saved, list) or not any(
            isinstance(item, dict) and item.get("step_id") == step["id"] and item.get("run_id") == run_id
            and item.get("message_id") in (None, message_id) for item in saved
        ):
            raise TaskStateConflict(_UNAVAILABLE)
    message = service.repository.get_message(workspace, message_id)
    if (not message or message["id"] != message_id or message["workspace_id"] != workspace
            or message["thread_id"] != task["thread_id"] or message["run_id"] != run_id
            or message["role"] != "assistant" or message["status"] != "completed"):
        raise TaskStateConflict(_UNAVAILABLE)
    # get_run substitutes a neutral title for steps generated from private guidance.
    return run.get("task_step_title") or step["title"], reply_text(message)


def _sensitive_source(value: Any, secrets: tuple[str | None, ...]) -> bool:
    # Inspect original values. JSON escaping can conceal configured secrets containing quotes.
    if isinstance(value, dict):
        return any(_sensitive_source(item, secrets) for item in value.values())
    if isinstance(value, list):
        return any(_sensitive_source(item, secrets) for item in value)
    return isinstance(value, str) and answer_update_contains_credentials(value, secrets)


def download_task_result(service: TaskService, workspace: str, task_id: str, payload: TaskDownload) -> Response:
    task = service.repository.get_task(workspace, task_id)
    if not task or task["workspace_id"] != workspace or task["id"] != task_id:
        raise TaskNotFound("Task not found")
    secrets = thread_title_secrets(service.settings)
    if answer_update_contains_credentials(payload.title, secrets):
        raise HTTPException(status_code=422, detail="Invalid Task result title")
    sections = []
    remaining = MAX_EXPORT_CHARS
    for step in _selected_steps(task, payload):
        title, content = _completed_reply(service, task, step)
        remaining -= len(content)
        if remaining < 0:
            raise HTTPException(status_code=422, detail="Task report exceeds the document export size limit")
        if not content.strip() or any(answer_update_contains_credentials(text, secrets) for text in (title, content)):
            raise TaskStateConflict(_UNAVAILABLE)
        run_id = step["attempts"][-1]["run_id"]
        sources = public_reply_sources(service.repository.list_reply_citation_payloads(workspace, run_id))
        if _sensitive_source(sources, secrets):
            raise TaskStateConflict(_UNAVAILABLE)
        sections.append(TaskReportSection(ordinal=step["ordinal"], title=title, content=content, citations=sources))
    try:
        data = export_task_report(title=payload.title, sections=sections, locale=payload.locale, output_format=payload.format)
    except DocumentExportError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return attachment_response(data, payload.title, payload.format, "alcuin-task")
