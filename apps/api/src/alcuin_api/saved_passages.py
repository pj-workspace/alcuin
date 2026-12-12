"""Workspace bookmarks rehydrate only the currently visible assistant text."""

import base64
import hashlib
import re
from typing import Literal

from fastapi import HTTPException
from pydantic import Field

from alcuin_core.contracts import (
    MessageCitationMarker, MessageReference, MessageReferenceInput, MessageSearchResult, StrictModel,
)
from alcuin_storage import ControlPlaneRepository

from .message_context import public_reference, reference_snapshot

PAGE_SIZE = 30


class SavedPassageInput(MessageReferenceInput):
    role: Literal["assistant"]


class SavedPassage(MessageSearchResult):
    role: Literal["assistant"]
    id: str
    saved_at: str
    citation_markers: list[MessageCitationMarker] | None = None


class PassageSearch(StrictModel):
    query: str = Field(default="", max_length=200, pattern=r"^[^\x00]*$")
    before: str | None = Field(default=None, min_length=1, max_length=128)

    def position(self) -> tuple[str, str] | None:
        if self.before is None:
            return None
        try:
            value = base64.b64decode(self.before, altchars=b"-_", validate=True).decode("ascii")
            timestamp, passage_id = value.split("|")
            if re.fullmatch(r"[0-9T:.+-]{20,32}", timestamp) and re.fullmatch(r"svp_[a-f0-9]{20}", passage_id):
                return timestamp, passage_id
        except ValueError:
            pass
        raise HTTPException(422, "Invalid saved passage cursor")


class PassagePage(StrictModel):
    items: list[SavedPassage]
    next_cursor: str | None = None


def _item(reference: MessageReference, text: str, row: dict) -> SavedPassage:
    part = reference_snapshot(reference, text)
    del part["type"]
    return SavedPassage(**part, id=row["id"], saved_at=row["saved_at"])


def save_passage(
    repository: ControlPlaneRepository, workspace_id: str, reference: MessageReference, text: str,
) -> SavedPassage:
    row = repository.save_passage(
        workspace_id, reference.thread_id, reference.run_id, reference.start, reference.end,
        hashlib.sha256(text.encode()).hexdigest(),
    )
    if row is None:
        raise HTTPException(404, "Message excerpt not found")
    return _item(reference, text, row)


def search_passages(
    repository: ControlPlaneRepository, workspace_id: str, payload: PassageSearch,
    secrets: tuple[str | None, ...],
) -> PassagePage:
    before = payload.position()
    query = payload.query.strip().casefold()
    items: list[SavedPassage] = []
    # Apply both the match and the lookahead to public text only. A hidden
    # title or range must not be discoverable via a match or an extra page.
    while True:
        rows = repository.saved_passage_sources(workspace_id, before, PAGE_SIZE + 1)
        for row in rows:
            pointer = SavedPassageInput(
                thread_id=row["thread_id"], run_id=row["run_id"], role="assistant",
                start=row["start"], end=row["end"],
            )
            reference = public_reference(pointer, row, secrets)
            if reference is None:
                continue
            if query not in reference.thread_title.casefold() and query not in reference.excerpt.casefold():
                continue
            if len(items) == PAGE_SIZE:
                last = items[-1]
                cursor = base64.urlsafe_b64encode(f"{last.saved_at}|{last.id}".encode()).decode()
                return PassagePage(items=items, next_cursor=cursor)
            items.append(_item(reference, row["source_text"], row))
        if len(rows) <= PAGE_SIZE:
            return PassagePage(items=items)
        before = rows[-1]["saved_at"], rows[-1]["id"]
