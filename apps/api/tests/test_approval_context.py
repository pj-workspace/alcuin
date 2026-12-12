"""A Studio correction is historical input to later chat, never approval for another action."""
import json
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


def linked_proposal(index=10, previous=9, start=4, outcome="succeeded"):
    request, decision = decision_events(index)
    request["payload"].update(corrected_from_approval_id=f"approval-{previous}", display_arguments={"target": "preview"})
    decision["payload"].pop("correction")
    decision["payload"]["decision"] = "denied" if outcome == "denied" else "approved"
    receipt = {
        "id": f"receipt-{index}", "type": "tool.completed",
        "payload": {"approval_id": f"approval-{index}", "tool": "test.write", "call_id": f"call-{index}",
                    "status": outcome, "result": "secret result", "result_summary": "private summary"},
    }
    return [{**e, "run_id": "r9", "sequence": start + i} for i, e in enumerate((request, decision, receipt))]


def projected_entries(result):
    content = next(m.content for m in result.assembly.messages if m.id == "user-9")
    assert content.startswith("user text 9\n\nHistorical user corrections to denied proposals")
    return json.loads(content.rsplit("\n", 1)[1])


@pytest.mark.parametrize("outcome", ["succeeded", "failed", "denied", "denied-without-receipt"])
async def test_only_the_linked_proposal_status_is_added_to_the_private_context(history, outcome):
    rows, events, _, compose = history
    events.extend(decision_events(9))
    events.extend(linked_proposal(outcome=outcome.split("-")[0]))
    if outcome == "denied-without-receipt":
        events.pop()
    events.reverse()
    original = deepcopy((rows, events))
    result = await compose()
    assert projected_entries(result) == [
        {"change": "choice-9.", "next_proposal": "declined" if outcome.startswith("denied") else outcome}
    ]
    assert list(result.approval_corrections) == [{"run_id": "r9", "approval_id": "approval-9", "event_id": "event-9"}]
    text = str(result.assembly.normalized_input())
    for private in (NOTE, "private argument", "preview", "secret result", "private summary", "call-10", "approval-10"):
        assert private not in text
    assert (rows, events) == original


@pytest.mark.parametrize(("target", "field", "value"), [
    (0, "corrected_from_approval_id", None), (0, "corrected_from_approval_id", "other"),
    (0, "task_id", "t"), (0, "source", "extension.ui_block"), (1, "attempt_id", "a"),
    (1, "correction", "invalid extra change"), (1, "approval_id", "other"), (1, "tool", "other"), (1, "call_id", "other"), (1, "decision", "denied"),
    (2, "approval_id", None), (2, "approval_id", "other"), (2, "tool", "other"), (2, "call_id", "other"),
    (2, "status", "pending"), (2, "source", "extension.ui_block"),
])
async def test_mismatched_evidence_leaves_the_proposal_outcome_unknown(history, target, field, value):
    _, events, _, compose = history
    proposal = linked_proposal()
    proposal[target]["payload"][field] = value
    events.extend(decision_events(9) + proposal)
    assert projected_entries(await compose()) == [{"change": "choice-9."}]


@pytest.mark.parametrize("case", [
    "different-tool", "different-run", "missing-decision", "approved-only", "duplicate-request", "duplicate-decision",
    "conflicting-receipt", "duplicate-link", "overlap", "intervening", "early-receipt", "late-receipt", "tied", "duplicate-id",
])
async def test_ambiguous_or_incomplete_history_never_implies_execution(history, case):
    _, events, _, compose = history
    request, decision, receipt = proposal = linked_proposal()
    events.extend(decision_events(9) + proposal)
    if case == "different-tool":
        for e in proposal:
            e["payload"]["tool"] = "other"
    elif case == "different-run":
        receipt["run_id"] = "r8"
    elif case == "missing-decision":
        events.remove(decision)
    elif case == "approved-only":
        events.remove(receipt)
    elif case in ("duplicate-request", "duplicate-decision", "conflicting-receipt"):
        extra = deepcopy({"duplicate-request": request, "duplicate-decision": decision,
                          "conflicting-receipt": receipt}[case])
        if case == "conflicting-receipt":
            extra["payload"]["status"] = "failed"
        events.append({**extra, "id": "extra", "sequence": 7})
    elif case == "duplicate-link":
        events.extend(linked_proposal(index=11, start=7))
    elif case == "overlap":
        events[1]["sequence"] = 3
        events.append({**decision_events(11)[0], "run_id": "r9", "sequence": 2})
    elif case in ("intervening", "late-receipt"):
        other = decision_events(11)[0]
        events.append({**other, "run_id": "r9", "sequence": 3 if case == "intervening" else 7})
        if case == "late-receipt":
            receipt["sequence"] = 8
    elif case == "early-receipt":
        receipt["sequence"] = 3
    elif case == "tied":
        decision["sequence"] = request["sequence"]
    elif case == "duplicate-id":
        receipt["id"] = decision["id"]
    assert projected_entries(await compose()) == [{"change": "choice-9."}]


async def test_repeated_changes_keep_only_the_immediate_outcome_and_fit_as_whole_entries(history):
    _, events, _, compose = history
    events.extend(decision_events(9))
    events.extend(linked_proposal(outcome="denied"))
    events[-2]["payload"]["correction"] = "choice-10."
    events.extend(linked_proposal(index=11, previous=10, start=7))
    both = await compose()
    entries = [{"change": "choice-9.", "next_proposal": "declined"},
               {"change": "choice-10.", "next_proposal": "succeeded"}]
    assert projected_entries(both) == entries

    async def constrained(tokens):
        return await compose(context_window_tokens=8192, context_reserved_output_tokens=8192 - tokens,
                             context_reserved_tool_tokens=0, context_compaction_trigger_ratio=1.0)

    latest = await constrained(both.assembly.estimated_tokens - 1)
    assert projected_entries(latest) == entries[1:]
    assert [ref["event_id"] for ref in latest.approval_corrections] == ["event-10"]
    exact = latest.assembly.estimated_tokens
    assert projected_entries(await constrained(exact)) == entries[1:]
    neither = await constrained(exact - 1)
    assert not neither.approval_corrections and "choice-" not in str(neither.assembly.normalized_input())


async def test_reused_call_id_needs_a_receipt_bound_to_the_new_approval(history):
    _, events, _, compose = history
    events.extend(decision_events(9))
    events.append(linked_proposal(index=9, start=1, outcome="denied")[-1])
    proposal = linked_proposal()
    for event in proposal:
        event["payload"]["call_id"] = "call-9"
    events.extend(proposal)
    assert projected_entries(await compose()) == [{"change": "choice-9.", "next_proposal": "succeeded"}]
    events[-1]["payload"].pop("approval_id")
    assert projected_entries(await compose()) == [{"change": "choice-9."}]


@pytest.mark.parametrize("status", ["succeeded", "failed"])
async def test_contradictory_source_receipt_keeps_the_change_but_breaks_attribution(history, status):
    _, events, _, compose = history
    events.extend(decision_events(9))
    events.append(linked_proposal(index=9, start=1, outcome=status)[-1])
    events.extend(linked_proposal())
    assert projected_entries(await compose()) == [{"change": "choice-9."}]
