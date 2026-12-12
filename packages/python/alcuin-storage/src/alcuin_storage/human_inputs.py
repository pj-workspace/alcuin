"""Durable user clarification storage, mixed into the scoped SQL repository."""
import json
import uuid
from collections.abc import Callable, Mapping
from typing import Any

from alcuin_core.contracts import MessageReferenceInput, SavedMessageReference, answer_quote_locator, utc_now
from alcuin_core.human_input import HumanAnswer, HumanQuestion, StepReferenceInput
from .errors import RepositoryConflict


class HumanInputStorage:
    def _task_input_owner_locked(
        self, workspace_id: str, run_id: str,
    ) -> tuple[Mapping[str, Any] | None, dict | None]:
        # Task commands take the Task row first. Use that same order for input
        # claims and expiry so concurrent answer/cancel requests serialize.
        link = self.get_task_run_link(workspace_id, run_id)
        if not link:
            return None, None
        task = self._get_task_locked(workspace_id, link["task_id"], for_update=True)
        return task, link

    def _transition_task_input_locked(
        self, workspace_id: str, task: Mapping[str, Any], link: dict, input_id: str, status: str,
    ) -> None:
        waiting = status == "pending"
        previous = "running" if waiting else "waiting_for_user"
        following = "waiting_for_user" if waiting else "running"
        self._require_task_status(task, "process clarification for", {previous})
        if task["current_step_id"] != link["step_id"]:
            raise RepositoryConflict("Question no longer belongs to the current Task step")
        step = self._active_task_step_locked(workspace_id, task, link["step_id"])
        attempt = self._latest_task_attempt_locked(workspace_id, task["id"], step["id"])
        if (not attempt or attempt["id"] != link["attempt_id"]
                or step["status"] != previous or attempt["status"] != previous):
            raise RepositoryConflict("Question does not belong to the active Task attempt")
        self.connection.execute(
            "UPDATE task_steps SET status = ? WHERE workspace_id = ? AND task_id = ? AND id = ?",
            (following, workspace_id, task["id"], step["id"]),
        )
        self.connection.execute(
            """UPDATE task_step_attempts SET status = ?, updated_at = ?
            WHERE workspace_id = ? AND task_id = ? AND id = ?""",
            (following, utc_now(), workspace_id, task["id"], attempt["id"]),
        )
        self._set_task_dispatch_locked(workspace_id, task["id"], "blocked")
        self._record_task_transition_locked(
            workspace_id, task, expected_revision=int(task["revision"]),
            event_type="task.waiting_for_user" if waiting else "task.resumed",
            payload={"step_id": step["id"], "attempt_id": attempt["id"],
                     "run_id": link["run_id"], "input_id": input_id, "status": status},
            changes={"status": following, "control_reason": None},
            checkpoint_step_id=step["id"], checkpoint_attempt_id=attempt["id"],
        )

    def _pending_task_input_locked(self, workspace_id: str, task_id: str) -> Mapping[str, Any] | None:
        return self._one(
            """SELECT i.id, i.run_id FROM task_run_links l JOIN run_inputs i
            ON i.workspace_id = l.workspace_id AND i.run_id = l.run_id
            WHERE l.workspace_id = ? AND l.task_id = ?
              AND i.status = 'pending' AND i.continuation_json IS NOT NULL""",
            (workspace_id, task_id),
        )

    def _cancel_task_input_locked(self, workspace_id: str, task_id: str) -> None:
        pending = self._pending_task_input_locked(workspace_id, task_id)
        if pending:
            self.connection.execute(
                "UPDATE run_inputs SET continuation_json = NULL WHERE workspace_id = ? AND id = ?",
                (workspace_id, pending["id"]),
            )
            self.connection.execute(
                "UPDATE runs SET status = 'cancelled', completed_at = ? WHERE workspace_id = ? AND id = ?",
                (utc_now(), workspace_id, pending["run_id"]),
            )
            self._append_event_locked(workspace_id, pending["run_id"], "run.cancelled",
                                      {"reason": "Task operator interrupted the waiting step"})

    def list_task_clarifications(self, workspace_id: str, task_id: str) -> list[dict[str, Any]]:
        rows = self._all(
            """SELECT i.id, i.run_id, l.step_id, l.attempt_id, s.title AS step_title, i.created_at, i.answered_at,
              i.question_json, i.answer_json, CASE WHEN i.status = 'pending'
              AND i.continuation_json IS NULL THEN 'cancelled' ELSE i.status END AS status
            FROM task_run_links l JOIN run_inputs i
              ON i.workspace_id = l.workspace_id AND i.run_id = l.run_id
            JOIN task_steps s ON s.workspace_id = l.workspace_id AND s.task_id = l.task_id AND s.id = l.step_id
            WHERE l.workspace_id = ? AND l.task_id = ? ORDER BY i.created_at, i.id""",
            (workspace_id, task_id),
        )
        results = []
        for row in rows:
            result = dict(row)
            question = json.loads(result.pop("question_json"))
            answer = json.loads(result.pop("answer_json") or "{}")
            results.append({**result, "question": question["question"], "options": question["options"],
                            "answer": answer.get("answer") or None, "step_reference": answer.get("step_reference")})
        return results

    def suspend_run_for_input(self, workspace_id: str, run_id: str, question: dict, continuation: dict) -> dict:
        public = HumanQuestion.model_validate({key: question[key] for key in ("question", "options")}).model_dump()
        public["call_id"] = str(question["call_id"])
        self._validate_no_raw_secrets(public)
        self._validate_no_raw_secrets(continuation)
        if len(self._json(continuation).encode()) > 2_000_000:
            raise ValueError("Interaction continuation exceeds the safe size limit")
        input_id, created_at = f"inp_{uuid.uuid4().hex[:20]}", utc_now()
        with self.lock, self.connection:
            task, link = self._task_input_owner_locked(workspace_id, run_id)
            run = self._one("SELECT * FROM runs WHERE workspace_id = ? AND id = ? FOR UPDATE", (workspace_id, run_id))
            if not run or run["status"] != "running":
                raise RepositoryConflict("Run is not available for a question")
            if task:
                self._transition_task_input_locked(workspace_id, task, link, input_id, "pending")
            self.connection.execute(
                """INSERT INTO run_inputs
                (id, workspace_id, run_id, status, question_json, continuation_json, created_at)
                VALUES (?, ?, ?, 'pending', ?, ?, ?)""",
                (input_id, workspace_id, run_id, self._json(public), self._json(continuation), created_at),
            )
            self.connection.execute("UPDATE runs SET status = 'waiting_for_input' WHERE workspace_id = ? AND id = ?", (workspace_id, run_id))
            owner = {key: link[key] for key in ("task_id", "step_id", "attempt_id")} if link else {}
            return self._append_event_locked(workspace_id, run_id, "input.required", {**public, **owner, "input_id": input_id})

    def _step_reference_locked(
        self, workspace_id: str, task: Mapping[str, Any], selection: StepReferenceInput,
        snapshot: Callable[[MessageReferenceInput], dict],
    ) -> dict:
        # Task mutations take the parent row first. Also pin the source Run and
        # its unique assistant message through resolution and the answer claim.
        source = self._one(
            """SELECT s.id FROM task_steps s
            JOIN task_steps current_step ON current_step.workspace_id = s.workspace_id
              AND current_step.task_id = s.task_id AND current_step.plan_id = s.plan_id
            JOIN task_step_attempts a ON a.workspace_id = s.workspace_id AND a.task_id = s.task_id
              AND a.step_id = s.id
            JOIN task_run_links l ON l.workspace_id = s.workspace_id AND l.task_id = s.task_id
              AND l.step_id = s.id AND l.attempt_id = a.id
            JOIN runs r ON r.workspace_id = l.workspace_id AND r.id = l.run_id
            JOIN messages m ON m.workspace_id = r.workspace_id AND m.thread_id = r.thread_id AND m.run_id = r.id
            WHERE s.workspace_id = ? AND s.task_id = ? AND s.plan_id = ?
              AND current_step.id = ? AND s.position < current_step.position
              AND r.thread_id = ? AND r.id = ? AND m.role = 'assistant'
              AND s.status = 'completed' AND a.status = 'completed'
              AND r.status = 'completed' AND m.status = 'completed'
              AND a.attempt = (SELECT max(x.attempt) FROM task_step_attempts x
                  WHERE x.workspace_id = s.workspace_id AND x.task_id = s.task_id AND x.step_id = s.id)
              AND NOT EXISTS (SELECT 1 FROM task_step_attempts x
                  WHERE x.workspace_id = s.workspace_id AND x.task_id = s.task_id AND x.step_id = s.id
                    AND x.id <> a.id AND x.status = 'completed')
            FOR SHARE""",
            (workspace_id, task["id"], task["current_plan_id"], task["current_step_id"],
             task["thread_id"], selection.run_id),
        )
        if not source or selection.thread_id != task["thread_id"]:
            raise RepositoryConflict("The earlier step is unavailable")
        return self._snapshot_selection(selection, snapshot)

    @staticmethod
    def _snapshot_selection(
        selection: StepReferenceInput, snapshot: Callable[[MessageReferenceInput], dict],
    ) -> dict:
        pointer = MessageReferenceInput.model_validate(selection.model_dump(exclude={"excerpt"}))
        saved = SavedMessageReference.model_validate(snapshot(pointer))
        if any(getattr(saved, key) != value for key, value in selection.model_dump().items()):
            raise RepositoryConflict("The selected excerpt has changed")
        return saved.model_dump(exclude_none=True)

    def _earlier_reply(
        self, workspace_id: str, run_id: str, reference: MessageReferenceInput, *, lock: bool,
    ) -> bool:
        # The unique (run_id, role) messages establish turn order, independent of clock skew.
        # Pin the same output that the snapshot resolver will read during an answer claim.
        row = self._one(
            """SELECT src.parts_json AS source_parts, dst.parts_json AS target_parts
            FROM runs r JOIN messages m ON m.workspace_id = r.workspace_id AND m.thread_id = r.thread_id
              AND m.run_id = r.id AND m.role = 'assistant'
            JOIN messages src ON src.workspace_id = r.workspace_id AND src.thread_id = r.thread_id
              AND src.run_id = r.id AND src.role = 'user'
            JOIN runs target ON target.workspace_id = r.workspace_id AND target.thread_id = r.thread_id
            JOIN messages dst ON dst.workspace_id = target.workspace_id AND dst.thread_id = target.thread_id
              AND dst.run_id = target.id AND dst.role = 'user'
            WHERE r.workspace_id = ? AND r.thread_id = ? AND r.id = ? AND target.id = ?
              AND src.sequence < m.sequence AND m.sequence < dst.sequence
              AND r.status = 'completed' AND m.status = 'completed'
              AND src.status = 'completed' AND dst.status = 'completed'
              AND NOT EXISTS (SELECT 1 FROM task_run_links l WHERE l.workspace_id = r.workspace_id
                              AND l.run_id IN (r.id, target.id))
              AND NOT EXISTS (SELECT 1 FROM events e WHERE e.workspace_id = r.workspace_id
                              AND e.run_id IN (r.id, target.id) AND e.type = 'run.started'
                              AND e.payload_json::jsonb->>'invocation' = 'requested_tool')"""
            + (" FOR SHARE" if lock else ""),
            (workspace_id, reference.thread_id, reference.run_id, run_id),
        )
        if not row:
            return False
        for key in ("source_parts", "target_parts"):
            parts = json.loads(row[key])
            if not isinstance(parts, list) or any(
                not isinstance(part, dict) or part.get("type") == "task_instruction"
                or part.get("source") in ("embed", "requested_tool") for part in parts
            ):
                return False
        return True

    def get_input_reply_reference(self, workspace_id: str, run_id: str, input_id: str) -> dict | None:
        row = self._one(
            """SELECT answer_json FROM run_inputs WHERE workspace_id = ? AND run_id = ? AND id = ?
               AND status = 'answered' AND answered_at IS NOT NULL""",
            (workspace_id, run_id, input_id),
        )
        if not row:
            return None
        try:
            answer = json.loads(row["answer_json"])
            if not isinstance(answer, dict) or answer.get("skip") is not False:
                return None
            saved = SavedMessageReference.model_validate(answer.pop("reply_reference", None), strict=True)
            HumanAnswer.model_validate(answer, strict=True)
            if saved.role != "assistant" or "step_reference" in answer:
                return None
            if not self._earlier_reply(workspace_id, run_id, saved, lock=False):
                return None
            result = saved.model_dump(exclude_none=True)
            self._validate_no_raw_secrets(result)
            return result
        except (TypeError, ValueError):
            return None

    def answer_run_input(
        self, workspace_id: str, run_id: str, input_id: str, answer: dict, *,
        snapshot: Callable[[MessageReferenceInput], dict] | None = None,
    ) -> dict | None:
        payload = HumanAnswer.model_validate(answer)
        answer = payload.model_dump(exclude={"step_reference", "reply_reference"})
        self._validate_no_raw_secrets(answer)
        answered_at = utc_now()
        with self.lock, self.connection:
            task, link = self._task_input_owner_locked(workspace_id, run_id)
            run = self._one("SELECT * FROM runs WHERE workspace_id = ? AND id = ? FOR UPDATE", (workspace_id, run_id))
            row = self._one("SELECT * FROM run_inputs WHERE workspace_id = ? AND run_id = ? AND id = ? FOR UPDATE", (workspace_id, run_id, input_id))
            if not run or not row:
                return None
            if row["status"] != "pending" or run["status"] != "waiting_for_input":
                raise RepositoryConflict("This question is no longer waiting for an answer")
            status = "skipped" if answer["skip"] else "answered"
            saved_answer = answer.copy()
            if payload.step_reference:
                if not task or not snapshot or run["thread_id"] != task["thread_id"]:
                    raise RepositoryConflict("A step reference requires a Task question")
                saved_answer["step_reference"] = self._step_reference_locked(
                    workspace_id, task, payload.step_reference, snapshot,
                )
            if payload.reply_reference:
                if task or not snapshot or not self._earlier_reply(workspace_id, run_id, payload.reply_reference, lock=True):
                    raise RepositoryConflict("The earlier reply is unavailable")
                saved_answer["reply_reference"] = self._snapshot_selection(payload.reply_reference, snapshot)
            self._validate_no_raw_secrets(saved_answer)
            if task:
                self._transition_task_input_locked(workspace_id, task, link, input_id, status)
            question = json.loads(row["question_json"])
            continuation = json.loads(row["continuation_json"])
            self.connection.execute(
                """UPDATE run_inputs SET status = ?, answer_json = ?, answered_at = ?, continuation_json = NULL
                WHERE workspace_id = ? AND id = ?""",
                (status, self._json(saved_answer), answered_at, workspace_id, input_id),
            )
            # Atomic claim. A restart now fails this Run instead of replaying
            # already completed tools or reusing the same answer twice.
            self.connection.execute("UPDATE runs SET status = 'queued' WHERE workspace_id = ? AND id = ?", (workspace_id, run_id))
            owner = {key: link[key] for key in ("task_id", "step_id", "attempt_id")} if link else {}
            self._append_event_locked(workspace_id, run_id, "input.answered", {
                **owner,
                **({"has_reply_reference": True} if payload.reply_reference else {}),
                "input_id": input_id, "call_id": question["call_id"],
                "question": question["question"], **answer, "answered_at": answered_at,
            })
            self._append_event_locked(workspace_id, run_id, "tool.completed", {
                "tool": "human.ask", "call_id": question["call_id"], "status": "succeeded",
                "result_summary": "User chose to continue without answering" if answer["skip"] else "User answered the question",
                "duration_ms": 0,
            })
        return {"task_id": link["task_id"] if link else None, "id": input_id, "run_id": run_id, "workspace_id": workspace_id, "status": status,
                "question": question, "answer": saved_answer, "answered_at": answered_at, "continuation": continuation}

    def list_thread_input_events(self, workspace_id: str, thread_id: str, run_ids: list[str]) -> list[dict]:
        ids = list(dict.fromkeys(run_ids))
        if len(ids) > 50:
            raise ValueError("At most 50 Runs may be projected per Thread page")
        if not ids:
            return []
        placeholders = ",".join("?" for _ in ids)
        rows = self._all(
            f"""SELECT e.* FROM events e JOIN runs r ON r.workspace_id = e.workspace_id AND r.id = e.run_id
            WHERE e.workspace_id = ? AND r.thread_id = ? AND e.run_id IN ({placeholders})
              AND NOT EXISTS (SELECT 1 FROM task_run_links l WHERE l.workspace_id = r.workspace_id AND l.run_id = r.id)
              AND e.type IN ('input.required', 'input.answered') ORDER BY e.run_id, e.sequence LIMIT 400""",
            (workspace_id, thread_id, *ids),
        )
        return [self._execution_event_projection(row) for row in rows]

    def has_thread_answer_reference(
        self, workspace_id: str, thread_id: str, run_id: str, citation_id: str, reference: dict,
    ) -> bool:
        """Match a unique re-citation with its exact saved source, never a model-generated pointer."""
        return self._one(
            """SELECT 1 FROM runs r JOIN messages m ON m.workspace_id = r.workspace_id
              AND m.thread_id = r.thread_id AND m.run_id = r.id AND m.role = 'user'
            CROSS JOIN LATERAL jsonb_array_elements(m.parts_json::jsonb) part(value)
            WHERE r.workspace_id = ? AND r.thread_id = ? AND r.id = ?
              AND part.value = CAST(? AS jsonb)
              AND 1 = (SELECT count(*) FROM events e
                       WHERE e.workspace_id = r.workspace_id AND e.run_id = r.id
                         AND e.type = 'citation.created'
                         AND (e.payload_json::jsonb->>'citation_id' = ?
                              OR (e.payload_json::jsonb->>'source_run_id' = ?
                                  AND e.payload_json::jsonb->>'source_event_id' = ?)))
            LIMIT 1""",
            (workspace_id, thread_id, run_id, self._json(reference), citation_id,
             reference["run_id"], reference["event_id"]),
        ) is not None

    def get_thread_answer_update(
        self, workspace_id: str, thread_id: str, run_id: str, input_id: str, citation_id: str, locator: str,
    ) -> dict | None:
        """An accepted user message is durable even if its assistant reply fails."""
        rows = self._all(
            """SELECT m.parts_json, m.created_at, m.status, r.input FROM runs r
            JOIN messages m ON m.workspace_id = r.workspace_id AND m.thread_id = r.thread_id
              AND m.run_id = r.id AND m.role = 'user'
            WHERE r.workspace_id = ? AND r.thread_id = ? AND r.id = ?
              AND NOT EXISTS (SELECT 1 FROM task_run_links t
                              WHERE t.workspace_id = r.workspace_id AND t.run_id = r.id)
              AND 1 = (SELECT count(*) FROM events e
                       WHERE e.workspace_id = r.workspace_id AND e.run_id = r.id
                         AND e.type = 'citation.created'
                         AND (e.payload_json::jsonb->>'citation_id' = ?
                              OR e.payload_json::jsonb->>'locator' = ?
                              OR e.payload_json::jsonb->'metadata'->>'input_id' = ?))
            LIMIT 2""",
            (workspace_id, thread_id, run_id, citation_id, locator, input_id),
        )
        if len(rows) != 1 or rows[0]["status"] != "completed":
            return None
        row = rows[0]
        return {"parts": json.loads(row["parts_json"]), "answer": row["input"], "answered_at": row["created_at"]}

    def get_thread_answer_receipt(
        self, workspace_id: str, thread_id: str, run_id: str, input_id: str, citation_id: str, locator: str,
    ) -> dict | None:
        """A companion quote shares the input ID, never the answer's locator or citation ID."""
        # At most one answer and one private quote can share this input.
        # Include ID and locator collisions even if the input metadata differs.
        rows = self._all(
            """SELECT i.question_json, i.answer_json, i.answered_at, e.payload_json
               FROM run_inputs i
               JOIN runs r ON r.id = i.run_id AND r.workspace_id = i.workspace_id
               JOIN events e ON e.workspace_id = i.workspace_id AND e.run_id = i.run_id
               WHERE i.workspace_id = ? AND r.thread_id = ? AND i.run_id = ? AND i.id = ?
                 AND i.status = 'answered' AND i.answered_at IS NOT NULL
                 AND e.type = 'citation.created'
                 AND (e.payload_json::jsonb->>'citation_id' = ?
                      OR e.payload_json::jsonb->>'locator' = ?
                      OR e.payload_json::jsonb->'metadata'->>'input_id' = i.id)
               LIMIT 3""",
            (workspace_id, thread_id, run_id, input_id, citation_id, locator),
        )
        if not rows or len(rows) > 2:
            return None
        row = rows[0]
        try:
            question = json.loads(row["question_json"])
            answer = json.loads(row["answer_json"])
            if not isinstance(question, dict) or not isinstance(answer, dict) or answer.get("skip") is not False:
                return None
            if len(rows) == 2:
                if not isinstance(answer.get("reply_reference"), dict):
                    return None
                events = [json.loads(item["payload_json"]) for item in rows]
                quotes = [event for event in events if event.get("source") == "answer_quote"]
                if len(quotes) != 1:
                    return None
                quote = quotes[0]
                if (not quote.get("citation_id") or quote["citation_id"] == citation_id
                        or quote.get("locator") != answer_quote_locator(thread_id, run_id, input_id)
                        or quote.get("metadata") != {"kind": "answer_quote", "thread_id": thread_id,
                                                     "run_id": run_id, "input_id": input_id}):
                    return None
            question.pop("call_id", None)
            prompt = HumanQuestion.model_validate(question, strict=True)
            answer.pop("step_reference", None)
            answer.pop("reply_reference", None)
            reply = HumanAnswer.model_validate(answer, strict=True)
        except (TypeError, ValueError):
            return None
        return {"question": prompt.question, "answer": reply.answer, "answered_at": row["answered_at"]}

    def list_thread_input_answers(self, workspace_id: str, thread_id: str) -> list[dict]:
        rows = self._all(
            """SELECT i.id, i.run_id, i.question_json, i.answer_json FROM run_inputs i
            JOIN runs r ON r.id = i.run_id AND r.workspace_id = i.workspace_id
            WHERE i.workspace_id = ? AND r.thread_id = ? AND i.status IN ('answered', 'skipped')
            ORDER BY i.created_at DESC LIMIT 200""", (workspace_id, thread_id),
        )
        # A quote belongs to one continuation, never to later user-answer history.
        results = []
        for row in reversed(rows):
            answer = json.loads(row["answer_json"])
            answer.pop("step_reference", None)
            answer.pop("reply_reference", None)
            results.append({"id": row["id"], "run_id": row["run_id"],
                            "question": json.loads(row["question_json"]), "answer": answer})
        return results
