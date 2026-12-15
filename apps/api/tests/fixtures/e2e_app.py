from __future__ import annotations

import base64
from contextvars import ContextVar
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
import psycopg
from starlette.types import ASGIApp, Receive, Scope, Send
from alcuin_core.contracts import AgentCreate
from alcuin_knowledge import KnowledgeChunk, KnowledgeHit, KnowledgeService
from alcuin_api.config import ProviderConfig, Settings
from alcuin_api.main import create_app
from alcuin_storage import PostgresStore
from alcuin_operations_copilot import (
    operations_demo_adapter, operations_demo_definition, operations_demo_manifest, seed_operations_demo,
)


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


class BrowserProviderTransport(httpx.AsyncBaseTransport):
    """Keep the records fixture local and stand in for the paid image provider."""

    def __init__(self) -> None:
        # Provider clients may close independently while another response is streaming.
        # The ASGI lifespan owns the underlying local HTTP pool.
        self.local_transport = httpx.AsyncHTTPTransport()

    async def shutdown(self) -> None:
        await self.local_transport.aclose()

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        if request.url.host in {"localhost", "127.0.0.1", "::1"}:
            return await self.local_transport.handle_async_request(request)
        if request.method == "POST" and str(request.url) == "https://api.openai.com/v1/images/generations":
            jpeg = Path(__file__).with_name("blue-cup.jpg").read_bytes()
            return httpx.Response(200, json={"data": [{"b64_json": base64.b64encode(jpeg).decode("ascii")}]})
        if provider_fixture.get() == "image" and request.method == "POST" and str(request.url) == "https://api.openai.com/v1/images/edits":
            jpeg = Path(__file__).with_name("monochrome-cup.jpg").read_bytes()
            return httpx.Response(200, json={"data": [{"b64_json": base64.b64encode(jpeg).decode("ascii")}]})
        raise AssertionError(f"Unexpected external provider destination: {request.url.host}")


provider_fixture: ContextVar[str | None] = ContextVar("provider_fixture", default=None)
cross_provider_workspaces = {
    f"ws_{scenario}_{platform}"
    for scenario in ("cross_provider", "retry_model")
    for platform in ("chromium", "mobile")
}
image_fixture_settings = Settings(openai_api_key="e2e-image-fixture", openai_base_url="https://api.openai.com/v1")


class BrowserSettings(Settings):
    def provider(self, provider_id: str) -> ProviderConfig:
        if provider_id == "openai-compatible":
            if provider_fixture.get() == "image":
                return image_fixture_settings.provider(provider_id)
            if provider_fixture.get() == "cross-provider":
                return cross_provider_settings.provider(provider_id)
        return super().provider(provider_id)


settings = BrowserSettings()
# Both adapters send real Chat Completions requests to the same local records service.
cross_provider_settings = Settings(
    _env_file=None, openai_api_key="e2e-local-compatible", openai_model="gpt-5.4-mini",
    openai_base_url=settings.deepseek_base_url, provider_mode="chat_completions",
)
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
# Browser scenarios in this workspace exercise the Operations demo adapter.
with store.connection:
    for platform in ("chromium", "mobile"):
        store.connection.execute(
            "INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
            (f"ws_first_chat_{platform}", "First conversation"),
        )
        for catalog in ("mixed", "text"):
            store.connection.execute(
                "INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
                (f"ws_image_recovery_{platform}_{catalog}", "Image model recovery"),
            )
    for workspace in sorted(cross_provider_workspaces):
        store.connection.execute(
            "INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
            (workspace, "Model selection"),
        )
    store.connection.execute("UPDATE agents SET is_chat_default = FALSE WHERE workspace_id = ? AND is_chat_default", ("ws_demo",))
    store.connection.execute("UPDATE agents SET is_chat_default = TRUE WHERE workspace_id = ? AND id = ?", ("ws_demo", "agt_operations"))

# Keep the multi-page inbox separate from the sidebar's first five requests.
for workspace in (f"ws_{area}_{platform}" for platform in ("chromium", "mobile")
                  for area in ("pending_requests", "request_inbox")):
    with store.connection:
        store.connection.execute(
            "INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)",
            (workspace, "Pending requests"),
        )
    extension = store.install_extension(workspace, operations_demo_manifest(), {})
    store.update_extension(workspace, extension["id"], status="enabled", health="healthy")
    agent = store.create_agent(workspace, AgentCreate(slug="operations-copilot", definition=operations_demo_definition()))
    store.publish_agent(workspace, agent["id"])
    with store.connection:
        store.connection.execute("UPDATE agents SET is_chat_default = TRUE WHERE workspace_id = ? AND id = ?", (workspace, agent["id"]))
knowledge_service = KnowledgeService(store, MemoryKnowledgeIndex())
provider_transport = BrowserProviderTransport()
app = create_app(
    settings,
    store=store,
    provider_transport=provider_transport,
    knowledge_service=knowledge_service,
    builtin_adapters={"operations-demo": operations_demo_adapter},
)


class BrowserProviderFixture:
    def __init__(self, application: ASGIApp) -> None:
        self.application = application

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            try:
                await self.application(scope, receive, send)
            finally:
                await provider_transport.shutdown()
            return
        headers = dict(scope.get("headers", []))
        fixture = None
        if headers.get(b"x-alcuin-workspace", b"").decode("latin-1") in cross_provider_workspaces:
            fixture = "cross-provider"
        elif headers.get(b"x-e2e-image-provider") == b"fixture":
            fixture = "image"
        token = provider_fixture.set(fixture)
        try:
            await self.application(scope, receive, send)
        finally:
            provider_fixture.reset(token)


app.add_middleware(BrowserProviderFixture)
