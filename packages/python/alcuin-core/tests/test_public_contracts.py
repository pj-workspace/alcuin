import pytest
from pydantic import ValidationError

from alcuin_core.contracts import (
    AgentDefinition,
    EventType,
    ExtensionManifest,
    ReasoningEffort,
    RunCreate,
    SavedMessageReference,
    ThreadDetail,
)
from alcuin_core.tools import ToolContext, ToolResult


def test_saved_quote_only_accepts_ordered_exact_assistant_marker_spans():
    marker = {"start": 1, "end": 12, "citation_id": "s1"}
    quote = {
        "type": "message_reference", "thread_id": "thread", "thread_title": "Report", "run_id": "run",
        "role": "assistant", "start": 800, "end": 812, "excerpt": "🌍[[cite:s1]]",
        "created_at": "2026-12-12T12:00:00Z", "citation_markers": [marker],
    }
    assert SavedMessageReference.model_validate(quote).model_dump() == quote
    for change in [
        {"role": "user"}, {"citation_markers": [marker, marker]},
        {"citation_markers": [{**marker, "citation_id": "s2"}]},
        {"citation_markers": [{**marker, "end": 13}]},
    ]:
        with pytest.raises(ValidationError):
            SavedMessageReference.model_validate({**quote, **change})


def test_core_contracts_are_importable_without_the_api_application() -> None:
    definition = AgentDefinition.model_validate(
        {
            "identity": {"name": "Portable Agent"},
            "instructions": "Use only the context and capabilities explicitly provided.",
        }
    )
    manifest = ExtensionManifest.model_validate(
        {
            "id": "example.tools",
            "name": "Example Tools",
            "version": "0.1.0",
            "entrypoints": [{"type": "builtin", "adapter": "example"}],
        }
    )

    assert definition.identity.name == "Portable Agent"
    assert manifest.id == "example.tools"
    assert EventType.RUN_STARTED == "run.started"
    assert EventType.CONTEXT_ASSEMBLED == "context.assembled"
    assert EventType.CONTEXT_COMPACTION_COMPLETED == "context.compaction.completed"


def test_tool_envelopes_are_framework_neutral() -> None:
    context = ToolContext("ws_test", "run_test", {"record": {"id": "REC-1"}})
    result = ToolResult(data={"record_id": "REC-1"}, summary="Record found")

    assert context.thread_context["record"]["id"] == "REC-1"
    assert result.model_content() == '{"record_id":"REC-1"}'


def test_tool_result_can_separate_model_content_from_public_event_data() -> None:
    result = ToolResult(
        data={"content": "provider-only text"},
        summary="Loaded content",
        public_data={"digest": "a" * 64, "size": 18},
    )

    assert "provider-only text" in result.model_content()
    assert result.event_data() == {"digest": "a" * 64, "size": 18}


def test_run_controls_remain_optional_and_provider_neutral() -> None:
    inherited = RunCreate(input="Use the Agent defaults")
    controlled = RunCreate(
        input="Use this run profile",
        model_override="deepseek-v4-pro",
        reasoning_effort="medium",
        thinking=False,
    )

    assert inherited.model_override is None
    assert inherited.reasoning_effort is None
    assert inherited.thinking is None
    assert controlled.reasoning_effort is ReasoningEffort.MEDIUM


def test_followup_requires_regular_chat_with_explicit_text() -> None:
    followup = RunCreate(input="Continue here", followup_to_run_id="run_prev")
    assert followup.followup_to_run_id == "run_prev"
    assert followup.followup_delivery is None
    delayed = RunCreate(input="Continue here", followup_to_run_id="run_prev", followup_delivery="after_reply")
    assert delayed.model_dump(exclude_none=True)["followup_delivery"] == "after_reply"
    with pytest.raises(ValidationError, match="followup_delivery requires followup_to_run_id"):
        RunCreate(input="Continue here", followup_delivery="after_reply")
    with pytest.raises(ValidationError, match="followup_delivery"):
        RunCreate.model_validate({"input": "Continue", "followup_to_run_id": "run_prev", "followup_delivery": "later"})
    for payload in [
        {"input": "  ", "attachment_ids": ["attachment"]},
        {
            "input": "Use tool",
            "requested_tool": {"name": "operate", "extension_manifest_id": "some.ext", "ui_block_id": "entry"},
        },
    ]:
        with pytest.raises(ValidationError, match="follow-ups require explicit text"):
            RunCreate.model_validate({**payload, "followup_to_run_id": "run_prev"})


def test_thread_adjustment_receipt_only_contains_context_event_pointers():
    ref = {"run_id": "before", "approval_id": "a", "event_id": "decision"}
    event = {
        "id": "ctx", "run_id": "reply", "sequence": 2, "type": "context.assembled",
        "timestamp": "2026-12-12T12:00:00Z", "payload": {"approval_corrections": [ref]},
    }
    detail = {"thread": {}, "messages": [], "runs": [{"id": "reply"}, {"id": "before"}]}
    parsed = ThreadDetail.model_validate({**detail, "correction_context_events": [event]})
    assert parsed.correction_context_events[0].payload == event["payload"]
    for invalid in (
        {"run_id": "unknown"}, {"type": "approval.decided"},
        {"payload": {**event["payload"], "entries": []}},
        {"payload": {"approval_corrections": [{**ref, "run_id": "reply"}]}},
        {"payload": {"approval_corrections": [{**ref, "run_id": "other"}]}},
        {"payload": {"approval_corrections": [{**ref, "note": "text"}]}},
        {"payload": {"approval_corrections": [ref] * 7}},
    ):
        with pytest.raises(ValidationError):
            ThreadDetail.model_validate({**detail, "correction_context_events": [{**event, **invalid}]})


def test_answer_update_requires_only_a_pointer_and_plain_answer():
    pointer = {"run_id": "source", "event_id": "citation"}
    data = {"updates_answer": pointer, "input": "  " + "答" * 4000 + "\n", "thinking": True}
    assert RunCreate.model_validate(data).input == "答" * 4000
    for extra in [
        {"input": " "}, {"input": "a" * 4001}, {"input": "abc\x00"}, {"input": "data:text/plain,inline"},
        {"updates_answer": {**pointer, "question": "forged"}},
        {"revises_run_id": "source"}, {"web_query": "search"}, {"followup_to_run_id": "source"},
        {"attachment_ids": ["a"]}, {"citation_references": [pointer]},
        {"message_references": [{"thread_id": "t", "run_id": "r", "role": "user", "start": 0, "end": 1}]},
        {"passage_reference": {"attachment_id": "a", "start": 0, "end": 1}},
        {"artifact_references": [{"artifact_id": "a", "expected_version": 1}]},
        {"requested_tool": {"name": "operate", "extension_manifest_id": "some.ext", "ui_block_id": "entry"}},
    ]:
        with pytest.raises(ValidationError):
            RunCreate.model_validate({**data, **extra})


def test_answer_context_updates_can_coexist_with_approval_corrections():
    update = {"run_id": "current", "source_run_id": "before", "input_id": "input"}
    payload = {"answer_updates": [update], "approval_corrections": [
        {"run_id": "before", "approval_id": "a", "event_id": "decision"},
    ]}
    event = {"id": "ctx", "run_id": "current", "sequence": 2, "type": "context.assembled",
             "timestamp": "2026-12-12T12:00:00Z", "payload": payload}
    detail = {"thread": {}, "messages": [], "runs": [{"id": "current"}, {"id": "before"}],
              "correction_context_events": [event]}
    assert ThreadDetail.model_validate(detail).correction_context_events[0].payload == payload
    for refs in [[], [update] * 9, [{**update, "source_run_id": "current"}], [{**update, "run_id": "missing"}],
                 [{**update, "source_run_id": "missing"}], [{**update, "answer": "text"}]]:
        with pytest.raises(ValidationError):
            ThreadDetail.model_validate({**detail, "correction_context_events": [
                {**event, "payload": {**payload, "answer_updates": refs}},
            ]})


def test_updated_answer_requires_a_complete_distinct_original_pointer():
    from alcuin_core.contracts import CitationReference

    metadata = {"kind": "human_answer", "thread_id": "thread", "run_id": "update", "input_id": "input",
                "question": "Audience?", "answered_at": "2026-12-12T12:00:00Z"}
    snapshot = {
        "type": "citation_reference", "run_id": "quote", "event_id": "event", "citation_id": "s1",
        "source": "human_answer", "label": "Audience?", "locator": "answer://thread/update/input",
        "snippet": "Management", "retrieved_at": metadata["answered_at"], "metadata": metadata,
    }
    CitationReference.model_validate(snapshot)
    original = {"original_run_id": "source", "original_event_id": "original"}
    CitationReference.model_validate({**snapshot, "metadata": {**metadata, **original}})
    for change in [
        {"original_run_id": "source"}, {"original_event_id": "original"},
        {**original, "original_run_id": "update"}, {**original, "original_event_id": "bad/id"},
    ]:
        with pytest.raises(ValidationError):
            CitationReference.model_validate({**snapshot, "metadata": {**metadata, **change}})
