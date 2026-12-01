"""Local API entry point. Resolve an optional vault reference in the API worker."""

import re
import subprocess
from pathlib import Path

from .config import Settings, get_settings


def bind_local_openai_key(settings: Settings, reference: Path) -> None:
    if settings.openai_api_key or not reference.exists():
        return
    if settings.openai_base_url.rstrip("/") != "https://api.openai.com/v1":
        raise ValueError("A local OpenAI vault reference requires the official OpenAI endpoint")

    try:
        source = Path(reference.read_text(encoding="utf-8").strip()).expanduser()
        if not source.is_absolute() or source.stat().st_size > 65536:
            raise ValueError
        if source.suffix.lower() == ".rtf":
            # textutil reads from stdin. The credential and its path stay out of argv.
            value = subprocess.run(
                ["/usr/bin/textutil", "-convert", "txt", "-format", "rtf", "-stdin", "-stdout"],
                input=source.read_bytes(), capture_output=True, timeout=5, check=True,
            ).stdout.decode("utf-8").strip()
        else:
            value = source.read_text(encoding="utf-8").strip()
        if not re.fullmatch(r"sk-[A-Za-z0-9_-]{12,}", value):
            raise ValueError
    except (OSError, ValueError, subprocess.SubprocessError):
        raise ValueError("Unable to read a single OpenAI API key from the local vault reference") from None
    settings.openai_api_key = value


def create_dev_app():
    bind_local_openai_key(get_settings(), Path(".data/openai-key-file"))
    from .main import app

    return app
