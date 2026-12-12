from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import time
from dataclasses import dataclass
from typing import Any, Iterable

from fastapi import Header, HTTPException, Request, status

from .config import Settings, get_settings
from alcuin_core.contracts import EmbedClaims
from alcuin_core.tasks import approval_preview_fields


SENSITIVE_KEY_MARKERS = (
    "api_key",
    "apikey",
    "authorization",
    "credential",
    "password",
    "secret",
    "token",
    "密码", "口令", "密钥", "秘钥", "私钥", "令牌", "凭据", "验证码", "授权码",
)


def redact_sensitive(value: Any) -> Any:
    """Remove secret-shaped fields before tool data reaches persisted events or approvals."""
    if isinstance(value, dict):
        return {
            key: (
                "[REDACTED]"
                if any(marker in key.lower() for marker in SENSITIVE_KEY_MARKERS)
                else redact_sensitive(item)
            )
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [redact_sensitive(item) for item in value]
    return value


_SENSITIVE = re.compile(
    r"\b(?:AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,}|gh[pousr]_[A-Za-z0-9]{20,}|"
    r"github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{20,})\b|"
    r"secret://|(?:sk|pk)-[A-Za-z0-9_-]{8,}|\bBearer\s+\S+|"
    r"\b(?:password|passwd|token|api[_ -]?key|secret)\s*(?:[:=]|\bis\b)|"
    r"(?:密码|口令|密钥|令牌)\s*(?:[:：=]|是|为)|-----BEGIN .*PRIVATE KEY",
    re.IGNORECASE,
)

def contains_credentials(text: str, secrets: Iterable[str | None]) -> bool:
    return bool(_SENSITIVE.search(text) or redact_text(text, secrets) != text)


_PUBLIC_QUERY_CREDENTIAL = re.compile(
    r"https?://[^/\s]+@|\bBasic\s+[A-Za-z0-9+/=]{8,}|"
    r"\balc1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|"
    r"\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|"
    r"\b(?:access[_-]?token|refresh[_-]?token|client[_-]?secret|"
    r"authorization|cookie|session(?:id|[_-]id)?)\s*[:=]",
    re.IGNORECASE,
)


def public_query_contains_credentials(query: str, settings: Settings) -> bool:
    secrets = thread_title_secrets(settings)
    return bool(_PUBLIC_QUERY_CREDENTIAL.search(query) or contains_credentials(query, secrets))


def correction_contains_credentials(text: str, settings: Settings) -> bool:
    return answer_update_contains_credentials(text, thread_title_secrets(settings))


def answer_update_contains_credentials(text: str, secrets: tuple[str | None, ...]) -> bool:
    # Recognize pasted JSON fields and English credential labels directly
    # following CJK text. Only the detection copy is normalized.
    if _PUBLIC_QUERY_CREDENTIAL.search(text) or contains_credentials(text, secrets):
        return True
    normalized = re.sub(r"""["'](?=\s*[:：=])|(?<=[^\x00-\x7f])(?=[a-zA-Z])""", " ", text).replace("：", ":")
    return normalized != text and bool(
        _PUBLIC_QUERY_CREDENTIAL.search(normalized) or contains_credentials(normalized, secrets)
    )


_BRANCH_CITATION = re.compile(r"\[\[cite:[^\]\r\n]+\]\]", re.IGNORECASE)
_BRANCH_LOCATOR = re.compile(
    r"(?:answer://|attachment://|conversation://|knowledge://|alcuin-citation:|#alcuin-citation-)[^\s)<>\]\x22\x27]*",
    re.IGNORECASE,
)


def branch_history_text(value: str, settings: Settings) -> str:
    """Freeze only portable text. Source-local citations cannot resolve in a child."""
    if public_query_contains_credentials(value, settings):
        return "[REDACTED]"
    return _BRANCH_LOCATOR.sub("[source]", _BRANCH_CITATION.sub("[source]", value))


def redact_text(value: str, secrets: Iterable[str | None]) -> str:
    redacted = value
    for secret in secrets:
        if secret:
            redacted = redacted.replace(secret, "[REDACTED]")
    return redacted


def approval_display_arguments(arguments: Any, secrets: Iterable[str | None]) -> dict[str, Any]:
    """Build a Task-safe preview after redacting configured values and credential fields."""
    safe = approval_preview_fields(redact_sensitive(arguments))
    secrets = tuple(secrets)
    return {key: value for key, value in safe.items()
            if redact_text(key, secrets) == key
            and (not isinstance(value, str) or redact_text(value, secrets) == value)}


def configured_secrets(settings: Settings) -> tuple[str | None, ...]:
    """Values to redact at both execution and human-input boundaries."""
    return (
        settings.openai_api_key, settings.deepseek_api_key,
        settings.dashscope_api_key, settings.qdrant_api_key,
        *(value for key, value in os.environ.items() if key.startswith("ALCUIN_SECRET_")),
    )


def thread_title_secrets(settings: Settings) -> tuple[str | None, ...]:
    return (
        *configured_secrets(settings), settings.signing_secret,
        settings.operator_api_key.get_secret_value().strip() if settings.operator_api_key else None,
    )


def _b64encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode()


def _b64decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def issue_embed_token(claims: EmbedClaims) -> str:
    payload = _b64encode(claims.model_dump_json().encode())
    secret = get_settings().signing_secret.encode()
    signature = _b64encode(hmac.new(secret, payload.encode(), hashlib.sha256).digest())
    return f"alc1.{payload}.{signature}"


def verify_embed_token(token: str, origin: str | None) -> EmbedClaims:
    try:
        prefix, payload, signature = token.split(".")
        if prefix != "alc1":
            raise ValueError("unsupported token")
        expected = hmac.new(
            get_settings().signing_secret.encode(), payload.encode(), hashlib.sha256
        ).digest()
        if not hmac.compare_digest(expected, _b64decode(signature)):
            raise ValueError("invalid signature")
        claims = EmbedClaims.model_validate(json.loads(_b64decode(payload)))
    except (ValueError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid embed token") from exc
    if claims.expires_at <= int(time.time()):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Embed token expired")
    if origin and claims.origin.rstrip("/") != origin.rstrip("/"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Embed origin mismatch")
    return claims


@dataclass(frozen=True)
class RequestScope:
    workspace_id: str
    agent_id: str | None = None
    agent_version_id: str | None = None
    allowed_actions: frozenset[str] | None = None
    embed: bool = False

    def require(self, action: str) -> None:
        if self.allowed_actions is not None and action not in self.allowed_actions:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Action not allowed: {action}")


def _request_settings(request: Request) -> Settings:
    configured = getattr(request.app.state, "settings", None)
    return configured if isinstance(configured, Settings) else get_settings()


def _bearer_token(authorization: str | None) -> str | None:
    if authorization is None:
        return None
    scheme, separator, credentials = authorization.partition(" ")
    if not separator or scheme.casefold() != "bearer":
        return None
    token = credentials.strip()
    return token or None


def _require_operator_token(settings: Settings, token: str | None) -> None:
    expected = settings.operator_api_key
    candidate = token.encode("utf-8") if token is not None else b""
    configured = (
        expected.get_secret_value().strip().encode("utf-8")
        if expected is not None
        else b""
    )
    if not configured or not hmac.compare_digest(candidate, configured):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Operator authentication required",
            headers={"WWW-Authenticate": "Bearer"},
        )


async def resolve_scope(
    request: Request,
    x_alcuin_workspace: str | None = Header(default=None),
    authorization: str | None = Header(default=None),
) -> RequestScope:
    token = _bearer_token(authorization)
    if token is not None and token.startswith("alc1."):
        claims = verify_embed_token(token, request.headers.get("origin"))
        return RequestScope(
            workspace_id=claims.workspace_id,
            agent_id=claims.agent_id,
            agent_version_id=claims.agent_version_id,
            allowed_actions=frozenset(claims.allowed_actions),
            embed=True,
        )
    settings = _request_settings(request)
    if settings.is_production:
        _require_operator_token(settings, token)
    elif token is not None:
        # Preserve the previous fail-closed behavior for unexpected Bearer credentials
        # while local development continues to support the Workspace header alone.
        verify_embed_token(token, request.headers.get("origin"))
    if not x_alcuin_workspace:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Workspace header required")
    return RequestScope(workspace_id=x_alcuin_workspace)
