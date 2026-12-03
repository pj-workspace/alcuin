import pytest
from fastapi import HTTPException

from alcuin_api.config import Settings
from alcuin_api.run_profile import resolve_run_model_controls
from alcuin_core.contracts import AgentDefinition, RunCreate


@pytest.mark.parametrize(
    ("image_models", "vision_ids"),
    [
        (None, {"configured-model", "gpt-5.4-mini"}),
        ("[]", set()),
        ('["gpt-5.4-mini","outside-catalog"]', {"gpt-5.4-mini"}),
    ],
)
def test_openai_image_capabilities_match_catalog_and_run_controls(
    monkeypatch, image_models, vision_ids
):
    monkeypatch.delenv("ALCUIN_OPENAI_IMAGE_MODELS", raising=False)
    if image_models is not None:
        monkeypatch.setenv("ALCUIN_OPENAI_IMAGE_MODELS", image_models)
    settings = Settings(
        _env_file=None,
        openai_base_url="https://api.openai.com/v1",
        openai_model="configured-model",
    )
    definition = AgentDefinition(
        identity={"name": "Test Agent"},
        instructions="Answer the supplied request.",
        model={"provider": "openai-compatible", "model": "configured-model"},
    )
    status = next(p for p in settings.provider_statuses() if p["id"] == "openai-compatible")
    models = {m["id"]: m["input_modalities"] for m in status["models"]}
    assert set(models) == {"configured-model", "gpt-5.4-mini"}
    assert status["input_modalities"] == models[status["default_model"]]
    for model_id, modalities in models.items():
        run = RunCreate(input="Describe the input", model_override=model_id)
        assert resolve_run_model_controls(settings, definition, run)[0] == model_id
        images = ({"kind": "image"},)
        if model_id in vision_ids:
            assert modalities == ["text", "image"]
            assert resolve_run_model_controls(settings, definition, run, images)[0] == model_id
        else:
            assert modalities == ["text"]
            with pytest.raises(HTTPException) as error:
                resolve_run_model_controls(settings, definition, run, images)
            assert error.value.status_code == 422
            assert error.value.detail == "selected model does not accept image attachments"
