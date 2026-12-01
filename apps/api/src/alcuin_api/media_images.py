"""Generate a Studio attachment from a single explicit operator prompt."""

import asyncio
import base64
import json
import re
from typing import Annotated
from uuid import uuid4

import httpx
from alcuin_core.contracts import AttachmentResource
from alcuin_customization.plugin_import import PUBLIC_SECRET_PATTERNS
from alcuin_storage import ControlPlaneRepository
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .attachments import AttachmentService, AttachmentUploadError
from .config import Settings
from .security import RequestScope, configured_secrets, resolve_scope

IMAGE_MODEL = "gpt-image-2.6-flare"
Scope = Annotated[RequestScope, Depends(resolve_scope)]


class ImageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, strict=True)
    prompt: str = Field(min_length=1, max_length=4000)


class GeneratedImage(BaseModel):
    attachment: AttachmentResource
    model: str
    prompt: str


async def read_prompt(request: Request, settings: Settings) -> str:
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 64 * 1024:
            raise HTTPException(413, "Image request is too large")
        body.extend(chunk)
    try:
        prompt = ImageRequest.model_validate_json(body).prompt
    except ValidationError:
        raise HTTPException(422, "Provide an image prompt of up to 4000 characters") from None
    secrets = (*configured_secrets(settings), settings.signing_secret, settings.database_url,
               settings.operator_api_key.get_secret_value() if settings.operator_api_key else None)
    if (any(secret and secret in prompt for secret in secrets)
        or any(pattern.search(prompt) for pattern in PUBLIC_SECRET_PATTERNS)
        or re.search(r"\bBearer\s+[^\s]+", prompt, re.I)):
        raise HTTPException(422, "Remove credentials from the image prompt")
    return prompt


async def request_image(prompt: str, api_key: str, max_bytes: int,
                        transport: httpx.AsyncBaseTransport | None) -> bytes:
    encoded_limit = 4 * ((max_bytes + 2) // 3)
    try:
        async with asyncio.timeout(180), httpx.AsyncClient(transport=transport, timeout=180) as client:
            async with client.stream(
                "POST", "https://api.openai.com/v1/images/generations",
                headers={"Authorization": f"Bearer {api_key}"},
                json={"model": IMAGE_MODEL, "prompt": prompt, "n": 1,
                      "size": "1024x1024", "quality": "low", "output_format": "jpeg"},
            ) as upstream:
                upstream.raise_for_status()
                body = bytearray()
                async for chunk in upstream.aiter_bytes():
                    if len(body) + len(chunk) > encoded_limit + 64 * 1024:
                        raise ValueError
                    body.extend(chunk)
        encoded = json.loads(body)["data"][0]["b64_json"]
        if not isinstance(encoded, str) or len(encoded) > encoded_limit:
            raise ValueError
        image = base64.b64decode(encoded, validate=True)
        if len(image) > max_bytes or not image.startswith(b"\xff\xd8\xff") or not image.endswith(b"\xff\xd9"):
            raise ValueError
        return image
    except (TimeoutError, httpx.TimeoutException):
        raise HTTPException(504, "The image service timed out") from None
    except (httpx.HTTPError, ValueError, LookupError, TypeError, RecursionError):
        raise HTTPException(502, "The image service could not return an image") from None


def create_image_router(
    repository: ControlPlaneRepository, settings: Settings, attachments: AttachmentService,
    transport: httpx.AsyncBaseTransport | None,
) -> APIRouter:
    router = APIRouter(tags=["Studio media"])

    @router.post("/v1/media/images", status_code=201,
                 openapi_extra={"requestBody": {"required": True, "content": {
                     "application/json": {"schema": ImageRequest.model_json_schema()},
                 }}})
    async def generate_image(request: Request, response: Response, scope: Scope) -> GeneratedImage:
        if scope.embed:
            raise HTTPException(403, "This action requires a workspace operator")
        if not repository.workspace(scope.workspace_id):
            raise HTTPException(404, "Workspace not found")
        provider = settings.provider("openai-compatible")
        if not provider.supports_official_media or not provider.api_key:
            raise HTTPException(503, "Configure the official OpenAI provider to generate images")
        prompt = await read_prompt(request, settings)
        image = await request_image(prompt, provider.api_key, settings.attachment_image_max_bytes, transport)
        try:
            record = attachments.create(
                scope.workspace_id, upload_id=f"gen-{uuid4().hex}", filename="Alcuin-image.jpg",
                content=image, declared_media_type="image/jpeg",
                generation={"provider": "openai", "model": IMAGE_MODEL, "prompt": prompt},
            )
        except AttachmentUploadError:
            raise HTTPException(502, "The image service returned an unusable image") from None
        response.headers["Cache-Control"] = "private, no-store"
        return GeneratedImage(attachment=AttachmentResource.model_validate(record), model=IMAGE_MODEL, prompt=prompt)

    return router
