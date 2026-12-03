# ADR-0005: Treat public web retrieval as a bounded evidence capability

## Status

Accepted and implemented in the pre-alpha.

## Context

The initial `web.search` adapter could query SearXNG and optionally read result pages, but the
implementation lived in `apps/api`, exposed a provider-shaped method, and represented provider
failure only as an exception. A reusable Agent capability needs a stable evidence contract and must
make partial or stale retrieval visible to the runtime.

## Decision

`packages/python/alcuin-web-search` owns:

- provider-neutral `WebSearchQuery` and `WebSearchResponse` contracts;
- a SearXNG JSON adapter using the documented `/search` endpoint and `format=json`;
- quick snippet retrieval and a bounded deep-read mode;
- canonical URL normalization, tracking-parameter removal, and result deduplication;
- per-provider, per-page, and whole-operation deadlines;
- public-address validation, response byte/character limits, and non-executable text extraction;
- fresh and stale-if-error caches with explicit `degraded` and warning fields;
- citation-safe results using canonical public URLs.

`apps/api` maps environment configuration into the package and registers the `web.search` tool.
The package imports only `alcuin-core` tool envelopes and its HTTP client; it does not import
FastAPI, runtime frameworks, storage adapters, or domain Extensions.

Deep-read failures keep the original search result and mark the response `deep_read_partial`.
SearXNG timeouts or transient failures may return an exact-query stale cache entry marked
`stale_cache`. Without cached evidence, the tool fails with a controlled error. The adapter never
manufactures search results and never hides degraded evidence behind a success-only response.

## Consequences

- Studio, Embed, and future host applications can share the same normalized evidence contract.
- Runtime traces and model context can distinguish fresh, partial, and stale retrieval.
- SearXNG is the only implemented provider adapter; additional providers can target the same public
  contract without changing Agent Definitions.
- Search ranking evaluation, multi-provider fan-out, JavaScript rendering, authenticated browsing,
  and durable distributed caches are not implemented by this decision.

## Operator-selected source in Studio

`POST /v1/threads/{thread_id}/runs` accepts a separate optional `web_query` alongside a
nonblank `input`. For example, `{"input":"Compare the announcement with my attached brief.","web_query":"Example public announcement"}`
uses only the second string for retrieval. The field accepts up to 500 characters, collapses
whitespace and rejects recognized credential patterns and configured secrets before creating
the Run. The Workspace operator must have access to the Thread and the built-in search
service must be configured. An Embed request receives 403, an unavailable service receives
503, and invalid combinations with a requested tool or Task planning receive 422.

The accepted user message stores a `{"type":"web_query","query":"…"}` part. The host performs
one quick lookup with at most five results. This does not require binding a search tool to
the Agent. During this Run and its continuations the model cannot call `web.search`.
The results enter the current user message as bounded untrusted evidence in its assembled
model context. Citation markers refer to the same Run-local IDs stored in `citation.created`.

The `tool.requested` and `tool.completed` events share a call ID and
`source: "user_web_query"`. Completion records `outcome` (`results`, `empty`, `unavailable`,
or `cancelled`), `result_count` and `degraded`. Empty or failed searches supply an explicit
absence-of-evidence notice to the model. Cancelled lookups supply no invented results.
Opening the conversation, sending a later message or resuming a checkpoint does not replay
the original lookup.
