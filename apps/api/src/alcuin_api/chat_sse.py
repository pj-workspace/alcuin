from __future__ import annotations

from typing import Any

from alcuin_core.contracts import EventType


def project_execution_event(event: dict[str, Any]) -> list[dict[str, Any]]:
    """Project canonical execution events into Alcuin's compact chat stream."""
    payload = event.get("payload") if isinstance(event.get("payload"), dict) else {}
    common = {
        "eventId": event["id"],
        "runId": event["run_id"],
        "sequence": event["sequence"],
        "timestamp": event["timestamp"],
    }
    event_type = event["type"]
    if event_type == EventType.RUN_STARTED:
        return [{
            **common,
            "type": "meta",
            "provider": payload.get("provider"),
            "chatModel": payload.get("model"),
            "runtime": payload.get("runtime"),
            "thinking": payload.get("thinking", False),
            "reasoningEffort": payload.get("reasoning_effort"),
            "inputModalities": payload.get("input_modalities", ["text"]),
            "attachmentCount": payload.get("attachment_count", 0),
        }]
    if event_type == EventType.REASONING_DELTA:
        return [{**common, "type": "thinking-delta", "textDelta": payload.get("delta", "")}]
    if event_type == EventType.MESSAGE_DELTA:
        return [{**common, "type": "text-delta", "textDelta": payload.get("delta", "")}]
    if event_type == EventType.TOOL_REQUESTED:
        return [{
            **common,
            "type": "tool-call",
            "call_id": payload.get("call_id"),
            "name": payload.get("tool", "tool"),
            "input": payload.get("arguments", {}),
            "summary": payload.get("summary", "Tool requested"),
            "mutating": payload.get("mutating", False),
        }]
    if event_type == EventType.TOOL_COMPLETED:
        if payload.get("tool") == "web.search" and payload.get("source") == "user_web_query":
            outcome = payload.get("outcome")
            count = payload.get("result_count")
            if (outcome in ("results", "empty", "unavailable", "cancelled")
                    and type(count) is int and 0 <= count <= 5 and type(payload.get("degraded")) is bool):
                return [{
                    **common, "type": "tool-result", "name": "web.search", "source": "user_web_query",
                    "call_id": payload.get("call_id"),
                    "status": {"results": "success", "empty": "success", "unavailable": "failed", "cancelled": "cancelled"}[outcome],
                    "outcome": outcome, "result_count": count, "degraded": payload["degraded"],
                }]
            return []
        return [{
            **common,
            "type": "tool-result",
            "call_id": payload.get("call_id"),
            "name": payload.get("tool", "tool"),
            "status": "success" if payload.get("status") == "succeeded" else payload.get("status", "error"),
            "outputPreview": payload.get("result_summary", ""),
        }]
    if event_type == EventType.APPROVAL_REQUIRED:
        return [{**common, "type": "approval-required", **payload}]
    if event_type == EventType.APPROVAL_DECIDED:
        return [{**common, "type": "approval-decided", **payload}]
    if event_type in {EventType.INPUT_REQUIRED, EventType.INPUT_ANSWERED}:
        return [{**common, "type": "input-required" if event_type == EventType.INPUT_REQUIRED else "input-answered", **payload}]
    if event_type == EventType.ARTIFACT_UPDATED:
        return [{**common, "type": "artifact-updated", **payload}]
    if event_type == EventType.CITATION_CREATED:
        return [{**common, "type": "source-registry", "sources": [payload]}]
    if event_type == EventType.RUN_FAILED:
        return [{**common, "type": "error", "message": payload.get("message", "Run failed")}]
    if event_type == EventType.RUN_CANCEL_REQUESTED:
        return [{**common, "type": "cancel-requested", **payload}]
    if event_type == EventType.RUN_CANCELLED:
        return [{**common, "type": "cancelled", **payload}]
    if event_type == EventType.RUN_COMPLETED:
        mode = payload.get("mode")
        return [{**common, "type": "done", **({"mode": mode} if mode in ("provider", "local_preview", "tool_receipt") else {})}]
    return []
