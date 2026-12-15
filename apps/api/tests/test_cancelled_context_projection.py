"""Cancelled output remains partial in model context, including compacted history."""
from copy import deepcopy
from types import SimpleNamespace

import pytest

from alcuin_api.config import Settings
from alcuin_api import context_composition as composition
from alcuin_context import ContextMessage
from alcuin_context.assembly import compaction_source_digest
from alcuin_core.contracts import AgentDefinition


def records():
    return [
        {"id": "user1", "sequence": 1, "role": "user", "run_id": "run1", "status": "completed", "parts": [{"type": "text", "text": "Prepare the report"}]},
        {"id": "partial1", "sequence": 2, "role": "assistant", "run_id": "run1", "status": "cancelled", "estimated_tokens": 1, "parts": [{"type": "text", "text": "The first finding is"}]},
        {"id": "user2", "sequence": 3, "role": "user", "run_id": "run2", "status": "completed", "parts": [{"type": "text", "text": "What happened?"}]},
    ]


def test_cancelled_projection_does_not_rewrite_persisted_message():
    message = records()[1]
    original = deepcopy(message)
    projected = composition.message_content(message)
    assert "incomplete" in projected
    assert "Do not automatically retry previously started actions" in projected
    assert "The first finding is" in projected
    assert message == original
    message["status"] = "completed"
    assert composition.message_content(message) == "The first finding is"


@pytest.mark.asyncio
@pytest.mark.parametrize("compacted", [False, True])
@pytest.mark.parametrize("partial_text", ["The first finding is", ""])
async def test_cancelled_context_counts_notice_and_keeps_status_outside_summary(monkeypatch, compacted, partial_text):
    source = records()
    source[1]["parts"] = [{"type": "text", "text": partial_text}]
    original = deepcopy(source)
    history = tuple(ContextMessage(id=row["id"], sequence=row["sequence"], role=row["role"], content=composition.message_content(row)) for row in source[:2])
    active = {
        "id": "summary1", "through_sequence": 2,
        # Deliberately simulate a truncated summary that lost its inline marker.
        "summary": "Assistant: The first finding is",
        "source_message_ids": ["user1", "partial1"],
        "source_digest": compaction_source_digest(history), "strategy": "extractive-turns-v1",
    } if compacted else None
    repository = SimpleNamespace(
        list_thread_input_answers=lambda *args: [],
        get_run_customization_snapshot=lambda *args: None,
        get_active_compaction=lambda *args: active,
    )
    monkeypatch.setattr(composition, "load_thread_messages", lambda *args, **kwargs: source)
    monkeypatch.setattr(composition, "resolve_customization_context", lambda *args, **kwargs: SimpleNamespace(sections=[], thread_configuration_revision=0, workspace_preferences_revision=None))
    composer = composition.RunContextComposer(repository, Settings())
    result = await composer.compose(
        workspace_id="ws_demo", run={"id": "run2", "agent_version_id": "v1", "input_message_id": "user2"},
        thread={"id": "thread1", "context": {}},
        definition=AgentDefinition.model_validate({"identity": {"name": "Test agent"}, "instructions": "Use the supplied evidence."}),
        platform_protocol="Be accurate.",
    )
    assert composition.CANCELLED_OUTPUT_NOTICE in result.assembly.system_prompt
    assert "partial1" in result.assembly.system_prompt
    assert source == original
    if compacted:
        assert result.assembly.compaction_id == "summary1"
        assert [message.id for message in result.assembly.messages] == ["user2"]
    else:
        partial = next(message for message in result.assembly.messages if message.id == "partial1")
        assert "Do not automatically retry previously started actions" in partial.content
        assert partial.estimated_tokens is None
        trace = next(entry for entry in result.assembly.trace if entry.id == "partial1")
        assert trace.estimated_tokens == composer.estimator.estimate_text(partial.content) + 4
        assert trace.estimated_tokens > original[1]["estimated_tokens"] + 4


@pytest.mark.parametrize("metadata", [{}, {"delivery": "after_reply"}])
def test_followup_provenance_stays_out_of_model_input(metadata):
    parts = [{"type": "text", "text": "Change direction"}, {"type": "followup", "run_id": "run_private", **metadata}]
    assert composition.message_content({"role": "user", "parts": parts}) == "Change direction"


@pytest.mark.asyncio
@pytest.mark.parametrize(("compacted", "failure_count"), [(False, 1), (True, 1), (True, 10)])
async def test_failed_reply_is_partial_in_live_context_and_legacy_summary(monkeypatch, compacted, failure_count):
    source = records()
    source[1]["status"] = "failed"
    current_question = source.pop()
    for i in range(2, failure_count + 1):
        source.extend([
            {**source[0], "id": f"earlier-question-{i}", "sequence": 2 * i - 1, "run_id": f"earlier-run-{i}"},
            {**source[1], "id": f"partial{i}", "sequence": 2 * i, "run_id": f"earlier-run-{i}"},
        ])
    source.append({**current_question, "sequence": len(source) + 1})
    original = deepcopy(source)
    # A previously stored digest used the original reply without a failure marker.
    sources = tuple(ContextMessage(id=row["id"], sequence=row["sequence"], role=row["role"],
                                   content=row["parts"][0]["text"]) for row in source[:-1])
    active = {
        "id": "legacy", "through_sequence": sources[-1].sequence, "summary": "Assistant: The first finding is",
        "source_message_ids": [message.id for message in sources], "source_digest": compaction_source_digest(sources),
        "strategy": "extractive-turns-v1",
    } if compacted else None
    repository = SimpleNamespace(list_thread_input_answers=lambda *args: [],
                                 get_run_customization_snapshot=lambda *args: None,
                                 get_active_compaction=lambda *args: active)
    monkeypatch.setattr(composition, "load_thread_messages", lambda *args, **kwargs: source)
    monkeypatch.setattr(composition, "resolve_customization_context", lambda *args, **kwargs: SimpleNamespace(
        sections=[], thread_configuration_revision=0, workspace_preferences_revision=None))
    composer = composition.RunContextComposer(repository, Settings())
    result = await composer.compose(
        workspace_id="ws_demo", run={"id": "run2", "agent_version_id": "v1", "input_message_id": "user2"},
        thread={"id": "thread1", "context": {}},
        definition=AgentDefinition.model_validate({"identity": {"name": "Test agent"}, "instructions": "Use evidence."}),
        platform_protocol="Be accurate.",
    )
    assert composition.FAILED_OUTPUT_NOTICE in result.assembly.system_prompt
    if failure_count == 1:
        assert 'Failed assistant message IDs: ["partial1"]' in result.assembly.system_prompt
    else:
        assert "(latest 8 of 10)" in result.assembly.system_prompt
        assert '"partial1"' not in result.assembly.system_prompt
        assert '"partial10"' in result.assembly.system_prompt
    assert composition.CANCELLED_OUTPUT_NOTICE not in result.assembly.system_prompt
    assert source == original
    if compacted:
        assert result.assembly.compaction_id == "legacy"
        assert [message.id for message in result.assembly.messages] == ["user2"]
    else:
        partial = next(message for message in result.assembly.messages if message.id == "partial1")
        assert partial.content == "[Incomplete reply after failure: partial1]\nThe first finding is"
        assert partial.estimated_tokens is None
