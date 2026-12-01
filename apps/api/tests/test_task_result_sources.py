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
