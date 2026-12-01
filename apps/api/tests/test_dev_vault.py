import shutil
from pathlib import Path

import pytest

from alcuin_api.config import Settings
from alcuin_api.dev_server import bind_local_openai_key


@pytest.fixture(autouse=True)
def isolate_vault_settings(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("ALCUIN_OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("ALCUIN_OPENAI_BASE_URL", raising=False)


def test_vault_key_stays_backend_only(tmp_path: Path):
    source = tmp_path / "key.txt"
    source.write_text("sk-synthetic123456\n")
    reference = tmp_path / "reference"
    reference.write_text(str(source))
    settings = Settings(_env_file=None)
    bind_local_openai_key(settings, reference)
    provider = settings.provider("openai-compatible")
    assert provider.api_key == "sk-synthetic123456"
    for public in (settings.provider_statuses(), repr(settings), repr(provider), settings.model_dump()):
        assert provider.api_key not in str(public)


@pytest.mark.skipif(not shutil.which("textutil"), reason="RTF vault uses macOS textutil")
def test_rtf_single_key(tmp_path: Path):
    source = tmp_path / "key.rtf"
    source.write_bytes(br"{\rtf1\ansi sk-synthetic123456}")
    reference = tmp_path / "reference"
    reference.write_text(str(source))
    settings = Settings(_env_file=None)
    bind_local_openai_key(settings, reference)
    assert settings.openai_api_key == "sk-synthetic123456"


def test_vault_binding_precedence_and_destination(tmp_path: Path):
    reference = tmp_path / "reference"
    reference.write_text("invalid source")
    settings = Settings(_env_file=None, openai_base_url="https://example.com/v1")
    with pytest.raises(ValueError, match="official OpenAI endpoint"):
        bind_local_openai_key(settings, reference)
    settings.openai_api_key = "operator-configured"
    bind_local_openai_key(settings, reference)
    assert settings.openai_api_key == "operator-configured"


def test_invalid_vault_has_generic_error(tmp_path: Path):
    source = tmp_path / "source"
    source.write_text("sk-synthetic123456 with other content")
    reference = tmp_path / "reference"
    reference.write_text(str(source))
    settings = Settings(_env_file=None)
    with pytest.raises(ValueError, match="Unable to read a single OpenAI API key") as exc:
        bind_local_openai_key(settings, reference)
    assert "synthetic" not in str(exc.value)
    assert settings.openai_api_key is None
