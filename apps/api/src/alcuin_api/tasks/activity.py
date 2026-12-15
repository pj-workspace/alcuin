"""Operator-facing Task summaries and opaque keyset positions."""

import base64
import re
from datetime import datetime
from typing import Literal

from alcuin_core.contracts import StrictModel
from alcuin_core.tasks import TaskStatus
from fastapi import HTTPException

from ..security import answer_update_contains_credentials

ActivityScope = Literal["all", "open", "finished"]


class TaskActivityItem(StrictModel):
    task_id: str
    thread_id: str
    title: str
    status: TaskStatus
    completed_steps: int
    total_steps: int
    current_step_title: str | None
    updated_at: str


class TaskActivityPage(StrictModel):
    open_count: int
    items: list[TaskActivityItem]
    next_cursor: str | None


def activity_position(cursor: str | None) -> tuple[str, str] | None:
    if cursor is None:
        return None
    try:
        raw = base64.b64decode(cursor, altchars=b"-_", validate=True)
        timestamp, task_id = raw.decode("ascii").split("|")
        if (
            base64.urlsafe_b64encode(raw).decode() == cursor
            and timestamp.endswith("+00:00")
            and datetime.fromisoformat(timestamp).isoformat() == timestamp
            and re.fullmatch(r"task_[a-f0-9]{20}", task_id)
        ):
            return timestamp, task_id
    except ValueError:
        pass
    raise HTTPException(422, "Invalid Task activity cursor")


def activity_page(
    count: int, rows: list[dict], limit: int, secrets: tuple[str | None, ...],
) -> TaskActivityPage:
    def label(text: str, length: int) -> str:
        if answer_update_contains_credentials(text, secrets):
            return "[REDACTED]"
        return " ".join(text.split())[:length]

    # tasks.title may still contain the initial goal after a plan replacement.
    items = [
        TaskActivityItem(
            task_id=row["task_id"], thread_id=row["thread_id"],
            title=label(row["goal"], 120), status=row["status"],
            completed_steps=row["completed_steps"], total_steps=row["total_steps"],
            current_step_title=label(step, 160) if (step := row["current_step_title"]) else None,
            updated_at=row["updated_at"],
        )
        for row in rows[:limit]
    ]
    cursor = None
    if len(rows) > limit:
        last = items[-1]
        cursor = base64.urlsafe_b64encode(f"{last.updated_at}|{last.task_id}".encode()).decode()
    return TaskActivityPage(open_count=count, items=items, next_cursor=cursor)
