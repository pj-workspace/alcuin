from unittest.mock import Mock

import pytest

from alcuin_api.tasks import TaskCoordinator


@pytest.mark.parametrize(
    ("summaries", "owner", "summary"),
    [
        (["Report [S1]", "Report [S1]", " "], "run_1", "Report [S1]"),
        (["", " "], None, "Completed 2 planned steps."),
    ],
)
def test_task_result_identifies_run_that_produced_summary(summaries, owner, summary):
    repository = Mock()
    outputs = {f"run_{i}": text for i, text in enumerate(summaries)}
    repository.get_run.side_effect = lambda workspace_id, run_id: {
        "id": run_id, "output_message_id": run_id,
    }
    repository.get_message.side_effect = lambda workspace_id, run_id: {
        "parts": [{"type": "text", "text": outputs[run_id]}],
    }
    steps = [
        {"id": f"step_{i}", "status": "completed", "attempts": [{"run_id": run_id}]}
        for i, run_id in enumerate(outputs)
    ]
    result = TaskCoordinator(repository, Mock())._task_result("workspace", {"plan": {"steps": steps}})
    assert result["summary_run_id"] == owner
    assert result["summary"] == summary


@pytest.mark.parametrize("tail", ["", "完整结尾 [[cite:s1]]"])
def test_step_result_marks_truncated_replies_without_copying_them_into_tasks(tail):
    repository = Mock()
    prefix = "🌍" * 4_000
    repository.get_run.return_value = {"id": "run_1", "output_message_id": "msg_1"}
    repository.get_message.return_value = {
        "parts": [{"type": "text", "text": prefix}, {"type": "text", "text": tail}],
    }
    task = {"plan": {"steps": [
        {"id": "step_1", "status": "completed", "attempts": [{"run_id": "run_1"}]},
    ]}}
    result = TaskCoordinator(repository, Mock())._task_result("workspace", task)
    step, = result["steps"]
    assert step["message_id"] == "msg_1"
    assert step["summary_truncated"] is bool(tail)
    assert step["summary"] == result["summary"] == prefix


def test_task_citation_evidence_uses_source_title_and_preserves_event_identity():
    repository = Mock()
    events = [
        {"label": "Report " * 40, "source": "Search"},
        {"label": "Passage", "source": "attachment", "metadata": {"kind": "attachment", "filename": "report.pdf"}},
        {"label": "  ", "source": "Archive"},
    ]
    repository.list_events.return_value = [
        {"id": f"event_{i}", "type": "citation.created", "payload": payload}
        for i, payload in enumerate(events)
    ]
    evidence = TaskCoordinator(repository, Mock())._run_evidence("workspace", {"id": "run"})
    repository.list_events.assert_called_once_with("workspace", "run")
    assert [(item["resource_id"], item["label"]) for item in evidence] == [
        ("event_0", ("Report " * 40)[:200]), ("event_1", "report.pdf"), ("event_2", "Archive"),
    ]


def test_task_artifacts_use_latest_canonical_snapshot_per_resource_in_run():
    repository = Mock()
    artifact = {"id": "art_1", "workspace_id": "workspace", "thread_id": "thread",
                "source_run_id": "run", "title": "Draft"}
    repository.get_artifact.return_value = None
    snapshots = [
        artifact, {**artifact, "id": "art_2", "title": "Report"},
        {**artifact, "title": "Report"}, {**artifact, "thread_id": "other"},
        {**artifact, "workspace_id": "other"}, {**artifact, "source_run_id": "other"},
        {"id": "old_projection", "title": "Legacy document"}, {"title": "x" * 240}, None,
    ]
    repository.list_events.return_value = [
        {"type": "artifact.updated", "payload": {"artifact": snapshot}}
        for snapshot in snapshots
    ]
    evidence = TaskCoordinator(repository, Mock())._run_evidence(
        "workspace", {"id": "run", "thread_id": "thread"},
    )
    assert [(item["resource_id"], item["label"]) for item in evidence] == [
        ("art_1", "Report"), ("art_2", "Report"), (None, "Legacy document"), (None, "x" * 200),
    ]
    repository.get_artifact.assert_called_once_with("workspace", "old_projection")


@pytest.mark.parametrize("override", [{}, {"workspace_id": "other"}, {"thread_id": "other"}, {"source_run_id": "other"}])
def test_legacy_artifact_uses_only_matching_persisted_resource(override):
    repository = Mock()
    repository.list_events.return_value = [{
        "type": "artifact.updated", "payload": {"artifact": {"id": "art_old", "title": "Legacy"}},
    }]
    repository.get_artifact.return_value = {
        "id": "art_old", "workspace_id": "workspace", "thread_id": "thread",
        "source_run_id": "run", "title": "Stored title", **override,
    }
    item, = TaskCoordinator(repository, Mock())._run_evidence(
        "workspace", {"id": "run", "thread_id": "thread"},
    )
    repository.get_artifact.assert_called_once_with("workspace", "art_old")
    assert (item["resource_id"], item["label"]) == (
        (None, "Legacy") if override else ("art_old", "Stored title")
    )
