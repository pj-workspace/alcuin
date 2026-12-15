"""Optional, individually selected records from completed task steps."""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
import hmac
import json
import re
import unicodedata

from alcuin_documents import TaskReportReceipt

from ..security import answer_update_contains_credentials


@dataclass(frozen=True, kw_only=True)
class ReportReceiptOption(TaskReportReceipt):
    key: str
    step_id: str
    run_id: str


def _portable(text: str, secrets: tuple[str | None, ...]) -> bool:
    return (
        isinstance(text, str) and 0 < len(text) <= 32_000 and bool(text.strip())
        and not any(unicodedata.category(c) in {"Cc", "Cf", "Cs"} and c not in "\t\n\r" for c in text)
        and not re.search(
            r"\[\[cite:|(?:answer|attachment|conversation|knowledge)://|alcuin-citation:|#alcuin-citation-|\[REDACTED\]",
            text, re.I,
        )
        and not answer_update_contains_credentials(text, secrets)
    )


def _timestamp(value: str | None) -> str | None:
    if value is None:
        return None
    instant = datetime.fromisoformat(value)
    if instant.tzinfo is None:
        raise ValueError("Missing time zone")
    return instant.astimezone(timezone.utc).isoformat()


def step_receipts(
    task: dict, step: dict, title: str, locale: str, secrets: tuple[str | None, ...], signing_key: str,
) -> list[ReportReceiptOption]:
    """Project only public, settled records. Always rederive keys from the authorized snapshot."""
    attempt = step["attempts"][-1]
    options = []
    for collection in ("clarifications", "approvals"):
        records = task.get(collection, [])
        identities = Counter(row.get("id") for row in records)
        for row in records:
            if (not row.get("id") or identities[row["id"]] != 1 or row.get("step_id") != step["id"]
                    or row.get("run_id") != attempt["run_id"] or row.get("attempt_id") != attempt["id"]):
                continue
            answer = None
            if collection == "clarifications":
                status = row.get("status")
                if status not in ("answered", "skipped"):
                    continue
                prompt = row.get("question")
                if status == "answered":
                    answer = row.get("answer")
                    if not _portable(answer, secrets):
                        continue
                at = row.get("answered_at")
            else:
                # Only storage-confirmed human decisions qualify. Approval alone
                # does not establish that the external operation succeeded.
                status = row.get("state")
                expected = {"approved": "approved", "failed": "approved", "succeeded": "approved", "denied": "denied"}
                if status not in expected or row.get("decision") != expected[status]:
                    continue
                prompt = (row.get("approval_labels") or {}).get(locale, {}).get("title") or row.get("title")
                if not prompt or prompt in ("Approve tool execution", "Approve extension action"):
                    prompt = title
                at = row.get("decided_at")
            if not _portable(prompt, secrets):
                continue
            try:
                at = _timestamp(at)
            except (ValueError, TypeError, OverflowError):
                continue
            # A key is a selection fingerprint, never authorization. Keep free
            # text, internal request IDs and private fields out of download requests.
            identity = [
                "task-report-receipt-v1", task["workspace_id"], task["thread_id"], task["id"],
                task["plan"]["id"], step["id"], step["ordinal"], title, attempt["id"], attempt["run_id"],
                collection, row["id"], status, prompt, answer, at,
            ]
            key = hmac.new(signing_key.encode(), json.dumps(identity, separators=(",", ":")).encode(), "sha256")
            options.append(ReportReceiptOption(
                key=key.hexdigest(), step_id=step["id"], run_id=attempt["run_id"],
                status=status, prompt=prompt, answer=answer, at=at,
            ))
    return sorted(options, key=lambda entry: entry.at or "")
