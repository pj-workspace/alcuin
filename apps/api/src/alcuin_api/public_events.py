"""Project approval inputs for API clients without rewriting stored execution data."""
from __future__ import annotations

import json
from typing import Any, Iterable

from alcuin_core.contracts import EventType
from alcuin_core.tasks import approval_display_labels

from .security import approval_display_arguments, redact_text


_INVALID_INPUT = "Tool arguments failed validation."


def public_approval_request(request: dict[str, Any], secrets: Iterable[str | None]) -> dict[str, Any]:
    # Older approvals have no trusted preview. Never reconstruct one from private arguments.
    secrets = tuple(secrets)
    display = request.get("display_arguments")
    preview = approval_display_arguments(display, secrets)
    partial = (
        request.get("arguments_partial") is not False
        or display != preview
        or ("arguments" in request and request["arguments"] != preview)
    )
    public = {**request, "arguments": preview, "display_arguments": preview, "arguments_partial": partial}
    labels = approval_display_labels(public.pop("approval_labels", None), preview)
    if labels:
        serialized = json.dumps(labels, ensure_ascii=False)
        if redact_text(serialized, secrets) == serialized:
            public["approval_labels"] = labels
    return public


def public_execution_event(
    event: dict[str, Any], secrets: Iterable[str | None], *, embed: bool = False,
) -> dict[str, Any]:
    payload = event["payload"]
    kind = event["type"]
    if embed and kind == EventType.CONTEXT_ASSEMBLED:
        return {**event, "payload": {k: v for k, v in payload.items() if k not in {"approval_corrections", "answer_updates"}}}
    if embed and kind in {EventType.APPROVAL_REQUIRED, EventType.APPROVAL_DECIDED}:
        payload = {key: value for key, value in payload.items()
                   if key not in {"can_correct", "correction", "corrected_from_approval_id"}}
        event = {**event, "payload": payload}
    if kind == EventType.APPROVAL_DECIDED and isinstance(payload.get("correction"), str):
        # History may predate the operator's current credential configuration.
        return {**event, "payload": {**payload, "correction": redact_text(payload["correction"], secrets)}}
    # tool.requested can stream before the approval is recorded, or alone on cursor replay.
    if kind == EventType.APPROVAL_REQUIRED or (
        kind == EventType.TOOL_REQUESTED and (
            payload.get("mutating") is not False or "approval_id" in payload or "display_arguments" in payload
        )
    ):
        return {**event, "payload": public_approval_request(payload, secrets)}
    # Schema validation diagnostics can quote rejected values in both failure events.
    if kind == EventType.RUN_FAILED and payload.get("code") == "invalid_arguments":
        return {**event, "payload": {**payload, "message": _INVALID_INPUT}}
    if kind == EventType.TOOL_COMPLETED:
        error = payload.get("error")
        invalid = isinstance(error, dict) and error.get("code") == "invalid_arguments"
        if invalid or "arguments" in payload:
            # Legacy declarative UI failures also repeated the submitted form.
            public = {key: value for key, value in payload.items() if key != "arguments"}
            if invalid:
                public["error"] = {"code": "invalid_arguments", "message": _INVALID_INPUT}
            return {**event, "payload": public}
    return event
