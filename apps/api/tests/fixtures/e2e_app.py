from __future__ import annotations

import base64
from contextvars import ContextVar
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
import psycopg
from starlette.types import ASGIApp, Receive, Scope, Send
from alcuin_knowledge import KnowledgeChunk, KnowledgeHit, KnowledgeService
from alcuin_api.config import ProviderConfig, Settings
from alcuin_api.main import create_app
from alcuin_storage import PostgresStore
from alcuin_operations_copilot import operations_demo_adapter, seed_operations_demo


class MemoryKnowledgeIndex:
    """Deterministic browser-test index; production continues to use Qdrant and Qwen."""

    index_revision = "e2e-memory-v1"

    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []

    async def upsert_document(
        self,
        *,
        workspace_id: str,
        source_id: str,
        document_id: str,
        title: str,
        source_uri: str | None,
        metadata: dict[str, Any],
        chunks: tuple[KnowledgeChunk, ...],
    ) -> None:
        self.rows = [row for row in self.rows if row["document_id"] != document_id]
        self.rows.extend(
            {
                "workspace_id": workspace_id,
                "source_id": source_id,
                "document_id": document_id,
                "title": title,
                "source_uri": source_uri,
                "metadata": metadata,
                "chunk": chunk,
            }
            for chunk in chunks
        )

    async def search(
        self,
        *,
        workspace_id: str,
        source_ids: tuple[str, ...],
        query: str,
        limit: int,
    ) -> list[KnowledgeHit]:
        terms = {term.casefold() for term in query.split() if term}
        candidates = [
            row
            for row in self.rows
            if row["workspace_id"] == workspace_id and row["source_id"] in source_ids
        ]
        candidates.sort(
            key=lambda row: sum(
                term in row["chunk"].content.casefold() for term in terms
            ),
            reverse=True,
        )
        return [
            KnowledgeHit(
                source_id=row["source_id"],
                document_id=row["document_id"],
                title=row["title"],
                chunk_index=row["chunk"].index,
                chunk_scheme=row["chunk"].scheme,
                content=row["chunk"].content,
                score=1.0,
                source_uri=row["source_uri"],
                metadata=row["metadata"],
            )
            for row in candidates[:limit]
        ]

    async def delete_source(self, *, workspace_id: str, source_id: str) -> None:
        self.rows = [
            row
            for row in self.rows
            if not (
                row["workspace_id"] == workspace_id and row["source_id"] == source_id
            )
        ]

    async def health(self) -> dict[str, Any]:
        return {"status": "healthy", "points_count": len(self.rows)}

    async def aclose(self) -> None:
        return None


class BrowserProviderTransport(httpx.AsyncHTTPTransport):
    """Keep the records fixture local and stand in for the paid image provider."""

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if request.url.host in {"localhost", "127.0.0.1", "::1"}:
            return await super().handle_async_request(request)
        if request.method == "POST" and str(request.url) == "https://api.openai.com/v1/images/generations":
            jpeg = Path(__file__).with_name("blue-cup.jpg").read_bytes()
            return httpx.Response(200, json={"data": [{"b64_json": base64.b64encode(jpeg).decode("ascii")}]})
        if image_fixture_enabled.get() and request.method == "POST" and str(request.url) == "https://api.openai.com/v1/images/edits":
            jpeg = Path(__file__).with_name("monochrome-cup.jpg").read_bytes()
            return httpx.Response(200, json={"data": [{"b64_json": base64.b64encode(jpeg).decode("ascii")}]})
        raise AssertionError(f"Unexpected external provider destination: {request.url.host}")


image_fixture_enabled = ContextVar("image_fixture_enabled", default=False)
image_fixture_settings = Settings(openai_api_key="e2e-image-fixture", openai_base_url="https://api.openai.com/v1")


class BrowserSettings(Settings):
    def provider(self, provider_id: str) -> ProviderConfig:
        if provider_id == "openai-compatible" and image_fixture_enabled.get():
            return image_fixture_settings.provider(provider_id)
        return super().provider(provider_id)


settings = BrowserSettings()
database_name = urlsplit(settings.database_url).path.removeprefix("/")
if not database_name.endswith("_test"):
    raise RuntimeError(
        "Refusing to reset a PostgreSQL database whose name does not end in '_test'"
    )
with psycopg.connect(settings.database_url) as connection:
    connection.execute(
        """TRUNCATE TABLE
        artifact_versions, artifacts,
        message_attachments, attachment_blobs, attachments,
        run_context_assemblies, thread_compactions, messages,
        knowledge_documents, knowledge_sources, extensions, approvals, events,
        runs, threads, agent_versions, agents, workspaces
        CASCADE"""
    )
store = PostgresStore(settings.database_url)
seed_operations_demo(store)
knowledge_service = KnowledgeService(store, MemoryKnowledgeIndex())
app = create_app(
    settings,
    store=store,
    provider_transport=BrowserProviderTransport(),
    knowledge_service=knowledge_service,
    builtin_adapters={"operations-demo": operations_demo_adapter},
)


class ImageProviderFixture:
    def __init__(self, application: ASGIApp) -> None:
        self.application = application

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        enabled = (b"x-e2e-image-provider", b"fixture") in scope.get("headers", [])
        token = image_fixture_enabled.set(enabled)
        try:
            await self.application(scope, receive, send)
        finally:
            image_fixture_enabled.reset(token)


app.add_middleware(ImageProviderFixture)
