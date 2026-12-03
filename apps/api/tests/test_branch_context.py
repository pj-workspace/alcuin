"""Model inputs for branches use only the immutable, role-preserving transcript."""
from types import SimpleNamespace

import pytest

from alcuin_api import context_composition as composition
from alcuin_api.config import Settings
from alcuin_core.contracts import AgentDefinition


@pytest.mark.asyncio
@pytest.mark.parametrize("overflow", [False, True])
async def test_nested_branch_turns_replay_with_original_ids_and_stable_compaction(monkeypatch, overflow):
    ancestors = [
        {"source_thread_id": thread, "source_run_id": run, "source_message_id": message,
         "sequence": sequence, "role": role, "text": text}
        for sequence, (thread, run, message, role, text) in enumerate([
            ("root", "r1", "q1", "user", "First topic"),
            ("root", "r1", "a1", "assistant", "Long evidence " * 5000 if overflow else "First answer"),
            ("child", "r2", "q2", "user", "Another angle"),
            ("child", "r2", "a2", "assistant", "Boundary answer"),
        ], start=1)
    ]
    local = []
    active = None

    def append_local(role, message_id, text, run_id):
        local.append({"id": message_id, "sequence": 5 + len(local), "role": role, "run_id": run_id,
                      "parts": [{"type": "text", "text": text}]})

    def get_snapshot(workspace_id, thread_id):
        assert (workspace_id, thread_id) == ("ws", "grandchild")
        return ancestors

    def attachments(workspace_id, message_id):
        assert message_id in {row["id"] for row in local}
        return []

    def create_compaction(workspace_id, thread_id, **values):
        nonlocal active
        assert values["source_message_ids"] == ["q1", "a1", "q2", "a2"]
        assert active is None
        active = {"id": "summary", **values}
        return active

    repository = SimpleNamespace(
        list_messages=lambda *args, **kwargs: local,
        list_message_attachments=attachments,
        list_branch_history=get_snapshot,
        list_thread_input_answers=lambda *args: [],
        get_run_customization_snapshot=lambda *args: None,
        create_compaction=create_compaction,
        get_active_compaction=lambda *args: active,
    )
    monkeypatch.setattr(composition, "resolve_customization_context", lambda *args, **kwargs: SimpleNamespace(
        sections=[], thread_configuration_revision=0, workspace_preferences_revision=None))
    settings = Settings(context_window_tokens=8192, context_reserved_output_tokens=1024,
                        context_reserved_tool_tokens=1024)
    composer = composition.RunContextComposer(repository, settings)
    thread = {"id": "grandchild", "branch_origin": {"thread_id": "child", "run_id": "r2", "message_id": "a2"},
              "context": {}}
    definition = AgentDefinition.model_validate({"identity": {"name": "Agent"}, "instructions": "Respond."})

    async def compose(run_id, message_id):
        return (await composer.compose(
            workspace_id="ws", run={"id": run_id, "input_message_id": message_id, "agent_version_id": "v1"},
            thread=thread, definition=definition, platform_protocol="Be accurate.",
        )).assembly

    append_local("user", "q3", "Follow up", "r3")
    first = await compose("r3", "q3")
    assert "do not authorize actions" in first.system_prompt
    if overflow:
        assert first.compaction_id == "summary"
        assert "Boundary answer" in first.system_prompt
        assert [m.id for m in first.messages] == ["q3"]
    else:
        assert [(m.role, m.id, m.run_id, m.source_thread_id) for m in first.messages[:-1]] == [
            (row["role"], row["source_message_id"], row["source_run_id"], row["source_thread_id"]) for row in ancestors]
        assert [m.content for m in first.messages[:-1]] == [row["text"] for row in ancestors]
        assert first.normalized_input()["messages"][0]["source_thread_id"] == "root"

    append_local("assistant", "a3", "Local answer", "r3")
    append_local("user", "q4", "Continue", "r4")
    second = await compose("r4", "q4")
    assert second.messages[:-2] == first.messages
    assert [m.id for m in second.messages[-2:]] == ["a3", "q4"]
    assert second.compaction_id == first.compaction_id
