"""A Studio correction is historical input to later chat, never approval for another action."""
from copy import deepcopy
from types import SimpleNamespace

import pytest

from alcuin_api import context_composition as composition
from alcuin_api.config import Settings
from alcuin_core.contracts import AgentDefinition

NOTE = "Private audit note"


def decision_events(index):
    common = {"approval_id": f"approval-{index}", "tool": "test.write", "call_id": f"call-{index}"}
    return [
        {"run_id": f"r{index}", "id": f"request-{index}", "sequence": 1, "type": "approval.required",
         "payload": {**common, "can_correct": True, "arguments": {"value": "private argument"}}},
        {"run_id": f"r{index}", "id": f"event-{index}", "sequence": 2, "type": "approval.decided",
         "payload": {**common, "decision": "denied", "note": NOTE, "correction": f"choice-{index}."}},
    ]


@pytest.fixture
def history(monkeypatch):
    rows, events, summaries = [], [], []
    for index in range(1, 11):
        for role in ("user", "assistant"):
            rows.append({
                "id": f"{role}-{index}", "sequence": len(rows) + 1, "run_id": f"r{index}",
                "role": role, "status": "completed",
                "parts": [{"type": "text", "text": f"{role} text {index}"}],
            })
    rows.pop()  # The tenth user turn is awaiting a reply.

    def approvals(workspace_id, thread_id, run_ids):
        assert (workspace_id, thread_id) == ("ws", "thread")
        return [e for e in events if e["run_id"] in run_ids]

    def compact(*args, **kwargs):
        summaries.append({"id": f"summary-{len(summaries)}", **kwargs})
        return summaries[-1]

    repo = SimpleNamespace(
        list_messages=lambda *args, **kwargs: rows,
        list_message_attachments=lambda *args: [],
        list_thread_input_answers=lambda *args: [],
        list_thread_approval_events=approvals,
        get_run_customization_snapshot=lambda *args: None,
        get_active_compaction=lambda *args: summaries[-1] if summaries else None,
        create_compaction=compact,
    )
    monkeypatch.setattr(composition, "resolve_customization_context", lambda *args, **kwargs: SimpleNamespace(
        sections=[], thread_configuration_revision=0, workspace_preferences_revision=None))

    async def compose(**settings):
        composer = composition.RunContextComposer(repo, Settings(_env_file=None, **settings))
        return await composer.compose(
            workspace_id="ws", run={"id": "r10", "input_message_id": "user-10", "agent_version_id": "v1"},
            thread={"id": "thread", "context": {}}, include_approval_corrections=True,
            definition=AgentDefinition(identity={"name": "Test"}, instructions="Respond."),
            platform_protocol="Be accurate.",
        )

    return rows, events, summaries, compose


@pytest.mark.parametrize(("sources", "expected"), [
    (range(1, 10), range(4, 10)),  # newest six adjustments
    ((1, 2, 9), (2, 9)),  # ordinary turns without a correction also count
])
async def test_recent_approval_window_is_bounded_in_conversation_order(history, sources, expected):
    rows, events, _, compose = history
    original = deepcopy(rows)
    baseline = await compose()
    for index in reversed(sources):
        events.extend(decision_events(index))
    result = await compose()
    assert [item["event_id"] for item in result.approval_corrections] == [f"event-{i}" for i in expected]
    text = str(result.assembly.normalized_input())
    for index in sources:
        assert text.count(f"choice-{index}.") == int(index in expected)
    assert NOTE not in text and "private argument" not in text
    assert result.assembly.estimated_tokens > baseline.assembly.estimated_tokens
    assert original == rows


async def test_form_embed_and_task_turns_do_not_displace_or_supply_studio_corrections(history):
    rows, events, _, compose = history
    rows[-3]["parts"][0]["source"] = "embed"
    rows[-5]["parts"][0]["source"] = "requested_tool"
    rows[-7]["parts"] = [{"type": "task_instruction", "text": "Run task", "task_id": "t", "step_id": "s"}]
    for index in (1, 7, 8, 9):
        events.extend(decision_events(index))
    result = await compose()
    assert [ref["event_id"] for ref in result.approval_corrections] == ["event-1"]
    text = str(result.assembly.normalized_input())
    assert "choice-1." in text and text.count("choice-") == 1


async def test_only_the_latest_complete_corrections_that_fit_are_replayed(history):
    _, events, summaries, compose = history
    events.extend(decision_events(9))
    # The same Run can have several separate approvals. A later decision may
    # supersede an earlier one, so the older change must not survive alone.
    request, decision = decision_events(11)
    events.extend([{**request, "run_id": "r9", "sequence": 3}, {**decision, "run_id": "r9", "sequence": 4}])
    both = await compose()
    assert [ref["event_id"] for ref in both.approval_corrections] == ["event-9", "event-11"]
    source = next(m.content for m in both.assembly.messages if m.id == "user-9")
    assert source.index("choice-9.") < source.index("choice-11.")

    async def constrained(tokens):
        return await compose(context_window_tokens=8192, context_reserved_output_tokens=8192 - tokens,
                             context_reserved_tool_tokens=0, context_compaction_trigger_ratio=1.0)

    latest = await constrained(both.assembly.estimated_tokens - 1)
    assert [ref["event_id"] for ref in latest.approval_corrections] == ["event-11"]
    assert "choice-9." not in str(latest.assembly.normalized_input())
    assert "choice-11." in str(latest.assembly.normalized_input())
    neither = await constrained(latest.assembly.estimated_tokens - 1)
    assert not neither.approval_corrections and "choice-" not in str(neither.assembly.normalized_input())
    assert not summaries


@pytest.mark.parametrize("case", [
    "approved", "note-only", "different-call", "legacy", "credential", "failed", "duplicate", "revised",
])
async def test_untrusted_or_unrelated_approval_records_cannot_supply_a_correction(history, case):
    rows, events, _, compose = history
    request, decision = decision_events(9)
    events.extend([request, decision])
    if case == "approved":
        decision["payload"]["decision"] = "approved"
    elif case == "note-only":
        decision["payload"].pop("correction")
    elif case == "different-call":
        decision["payload"]["call_id"] = "unrelated"
    elif case == "legacy":
        request["payload"].pop("can_correct")
    elif case == "credential":
        decision["payload"]["correction"] = "Use newly-sensitive-value"
    elif case == "failed":
        rows[-2]["status"] = "failed"
    elif case == "duplicate":
        events.append({**decision, "id": "duplicate-decision", "sequence": 3})
    elif case == "revised":
        rows[-1]["parts"].append({"type": "question_revision", "run_id": "r9", "excerpt": "user text 9"})
    result = await compose(deepseek_api_key="newly-sensitive-value")
    assert not result.approval_corrections
    text = str(result.assembly.normalized_input())
    assert "choice-" not in text and NOTE not in text and "newly-sensitive-value" not in text


async def test_compaction_never_copies_adjustments_into_the_shared_summary(history):
    rows, events, summaries, compose = history
    original = deepcopy(rows)
    events.extend(decision_events(3))
    events.extend(decision_events(9))
    assert len((await compose()).approval_corrections) == 2
    compacted = await compose(context_window_tokens=8192, context_compaction_trigger_ratio=0.01)
    assert compacted.assembly.compaction_id
    assert "user-3" in summaries[0]["source_message_ids"] and "choice-" not in summaries[0]["summary"]
    for result in (compacted, await compose()):
        assert [item["event_id"] for item in result.approval_corrections] == ["event-9"]
        text = str(result.assembly.normalized_input())
        assert "choice-3." not in text and text.count("choice-9.") == 1
    assert rows == original
