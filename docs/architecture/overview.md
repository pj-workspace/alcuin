# Architecture Overview

Alcuin's current product center is the **Agent Foundation**: Studio, durable conversations and Tasks, Skills/Rules, deterministic context assembly, governed capabilities, source inspection, independent Artifacts, and persisted execution events. Agent snapshots and internal revisions support correctness; version-management product flows and quick embedding remain frozen.

Studio shows the workspace’s designated chat assistant. In a workspace without one, read-only bootstrap returns a separate `default_chat_preview` with the platform starter definition and a workspace-specific reserved ID. The preview scopes local drafts across reloads. Visiting Studio or the assistant directory creates no agent, version or thread. First-thread creation or explicitly choosing **Customize Alcuin** materializes that reserved ID under the workspace lock. A partial unique index allows one designated assistant per workspace. Agents that already exist keep their IDs, and historical threads retain their original agent. Clients connected to an older API without the preview or a designated-agent marker use the legacy `POST /v1/studio/chat-agent` lookup.

A workspace operator can branch from a completed chat reply using `POST /v1/threads/{id}/branches`. A stable `request_id` identifies retries for the selected `run_id`. A transaction pins the original agent version, records the selected message and saves a read-only prefix of visible user and assistant text. Each inherited entry has its original thread, run and message IDs. The history reader pages those entries with `GET /v1/threads/{id}/branch-history?after=…&limit=…`. A branch of a branch retains those original pointers.

The runtime includes the inherited turns in the model’s role-ordered history and applies its usual context budget and compaction. New messages and runs belong to the child. Source-specific citation markers, attachment contents, private reasoning, tool traffic and pending approvals remain in the original conversation. Studio links back to that record to inspect the evidence.

Operators can create a conversation directly with `POST /v1/threads` and
`{}` (SDK `createThread()`). Without an `agent_id`, the store selects or
initializes the workspace’s designated assistant and pins its version in the
same transaction that creates the thread. An explicit `agent_id` still selects
a custom assistant. For embedded sessions, omitting the ID selects the token’s
published agent and version within the token’s workspace.

The assistant directory at `/agents` opens a new conversation with the selected assistant. Creating an optional assistant asks for its name and optional guidance, uses the workspace chat model, and opens its empty conversation. The assistant starts with no extra tools or knowledge bindings. Its customization link opens `/agents?edit=<id>` for that workspace assistant. Agent Builder’s **Start a conversation** saves edits when present and opens an empty Studio conversation with the selected assistant. The first message creates the thread against the current saved definition. Publishing for an embed remains an explicit, separate action under advanced options.

`GET /v1/task-activity` gives Studio operators with `run:read` a non-cacheable, workspace-scoped index across threads. It pages by descending update time and Task ID (`scope=all|open|finished`, opaque `cursor`, default 20 items, maximum 50). The workspace open count includes every Task except completed, cancelled and failed Tasks, independent of the requested page and filter. The display title comes from the current goal because plans have no separate title. Only current-plan steps contribute to progress, with skipped steps counted as complete. The index reads no attempts, results or event history.

Studio looks up the current task using `GET /v1/tasks?thread_id=…&current_first=true&limit=1`, then reads its detail for questions and approvals. This order puts open tasks first and prefers the latest creation time within each group, with update time and ID as tie breakers. The default list order remains most recently updated first.

The sidebar reads the operator-only, workspace-scoped `GET /v1/pending-requests` with `run:read`. By default it returns the five oldest outstanding request pointers and the total across the workspace. A pointer includes the task ID when applicable. The index omits question text and tool arguments. Following a pointer opens its question or approval in Studio. The existing decision endpoint records the user’s response.

**View all** pages through the index with `limit` (1–50). Each page after the first passes both `after_at` and `after_id` from the previous page’s last `requested_at` and `request_id`. The exclusive cursor still works after that request closes. The total and each page share one SQL snapshot. Studio retries the scan once if the total changes and offers a manual retry if the list remains incomplete. Title search, draft filters and list position stay in page memory.

An explicit preview reads `GET /v1/runs/{run_id}/pending-requests/{request_id}?kind=question|approval`. This operator-only endpoint requires `run:read` and returns a private, non-cacheable snapshot. It rechecks the workspace, run, request, kind and pending state together. A closed or mismatched request returns 404. The snapshot adds the question or the action’s display name and tool identifier to the pointer. It includes a short excerpt of the saved user text or, for tasks, the goal and step title. The task path never falls back to a generated prompt. Display text is checked for credentials before truncation to 240 code points. Tool arguments, answers, options and continuation data stay outside the preview. The SDK verifies the thread and task owner as well as the request identity. Switching or closing the preview cancels the previous read.

The sidebar derives unfinished response labels locally by workspace, thread, run and request ID. It checks for an encrypted answer or option index without decrypting any text. Approval reasons and change requests use separate in-memory stores. Choosing a draft sets a one-time focus target for the matching pending card in Chat or Canvas. New input or history navigation cancels it. The draft text and target field stay out of the URL, preview API and return bookmark.

Studio’s workspace search reads persisted conversation text through `POST /v1/search/messages` with a JSON `query`. It returns up to 30 recent matches with the thread, run, speaker and an excerpt. The search term stays out of the URL and HTTP access-log path. Studio opens a result by thread, run and speaker. An in-memory phrase lets the reader highlight visible words on arrival. A direct link also works independently of that phrase.

Workspace operators can restrict `POST /v1/search/messages` to one conversation by passing `thread_id` (SDK option `threadId`). The filter applies before the 30-hit limit. An unknown thread and a thread outside the workspace both return an empty list. Omit the field for workspace-wide search.

Workspace operators can select up to four excerpts for a Chat Run. In selection mode (`quotable_only`), messages up to 240 Unicode code points are quoted in full. Longer messages use a bounded window around the search match. Each pointer identifies a persisted thread, run, speaker and half-open Unicode code-point range. Studio keeps pointers in the tab draft and rehydrates them through `POST /v1/search/messages/preview`. At submission, the API checks workspace ownership, source eligibility and the range again, then copies the original excerpt into an immutable user message part. This intentionally shares the selected words with the destination conversation’s readers. Other messages from the source thread stay outside the context. The preview and cross-thread import are operator operations.

Saved passages are shared by operators in the same workspace. `POST /v1/saved-passages` accepts an assistant message pointer (`thread_id`, `run_id`, `role`, `start`, `end`) for 1–1200 Unicode code points of a completed reply. Repeating the same selection returns its existing ID and save time. The database stores the pointer, source message ID, SHA-256 digest of the full reply text and bookmark metadata. The API resolves the current title, original message time, exact excerpt and any citation spans on read. Changed or ineligible replies and ranges overlapping configured credentials are omitted. Deleting a source message also deletes its bookmarks.

`POST /v1/saved-passages/search` accepts an optional literal, case-insensitive `query` of up to 200 characters against visible titles and excerpts. An empty query lists all visible bookmarks. The response contains up to 30 `items` ordered by `saved_at` then ID descending. Pass a non-null `next_cursor` as `before` with the same query for the next page. `DELETE /v1/saved-passages/{id}` removes only the bookmark and returns 204. Embed sessions cannot access these endpoints.

The draft reader calls `POST /v1/search/messages/context` with the same pointer. The operator-only response contains the verified reference, up to 800 Unicode code points on either side, and omission flags. Context is clipped at configured credentials and remains in the open reader. Adjusting an excerpt verifies the new pointer through the preview endpoint and updates that item in place. Submission still resolves the saved pointers independently.

For assistant excerpts the context response also includes `citation_markers`.
Each entry has a source Run's `citation_id` and half-open Unicode code point
offsets `start` and `end` relative to the excerpt. The full saved Markdown
determines which native markers belong to prose. Incomplete markers, code,
escaped syntax and link labels do not become citations.

The optional `context_markers` field uses the same format relative to the entire
visible window (`before` + excerpt + `after`). The API derives both lists
from the same parse, trimming incomplete outer markers when possible without
expanding the window. Studio validates the reference and marker spans before
looking up records from that reply. Older responses support numbered sources
within the verified excerpt only. Literal examples in clipped windows remain
plain text.

Within one open review, Studio keeps visited windows and scroll positions by
draft row. Switching rows cancels pending reads. Adjustments convert the
visible selection back to the saved Unicode offsets and require an exact
preview match. A partially selected citation number cannot be saved.
Reloading a draft verifies each pointer individually. A failed verification
keeps the row in place and blocks sending until retry or removal.

When an assistant excerpt includes marker syntax, the server saves the verified
spans with the quote at submission. Only these spans are removed from the new
Run's model input. A selection that starts inside a code block keeps its
literal example even if the selection omits the opening fence. Older snapshots
without spans use the Markdown available in the excerpt.

Studio checks the pointer, excerpt and marker spans when the reader opens
the quote. It resolves each ID only against that reply's saved citation events.
An ambiguous ID or unavailable record cannot fall back to an identically
numbered source in the current answer. Web, document and attachment entries
open the original Thread's retrieval record. Staging its evidence for another
question requires the same Thread. Quoted messages keep their original text
and offsets in storage and export.

The context composer treats each selected excerpt as untrusted evidence for that Run. Its persisted `citation.created` event records the source thread, speaker, original time and range. Studio links the answer to the original visible words and back to its citation. Exported sources retain the quoted words and their attribution.

Selecting text in a completed Studio reply uses the same message pointer. Studio maps the selection to the saved Markdown and compares it with the server preview before adding it to the draft. The reply’s source picker lets the user adjust passages, including selections that span multiple Markdown blocks.

## Canvas draft recovery

Canvas editor drafts are tab-local, not server document revisions. A scoped store
keys each draft by Workspace, Thread and Artifact. Input updates the in-memory
copy synchronously; a 250ms debounce and unmount/pagehide flush persist it to
sessionStorage. Drafts retain their original saved baseline. A saved-document
conflict preserves local text and requires an explicit choice after reviewing
the current server content. Keeping a draft only updates the edit baseline;
the ordinary optimistic-concurrency Save request is still required.

Save results are guarded by editor identity/epoch. Draft deletion uses the token
captured when Save started, so a late success cannot erase a newer edit. Failed
storage writes retain memory copies and surface a refresh/close warning. This
is convenience recovery within the same browser tab, not encrypted storage,
cross-device sync or a guarantee after tab closure. Only saved server content
may be attached to an Agent message; local drafts never enter model context.

## Core Boundary

Alcuin separates the platform control plane from execution runtimes and domain extensions.

```text
┌─────────────────────────────────────────────────────────────┐
│                      Studio Experience                      │
│ Conversations · Task Canvas · Sources · Builder · Run Trace │
├─────────────────────────────────────────────────────────────┤
│                       Agent Foundation                      │
│ Workspaces · Agents · Threads · Messages · Runs · Tasks     │
│ Artifacts · Skills · Rules · Scoped Preferences             │
├─────────────────────────────────────────────────────────────┤
│                       Context Kernel                        │
│ Ordered Layers · Budgets · Compaction · Immutable Traces    │
├───────────────────────┬─────────────────────────────────────┤
│ Runtime Adapters      │ Capability Adapters                 │
│ LangGraph preview     │ Models · Tools · MCP/OpenAPI        │
│ OpenAI-compatible     │ Knowledge · Web Search · Approvals  │
├───────────────────────┴─────────────────────────────────────┤
│                         Infrastructure                      │
│ PostgreSQL · Qdrant · SearXNG                               │
└─────────────────────────────────────────────────────────────┘
```

This diagram describes the implemented code boundary, not a production SLA or a blanket UI acceptance claim. Dynamic Task replanning, workflow/multi-agent runtimes, executable Skill scripts, full plugin hook compatibility, Redis, object storage, team RBAC, and distributed failover remain roadmap work. Artifact history/rollback/publish product flows remain paused.

## Design Direction

### Agent Definition

An immutable, versioned specification describes intended behavior. Deployment state and runtime bindings are stored separately so credentials and infrastructure can change without rewriting the definition.

### Runtime Adapter

Every runtime consumes a normalized run request and emits the same structured event stream. The repository currently contains a LangGraph ReAct preview adapter and an OpenAI-compatible streaming/tool loop. Workflow and multi-agent execution are future adapters that must use the same boundary; they are not implemented runtimes.

### Extension Manifest

Extensions declare identity, compatibility, tools, configuration schema, permissions, and lifecycle hooks. Importing an extension must not silently grant runtime access.

### Resource Scope

Agents, knowledge bases, MCP servers, secrets, conversations, and runs belong to a workspace. Services must enforce ownership before resolving or executing dependencies.

### Event Contract

Streaming output should distinguish assistant content, reasoning summaries, tool calls, tool results, citations, human interrupts, usage, errors, and terminal run state.

### Human clarification

`apps/api/src/alcuin_api/continuations.py` prepares private model-loop checkpoints independently
of the interaction transport. It copies the transcript and request profile,
decodes tool JSON before removing credential-shaped fields, and redacts known
secret values before serialization (including quotes, newlines, and backslashes).
It preserves step/tool budgets and attachment references without mutating the
live transcript. Clarification and ordinary Studio model-generated approval
boundaries share this preparation and restore mechanism.

Studio conversation Runs and sequential Task step Runs advertise the intrinsic `human.ask` tool. A necessary question pauses at `input.required` / `waiting_for_input`; the user can select a suggestion, write an answer, or explicitly skip. `POST /v1/runs/{run_id}/inputs/{input_id}` atomically records `input.answered`, claims the pending question, and queues continuation of the **same Run**. The adapter restores its private transcript, step cursor, and per-tool budgets; already executed tools are not replayed. Remaining sibling calls in the paused batch receive truthful deferred responses and are not executed. At most three questions are allowed per Run, subject to the original step budget.

`alcuin-core/human_input.py` owns the question/answer contract. The storage human-input mixin owns the scoped transaction; the runtime owns continuation; Studio's `questions` module owns the inline card and receipt. Pending questions survive refresh and API restart. If a worker dies after claiming an answer, startup recovery fails the interrupted Run instead of replaying uncertain work. This is single-worker continuation, not distributed failover.

Private checkpoints are never returned by Thread/Run/SSE APIs. Images remain workspace-scoped attachment references and are revalidated before being inlined into a provider request. Known secrets are redacted and credential-shaped answers rejected; this ordinary clarification form is **not** encrypted credential entry. Answers are context data, never mutation permission. A bounded question/answer projection enriches future model context without rewriting immutable user messages; recent inline receipts hydrate from `ThreadDetail.input_events` (latest 50 message Runs, at most 400 input events).

Studio scopes pending answer drafts by workspace, thread, run and input ID. Suggested answers store an option index. Ordinary custom answers use AES-GCM with scope-bound additional data and a per-write nonce. Ciphertext lives in session storage. IndexedDB holds a non-extractable key with a 24-hour lifetime, looked up through the tab’s key identifier. Recognized credential values, sensitive prompts, and browsers without the required storage keep edits in memory. This mechanism supports local recovery of ordinary answers. The answer submission API and its credential policy apply when the user sends the form.

The composer links to the pending question while preserving a separate next-message draft. Question cards reconcile ambiguous submission responses, allow recovery retry, and remove the local draft after a confirmed answer, skip, or terminal run. Keyboard users can select a suggestion, edit it, and continue at the saved receipt. A saved receipt uses the server-recorded answer and timestamp. The receipt precedes the resulting answer. English/Chinese labels and dark/light themes share the existing Studio system; 180ms GSAP opacity/translation transitions respect reduced motion and clean up on unmount. The Embed surface does not advertise this tool.

For a Task step, a question puts the Task, step and attempt in `waiting_for_user`
and the linked Run in `waiting_for_input`. The answer endpoint claims the same
input, Run and attempt. Later steps wait for that attempt to finish. The Task
detail includes public `clarifications` linked by step, attempt, Run and input
ID. A step’s evidence references the input ID so its original question and decision
can be reopened. Detail also carries the original step title after a plan edit.
Task list responses omit clarification bodies. Task SSE carries the IDs and
decision status, and Studio retrieves the scoped detail for the question card.

From a pending Task question, the step reader can attach one earlier assistant
passage to the answer. Studio checks the selected text and Unicode offsets
against the message context endpoint. It binds the encrypted draft to the
question's task, prompt and options as well as its workspace, thread, run and
input IDs. Removing a passage preserves the answer and selecting a passage
does not answer the question. Skipping sends neither the draft nor its quote.

The input endpoint accepts an optional `step_reference` with `thread_id`,
`run_id`, `role: "assistant"`, half-open `start` and `end` offsets and the
expected `excerpt` of up to 1,200 Unicode code points. The server checks read
access and resolves the passage in the answer transaction. The source must
belong to an earlier step on the current plan in this thread and workspace,
with its last attempt completed. A mismatch leaves the question pending.
Only server-resolved text and citation positions enter the saved snapshot.

The continuation gets the passage as untrusted context separate from the
user's words. The human answer citation, answer history and `input.answered`
event carry only the user's answer. The task detail returns the snapshot with
its clarification so the question card and result history can reopen the
original passage and its sources. Approvals cannot carry answer quotes.

For ordinary chat questions, the same POST accepts `reply_reference` with
the same selection fields. The two reference fields are mutually exclusive
and both require a nonempty answer. Only a workspace operator with Run read
and create permissions can attach a passage. The server locks and checks
the source messages in the current workspace and thread. The completed
assistant message must precede the question's user message by sequence.
Task steps, direct tool invocations and embedded sessions are excluded.
Selections that split a citation or a CRLF pair leave the question pending.

Studio offers completed replies loaded in the current conversation. It
encrypts the excerpt together with the answer under the existing question
draft scope, including when the answer is a suggested option. The tool
receives the excerpt as untrusted context for the resumed Run. The receipt
event includes only `has_reply_reference: true` alongside the usual fields.
As the receipt comes into view, Studio reads
`GET /v1/runs/{run_id}/inputs/{input_id}/reply-reference` with operator
and Run read permissions. This private, non-cacheable response contains the
server-saved passage after the source text, visibility and citation spans
are checked again. A failed read can be retried independently of submission.

When resuming ordinary chat with a saved passage, the runtime registers
two separate sources in the current Run. `human_answer` covers the user's
own words. `answer_quote` refers only to the earlier assistant's excerpt in
the private tool result. Both are evidence, neither grants permission to act.
The second `citation.created` event has an empty snippet. Its locator and
metadata identify only the answering thread, Run and input. The receipt
lookup allows at most one matching companion with a distinct citation ID.
Tools cannot supply either reserved type. The quote cannot serve as an
answer correction or a reusable retrieval record.

Studio counts explicit markers in the reply. Expanding a quoted source in
the conversation or Activity rechecks the private receipt endpoint. Hover
alone does not request the passage. A source read can be retried without
resubmitting the answer. The full-reply link returns to the originating
citation occurrence or to the question if no inline citation exists.
Copy, Markdown and Word source notes use a localized label for each of
these private sources and omit their excerpts and internal links.

The earlier-reply picker searches only the eligible turns already loaded
in this chat. Query text and list position stay in the open picker. The
list shows 24 rows at a time and maps each occurrence in the reply back
to a separate range. A prompt-only match opens the associated reply
without using the prompt as evidence. The list and in-reply search share
a Markdown index that maps UTF-16 matches to half-open Unicode code point
ranges in the stored reply. A match is a candidate until the server
verifies the selected text.

After verification, **View full reply** links to the source Run and range.
The return link identifies the question by thread, Run and input ID.
Studio checks for an ordinary question in the same loaded thread before
offering the return action. Neither the answer nor the search text goes
in the URL. Navigating to either location leaves both drafts in place.

A pending question already suspends execution. Ordinary pause, interrupt and
resume commands at that boundary return a conflict and preserve the pending
input. The operator can answer, explicitly skip, or stop the Task. Stopping
closes the input and expires its private continuation.

Work records label Task Runs with their step title. For Task clarifications,
the Studio link carries the Task, Thread, Run and input IDs, which identifies
the original step even after a newer Task starts in the same Thread.

Runs links each submitted answer or skip to its original question card using thread, run, and input IDs. Studio checks the loaded workspace and run before focusing the card. Downloaded work receipts omit the answer text.

### Approval continuation

Ordinary Studio model-generated approvals atomically persist the private transcript,
approval, waiting Run state, and public event. Migration `20261025_0013` stores
the transcript separately from public approval records. A decision returns after
it is recorded; a tracked background task executes the authorized tool once and
restores the model loop in the same Run. Approved results include bounded evidence
markers; denied calls receive an explicit refusal without executing the tool.
Unexecuted sibling calls are deferred, not implicitly authorized. Original model,
reasoning controls, step/tool budgets and attachment references are retained.
No approval is offered on the final model step when continuation would be impossible.

Claimed checkpoints are cleared but retain a consumed marker to reject duplicate
internal claims. Restart recovery fails in-flight work without replay and clears
abandoned private state; undecided approvals remain available. Tool execution
failures remain explicit failed Runs requiring user verification, not automatic
retries. Task, Embed, legacy approvals and explicitly requested one-off tools keep
their previous adapter/receipt behavior; they do not gain model-loop continuation.

### Reviewing an action

Run and thread reads, decision responses and event streams project approval
requests and mutating `tool.requested` events through the public preview.
Both public `arguments` and `display_arguments` contain the filtered fields.
Missing previews produce an empty object with `arguments_partial: true`.
Execution uses the original server-side arguments. Tool results and messages
have their own visibility rules.

Studio ties the original message to the accepted input of that run. Task
confirmations show the goal and recorded step title. A form or an unverified
message gets an explicit origin label. Optional `approval_labels` are captured
with the request so later extension edits do not rename historical actions.

The decision and execution receipt are separate. Task approvals expose nullable
`requested_at`, `decided_at` and `completed_at` timestamps. Studio checks the
run, call and approval identity and event order before attaching an outcome.
Legacy receipts without an approval ID require an unambiguous match. A refusal
or ambiguous receipt never supplies a completion time.

### Requesting a change before execution

Ordinary Studio approvals can advertise `approval.required.can_correct` when
the adapter can resume with a user message. The operator may submit a
`correction` of 1–500 trimmed characters with a `denied` decision. This requires
both approval and run creation permissions. The server validates the pending
approval and bound continuation while holding the same transaction locks used
to record the decision. Tasks, extension forms, embedded sessions and legacy
checkpoints have no correction capability.

The decision stores the instruction separately from the audit note. The
resumed transcript receives the denied tool result followed by the instruction
as a user message. The original arguments and tool budget remain in place.
The original action never executes, and a subsequent write needs its own
approval. If the next proposal uses the same tool, its event references the
declined approval through `corrected_from_approval_id`. The UI only pairs
adjacent requests in one run with a matching decision. It compares public
previews and avoids inferring additions or removals from incomplete data.

For later ordinary Studio runs, the context composer considers the last eight
visible ordinary turns in this thread. Both messages must be complete. Up to
six verified change requests fit into the remaining budget, newest first,
then appear in chronological order with their original user messages as
untrusted history. Each entry contains the user's `change` and an optional `next_proposal`.
That status concerns the immediately linked proposal only. A unique matched
denial supports `declined`. Reporting `succeeded` or `failed` requires an
approved decision followed by one matching execution receipt before the
next approval. Missing or conflicting evidence leaves the status out. A
successful invocation alone cannot establish which fields were changed.
No audit note, prior tool arguments or result body enter this projection.
The original messages and compaction sources stay unchanged. Parent threads,
summarized turns, the question being revised, tasks, direct tools and embedded
sessions do not supply adjustments.

When present, `context.assembled.approval_corrections` contains only
`run_id`, `approval_id` and `event_id` pointers to the included decisions.
Studio reads these through native execution SSE and the optional thread
detail field `correction_context_events` for up to 50 recent runs. Embedded
clients do not receive this projection. The disclosure resolves each pointer
against the earlier request and denial in the same conversation. It records
context inclusion, which does not prove model reliance or authorize work.

Action history links adjacent proposals within one run through
`corrected_from_approval_id`. Each link requires the preceding denial,
a correction and a matching tool. Each decision must match its own request
by approval and call ID. A pending proposal can be inspected without
authorizing it. A read-only tab switch only changes the viewed record.
Refreshing restores the links from recorded events. Legacy unbound tool
receipts cannot establish success for a revised proposal.

### Composer and model selection

The composer shows the effective model and, when supported, its reasoning level. Its picker reads the configured providers' catalogs, including each model's supported levels, default level and input modalities. A workspace operator can select a provider and model for a general chat. A dedicated assistant and an embedded session remain scoped to the assistant's provider. Provider and model identify a selection together, including when two providers advertise the same model ID.

Chat requests can carry `provider_override`, `model_override` and `reasoning_effort`. The API validates them before creating a run. The selected provider, model and effort are recorded in `run.started`. Checkpoints preserve that choice through a clarification or approval. A confirmed task carries its selection into subsequent steps.

Studio keeps the user's selection in the conversation draft for that browser tab and transfers it when the first message creates the thread. Reply model details read the originating run. A provider completion marker confirms that the chosen provider delivered output. Preview, direct tool and approval receipts show their respective origins. Older replies without that evidence show that model information is unavailable.

On narrow screens the writing area has its own row above the toolbar. The model picker supports keyboard model selection and a stepped reasoning slider. Its transitions honor reduced motion. The add menu lists available attachments, tools, context and actionable extension forms.

## Implemented Pre-alpha Boundary

The current repository is organized as a layered monorepo:

```text
apps/api                         FastAPI routes, security, composition, and transitional adapters
apps/web/app                     Next.js routing only
apps/web/features                Studio, Agents, Extensions, Runs, and Shell; frozen Embed compatibility UI
apps/web/shared                  Shared web UI, localization, and application SDK wiring
packages/python/alcuin-core      Framework-neutral Python contracts and tool envelopes
packages/python/alcuin-context   Provider-neutral context ordering, budgets, traces, and compaction
packages/python/alcuin-customization Native Skill/Rule parsing and supported plugin importers
packages/python/alcuin-documents Bounded document parsing and editable DOCX export
packages/python/alcuin-knowledge Domain-neutral document ingestion, Qwen embeddings, and Qdrant retrieval
packages/python/alcuin-storage   Persistence ports, Alembic migrations, and pooled PostgreSQL Store
packages/python/alcuin-web-search Provider-neutral web evidence contracts and bounded SearXNG retrieval
packages/contracts              Shared TypeScript contract vocabulary
packages/sdk                    Configurable framework-neutral REST/SSE client
packages/embed                  Frozen framework-neutral Web Component compatibility layer
packages/extension-sdk          TypeScript Extension authoring boundary
packages/sse-client             Browser-neutral resumable SSE transport
extensions/operations-copilot   Explicit domain example depending inward on Core
```

Dependencies point inward: applications may compose packages; Core cannot import applications, runtime frameworks, infrastructure clients, or domain Extensions; web shared modules cannot import features; features cannot import Next routes. Repository tests enforce these initial boundaries. Knowledge ingestion/retrieval live in `alcuin-knowledge`, and public web evidence retrieval lives in `alcuin-web-search`; runtime orchestration and the remaining connector implementations still live inside `apps/api` during staged extraction and must not be described as independent packages until they move.

Persistence consumers depend on structural `RuntimeRepository`, `ExtensionRepository`, and `KnowledgeRepository` ports from `alcuin-storage`. The API composes those ports with the pooled `PostgresStore`; services do not import psycopg or manage transactions. PostgreSQL is the single implemented control-plane database and Alembic is its only schema migration path.

A fresh Core store creates only the domain-neutral **Alcuin Starter**, with no tools or Extensions bound. Domain examples must install their Agent Definition, Manifest, and adapter explicitly; the Operations Copilot package lives under `extensions/operations-copilot`, and `examples/operations_copilot` is only its composition root. Neither is imported by `alcuin_api.main`.

The Context Kernel persists immutable user and assistant Messages within Workspace-owned Threads and assembles a normalized context envelope for every Run. Studio restores Threads while the API records an operator-safe assembly trace with source digests and estimated token budgets. Compaction is a traceable overlay over complete turns, not a history rewrite. Composition resolves the platform protocol, Agent Instructions, Workspace preferences, authorized Rules, selected/loaded Skills, durable messages, optional compaction, and allow-listed context. Mutable customization inputs are captured per Run so approval continuation sees the accepted configuration. Skill instructions and bounded resources can be loaded; arbitrary Skill scripts and imported plugin hooks/commands/subagents are not executed.

Thread naming runs asynchronously after an accepted user message or confirmed Task goal. It considers only saved user text and Task goals, excludes attachment bodies, execution instructions, known credentials and obvious secret patterns, and invokes a capability-free title request with a 12-second deadline. Invalid or unavailable model output falls back to a short local excerpt. `title_status` distinguishes pending, generating, and ready; atomic Workspace-scoped claims and title comparison prevent duplicate generation or overwriting custom titles. `POST /v1/threads/{thread_id}/title/ensure` explicitly repairs an older placeholder or an expired claim. `GET /v1/threads/{thread_id}/title` returns only Thread metadata and never starts naming. Studio ensures naming for the selected conversation and polls this lightweight endpoint while generation is active; naming does not depend on Run SSE events or replaying messages, and it does not generate titles for every historical conversation in the background. Internal claim tokens and lease deadlines are excluded from Thread projections. These convenience titles are not a separate audit of the conversation's complete contents.

The operator’s history list can show a temporary `display_title` for a pending conversation, derived locally from eligible saved input. Reading the list does not claim a naming job. `PATCH /v1/threads/{thread_id}/title` accepts `title` and the original stored `expected_title`. A successful edit marks the title ready and releases the automatic naming claim. Conflicts return 409 so Studio can retain the user’s draft and show the current saved title before retrying. Renaming a conversation preserves the identities and offsets used by existing citations.

The HTTP API never exposes LangGraph state. Runtime adapters receive a normalized text-and-attachment request and emit ordered `ExecutionEvent` records. Provider events, MCP results, approval interrupts, and Artifact projections are translated at this boundary. DeepSeek vision uses native Chat Completions streaming and maps provider reasoning into `reasoning.delta` separately from visible `message.delta` output. Studio enables thinking by default, while headless clients can disable it per run.

OpenAI-compatible Chat Completions runs use a bounded tool loop. Agent tool ids are resolved through an allow-listed `ToolExecutor`, projected to provider-safe function names, validated against JSON Schema, executed with mandatory Workspace/Run context and deadlines, and returned to the model as structured tool messages. Tool request, completion, citation, and approval events are emitted independently of provider payloads. The built-in registry is configuration-driven, so unavailable dependencies are not advertised to providers.

The Workspace Tool Catalog is exposed through `GET /v1/tools` and the bootstrap payload. It combines actually configured built-in tools with every installed Extension contribution, including its canonical Agent tool id, mutation posture, contributing Manifest, and current runtime availability. The Builder binds only catalog entries and stores those ids in the immutable Agent Definition; the API independently rejects unknown tools, missing Extension bindings, and publication when a required runtime dependency is unavailable. Built-in Python adapters use their declared raw tool ids, while MCP and OpenAPI contributions use `extension.<manifest-id>.<tool-name>`.

When no model credential is configured, the LangGraph adapter runs a domain-neutral local preview. It records the request and explains that provider execution is unavailable, but never selects a domain tool or manufactures a tool result. Automated browser tests use a local OpenAI-compatible streaming fixture so the same production tool loop, adapters, approvals, citations, and Artifact event projections are exercised without contacting an external model provider.

The first registered adapter is `web.search`. It targets a configured self-hosted SearXNG JSON endpoint through the independent `alcuin-web-search` package and provides quick snippet search plus an optional bounded deep-read path. A shared HTTP client, fresh/stale TTL caches, tracking-aware canonical URL deduplication, public-address validation, response-size limits, provider/page/total deadlines, per-Run call budgets, and citation deduplication bound latency and exposure to untrusted web content. Deep-read and stale-cache fallbacks are explicitly marked as degraded evidence.

`knowledge.search` is the governed retrieval adapter. PostgreSQL stores Workspace-owned source and document lifecycle metadata plus canonical source text for controlled reindexing; Qdrant stores chunk payloads and named dense/sparse vectors. A replaceable `DocumentParser` accepts bounded TXT, Markdown, PDF, and DOCX uploads, sanitizes filenames, validates container signatures, refuses encrypted or executable content, and never persists the raw file. Ingestion normalizes the extracted text, chunks deterministically, hashes documents for idempotency, and records failed indexing without backend details. A replaceable `EmbeddingProvider` currently calls Qwen `text-embedding-v3` through DashScope and fuses its dense and sparse outputs with reciprocal-rank fusion. Requests are limited to ten texts per batch, retried within a fixed budget, and validated before indexing. Every Qdrant branch carries mandatory `workspace_id` and Agent-bound `source_id` filters, and results are checked again before they leave the adapter. Agent versions may only bind source ids owned by their Workspace, and a referenced source cannot be deleted while any immutable Agent version depends on it.

Persisted `ExecutionEvent` records remain the canonical protocol. A Run-owned sequence cursor is incremented in the same storage transaction as each event insert, so independent local database connections cannot allocate the same sequence. Every emitted frame carries its persisted sequence as the SSE `id`; reconnecting clients send that cursor through `Last-Event-ID`, while `after` remains a headless API fallback. The shared `@alcuin/sse-client` retries bounded transport failures, resumes from the last successfully handled event, and suppresses replayed sequences. The run-events endpoint also provides Alcuin's compact chat projection with `?protocol=chat`, mapping reasoning, text, tools, approvals, Artifact projections, citations, errors, and completion into data-only SSE frames. Studio consumes that projection and renders a collapsed reasoning/tool timeline followed by the Markdown answer. Completion is a terminal stream event, not an Agent tool call; domain-specific workflow states are not part of Alcuin Core.

Studio memoizes unchanged Markdown independently of citation metadata and popover state. Citation links retain their DOM anchors while late source events update their context. Thinking content is measured through a natural-height inner ResizeObserver, and stream, resize, and spacer notifications share one scroll measurement per animation frame. Manual upward scrolling pauses following; a keyboard-accessible Back to latest control resumes it without queueing smooth scrolls behind incoming tokens. Pinning clearance is excluded from the unread-content distance, and hidden mobile panels preserve their reading position. These rendering optimizations do not discard execution events or introduce a delayed typewriter queue. The isolated browser streaming fixture checks progressive output, complete Markdown, and user-controlled scrolling without an external model; its timing samples do not measure provider latency.

`artifact.updated` backs an independent Workspace-owned Artifact. Runtime persistence atomically stores content, an internal revision, and its Run event; unchanged replays are no-ops. Explicit answer/artifact delimiters separate chat from up to eight generated files per Run. The final-answer marker allows tool-free answer streaming without a synthetic completion tool. A legacy plain answer remains chat and is never mirrored automatically into the Canvas. Only persisted Artifact events populate the Canvas. Markdown, plain text, JSON, and self-contained HTML are supported with bounded content; incomplete JSON is persisted only after validation at its closing delimiter.

The Artifact API supports Workspace-scoped list/get, optimistic edits after the source Run terminates, and downloads. HTML renders in a sandboxed iframe without same-origin privileges, network access, remote assets, or parent access; local inline controls are allowed. Downloaded HTML is a standalone file, and its later use outside Studio is not governed by Studio's iframe sandbox. `alcuin-documents` exports Markdown/plain text/JSON to native editable DOCX headings, lists, tables, code, and links without loading external resources. HTML-to-Word conversion and general binary generation are unsupported. Artifact revision history, rollback, artifact branching, and publishing remain paused product features.

`RunCitationRegistry` assigns exact `citation_id` values such as `s1` to bounded retrieved evidence and restores the registry on approval continuation. Reused evidence retains its source event identity, so separate selections from the same address can be cited individually. Tool messages carry IDs, locators, and snippets; `citation.created` persists their public metadata. `[[cite:s1]]` markers resolve only against the current Run. Studio opens source details from inline references, and Word exports use the same registry numbering and append used sources. Unknown or ambiguous references must not resolve to an invented source. Knowledge document/chunk metadata supports source inspection but does not imply a PDF page. Citation identity is not an automatic proof that a source entails every claim.

### Planning and running a task

Studio resolves `/studio?thread=…&task=…` against both the workspace and the thread.
Opening an older task uses a separate observation session. The composer still targets
the current task. If the target cannot be verified, the canvas shows a recovery
action and does not substitute the latest task. During a visit the tab keeps the
originating draft's identifiers and selection offsets so the operator can return.

The task observer follows the SSE cursor and reconciles a dropped connection with a
read of the same task. Transient snapshot failures use a bounded backoff, with an
early retry when the browser comes online. Leaving the task cancels the observer.
HTTP 401, 403, 404 and 410 clear its projection and stop automatic retries.
Only reads are retried. The operator must initiate each answer or command.

`apps/api/tasks` orchestrates explicit sequential Steps above Runs. PostgreSQL persists Tasks, Plans, Attempts, links to Runs, checkpoint transitions, idempotent commands, and dispatch leases. Operator controls include pause/resume/cancel/retry and queue/steer/interrupt guidance. Completed Run boundaries are reconciled after restart; uncertain in-flight work pauses for operator verification instead of silently repeating external effects. Task creation persists `model_override` and `reasoning_effort`, validates them with the shared chat catalog policy, and revalidates them before each new Step Run. Default values use the Thread's pinned Agent definition. Multi-agent execution and distributed exactly-once scheduling are not implemented.

Task snapshots expose the ordered `interventions` history alongside the legacy `pending_intervention` queue head. A `queue` or `steer` command can include `requested_step_id` to reserve one message for a pending, unstarted step in the same workspace, task and active plan. The task lock protects validation and reservation. A new attempt can claim one message before linking a Run. A dedicated continuation takes its own message first. Otherwise a matching reservation takes priority over the earliest untargeted message. Reservations for other steps stay queued and cannot create extra steps. Retries retain guidance for the same step.

The submission step, requested recipient, actual assignment and delivery are distinct. A receipt records `target_step_id` and `target_attempt_id` at assignment. The scoped Run link supplies `target_run_id` once it exists. Older records without that evidence keep unknown fields empty. Delivery only confirms which Run received the instruction. The composer saves the task and step IDs with a directed draft and rechecks them before sending. A stale destination blocks sending until the user chooses another step or removes the selection.

To withdraw unassigned guidance, send `command=withdraw` and its `intervention_id` to `POST /v1/tasks/{task_id}/commands` with the usual revision and idempotency key. Studio refreshes before submission and after conflicts. The transaction preserves the original message and requested step and emits `task.intervention.rejected` with `reason=withdrawn`. Assignment to a dedicated continuation closes withdrawal. Replacing the plan retires its unused reservations with `plan_replaced` and keeps ordinary guidance in order. A step skipped or completed before assignment retires its reservation with `step_not_applied`. Cancellation, failure and reaching the step limit settle leftover messages with separate reasons. Studio groups these receipts under **Evidence** and links them to the matching step in the current plan.

**Add to draft** appends withdrawn text to the current Task's composer. The user can edit it before sending a separate message. The original receipt stays withdrawn. When assembling model context, Alcuin replaces earlier `task_instruction` parts with `[Earlier task step]` while retaining message IDs, clarification answers and step results. A legacy summary containing earlier instructions is bypassed only if its source IDs and digest match the original message prefix.

At startup the coordinator defers recovery of a Task with a live dispatch lease. After expiry it checks the same Workspace and Task under lock. A changed owner, revision, expiry or claim state invalidates that check. This recovery path assumes a single coordinator.

`POST /v1/threads/{thread_id}/task-plan-proposals` accepts a goal and optional model controls, and returns an ephemeral proposal with 1–8 editable sequential steps plus the effective model and reasoning effort. The service checks Workspace ownership and `run:create`, resolves the pinned Agent instructions and authorized Rules/Skills/preferences, and lists only available bound tools as planning context. A separate capability-free instance of the existing provider adapter generates the JSON under input, output, and total-time bounds. It neither creates a Task nor persists a Run, message, or reasoning trace; it does not retrieve conversation history or execute tools. The operator must submit the reviewed steps through Task creation and explicitly start execution. Missing credentials return 503, invalid provider output returns 502, and planning timeout returns 504; manual plans remain available. Dynamic replanning and autonomous assignment remain roadmap work.

To revise a proposal, the same endpoint accepts an optional `refinement` containing
an `instruction` (1–2,000 characters after trimming) and `steps` (1–8 current
title/description pairs). The goal remains a top-level field controlled by the
operator. The planner passes the complete draft and instruction as JSON in the
user message. It rejects over-budget input before contacting the provider. The
model can return steps only. A refinement has no Task ID and cannot change a
running or paused Task.

Studio keeps a suggestion separate from the editable draft. It derives change
labels locally from the two sequences and shows the proposed order, old text
and removals for review. These labels are presentation hints. They are never
used as step identities or sent to the executor. Applying replaces the draft
steps as a unit. A single undo snapshot survives until another suggestion is
applied or the operator manually edits the draft. Leaving the editor cancels
pending requests. A pending adjustment returns as editable text.

#### Recovering a plan and confirming it once

Studio keeps a single unconfirmed plan per workspace, agent and thread in the
current tab. The plan uses the question draft cipher with its own storage key.
AES-GCM binds the encrypted snapshot to that scope. The key is non-extractable
and expires in IndexedDB after 24 hours. The tab holds the key identifier and
ciphertext in session storage. Workspace access checks still run on the
server. The message composer retains its independent draft policy.
Credential-shaped fields, oversized edits and failed saves use memory only.

The sidebar uses only threads returned by the workspace. An unnamed thread can
temporarily display the original goal for a saved plan. Opening the editor
requires a matching loaded thread. Studio reconstructs local step identities
and preview differences. Restoring never sends an instruction to the model.
Discarding the draft, explicit deletion or acknowledged creation clears the
local plan. Closing the panel keeps it.

`POST /v1/threads/{thread_id}/tasks` accepts an optional UUID v4
`submission_id`. Studio records it before sending the confirmed plan. Under
the thread lock, the repository binds the ID to a SHA-256 digest of the
validated initial payload and creates the task and its steps in one
transaction. First creation returns 201. Retrying the same input returns 200
and the current task, even after edits. Different content returns 409. The
ID and digest are internal metadata, excluded from task responses and events.
Clients omitting the ID retain independent creation per request.

If the response was lost, the operator can check
`GET /v1/threads/{thread_id}/task-submissions/{submission_id}` with
`run:read`. This operator-only lookup returns `task_id` or null within the
workspace and thread. A failed lookup leaves the draft pending. Neither a
lookup nor a replay starts execution. Studio issues the initial start command
only after a fresh creation, while still in the originating conversation.

#### Evidence for the confirmed plan

New `task.created` and `task.plan.updated` events preserve the canonical goal and complete step title, description, and position snapshots, so confirmed plan content remains reconstructable after later edits. Step attempts link to Runs, whose tool, citation, and Artifact events supply execution evidence. The snapshot does not retain the original model draft, pre-confirmation instructions or authenticated editor attribution. Historical events are not backfilled.

For an attempt linked to a Run, `task.attempt.completed` carries the optional `payload.run_id` from the persisted workspace, task, step and attempt link. This lets an open Studio show the reply as soon as the corresponding step also completes. The step output and the checkpoint alone cannot establish that link. Older events can use the link on a Task snapshot. When a question is pending, the event type determines the step's waiting state. Its payload status describes the question.

Until a final result exists, Studio lists steps in the current plan with a unique completed last attempt and linked Run. Opening a step fetches the original assistant reply on demand. Studio checks the thread, Run, message ID and nonblank body before rendering. The temporary reader retains the original form and focus target. It follows the selected step, attempt and Run through task updates, and never substitutes a new attempt for an open reply. Cancelled and failed tasks can still expose completed steps without a final result.

A Task result records `summary_run_id` for the step that supplied its final summary. Each step summary resolves inline citations against its own Run. Studio validates the saved Run against the original step's attempts. Older snapshots need a unique matching summary to attribute the final text. An evidence row pairs its persisted citation event with the Run from that attempt. Both readers use the existing thread-scoped retrieval and passage endpoints, including their permission checks. For Task retrievals the origin record identifies the original task goal and step title.

Each result step stores its `message_id`, a summary of up to 4,000 Unicode code points and a `summary_truncated` flag. Studio loads the full text for a truncated reply when the reader opens that step. For older snapshots without the flag, a summary at the limit triggers the same check. The operator-only `GET /v1/threads/{thread_id}/runs/{run_id}/reply` requires `run:read` and returns the completed assistant's text parts in order, with the thread, Run and message IDs. The response disables caching. Configured secrets make a reply unavailable to this reader.

Studio previews individual steps on demand. The export selection is local to
the open dialog and keyed by completed Run, so later steps require explicit
selection. Closing cancels the pending download. No model call, approval,
question submission or Artifact creation occurs during export.

`POST /v1/tasks/{task_id}/result/download` is a read-only Studio operation
requiring `run:read`. The request contains `plan_id`, one to 64 distinct
`{step_id, run_id}` pairs, a plain title of up to 100 characters, `format`
(`docx` or `md`) and `locale` (`zh` or `en`). The API checks workspace,
current plan, latest completed attempts, Run links and saved output messages.
For a completed task it also checks the final snapshot. Stale selections
fail together with HTTP 409. Oversized reports return HTTP 422. The response
is a private, uncached download in plan order.

Each section uses the full reply and that Run's own citation records. The
document renderer numbers sources by first use across the file and links
Word references to unique bookmarks. Missing and ambiguous references are
labelled explicitly. By default the API excludes separate guidance, approvals, questions
and saved excerpts of human answers or conversation messages. The selected
reply itself and cited file or knowledge excerpts can contain private text.

An operator may explicitly add individual records to an **Answers and decisions**
appendix. Opening this option reads `GET /v1/tasks/{task_id}/result/receipts`
with the current `plan_id` and optional `locale` (`en` or `zh`). The response
is private and uncached. Both endpoints require the same workspace and
`run:read` operator access. The preview checks each completed step against
its latest attempt, Run and saved reply. It projects the question and answer
or action label, status and UTC decision time. Skipped questions carry no
answer. A grant without a verified execution outcome is explicitly marked
unconfirmed. Pending requests, tool parameters, approval notes, attached
passages, private guidance and credential-bearing records are excluded.

The optional `receipt_keys` field in the download request contains at most
128 distinct fingerprints from this preview. Each fingerprint binds the
workspace, thread, task, plan, step, attempt, Run, record and displayed content.
The server recomputes them only for the selected steps. Unknown, stale,
duplicate or unrelated keys fail the entire download with HTTP 409. Keys
confer no access and never appear in the file. The appendix preserves
plan order and renders user content literally before the cited sources.

Studio checks the IDs, the last completed attempt and the exact summary prefix before enabling quotes. If that fails, the reader labels the preview and offers a retry. Quoting from a result uses the same server-verified message pointers as chat. Opening an earlier step or adding an excerpt never starts a Run.

In the Evidence tab, **View reply** is available for applied guidance only when the task, step, final completed attempt and linked Run match the delivery record. Any explicit recipient must match that step. For a completed task, the saved result must also match. The reader shares the result loading and citation checks, limits the view to the matched reply, and opens the original instruction alongside it. **Back to guidance** and Escape on the focused reply return to the originating record. A retry that inherited earlier instructions does not create a new delivery receipt.

Operator thread detail and message pages may include a display-only `task_step` on a completed assistant message. The API resolves `task_id`, `step_id`, zero-based `ordinal` and a redacted `title` in one workspace- and thread-scoped lookup. The completed task's saved step must match its final attempt, Run and output message. Legacy results can omit the message ID when the Run uniquely identifies its assistant output. Embed responses omit this projection. Message reference inputs and saved quote snapshots remain unchanged.

Studio matches a quote to an output in the same thread. It retrieves older tasks on demand, verifies the step and Run again, then checks the excerpt at the saved Unicode offsets before highlighting the rendered Markdown. The temporary reader keeps the current task and canvas mounted. Returning cancels pending reads and restores focus to the quote. Unverified origins retain the ordinary message link.

For a conversation citation on a finished answer, Studio checks the citation's owning Run and its saved user input before linking to a task step. The original thread, assistant Run, Unicode range and exact excerpt must match a saved message reference. A pending draft, a cross-thread quote or conflicting snapshots cannot supply a step link. Following a nested retrieval keeps the quoted result mounted so the reader can return through the original citation marker or expanded source row. This navigation creates no Runs and changes no saved pointers.

The same saved-reference check identifies reusable assistant excerpts even when no task exists. The citation preview, source list and sent quote use the chat composer's existing preview endpoint to verify the original pointer and text before staging a message reference. The draft retains the original assistant Run and range across repeated follow-ups. Closing a source, switching citations or leaving the draft scope cancels pending verification. In the step reader, a verified range also initializes the quote picker. Explicit text selection takes precedence. An unavailable exact range requires a fresh selection. The actions appear only when the composer accepts chat quotes.

The quote picker displays inline citation markers as source numbers and maps their boundaries back to the original Unicode offsets. A selection that cuts through a marker cannot be submitted. Code samples and escaped markers keep their original spelling.

Studio treats Task Artifact evidence, checkpoint changes, and terminal status as scoped refresh hints for the thread's canonical Artifact resources. Background refreshes merge resources without resetting an open editor or changing the selected Canvas tab. Steps, evidence groups, and the result can link directly to generated documents. Opening a document loads the canonical resource by ID and checks its workspace and thread. Returning restores the originating task tab, step, and document row. Repeated updates to the same artifact produce one document entry per step. When historical events omit ownership fields, the coordinator checks the persisted resource against the producing run and thread before attaching a link. Unresolved evidence remains readable as text.

MCP processes and remote transports terminate in the API service. Browser clients only communicate with the Alcuin gateway. In the frozen Embed compatibility layer, tokens bind a workspace, published Agent Version, allowed origin, actions, and expiry. The framework-neutral Web Component creates scoped threads, consumes resumable canonical SSE, exposes host context and custom events, and can decide an approval only when the session explicitly includes `approval:decide`. This compatibility behavior remains implemented, but new product and contract work targets Studio and the Agent Foundation rather than expanding quick embedding.

Extension installation is disabled-first. The control plane persists only reviewed operations, stores credentials as secret references, performs live MCP discovery or OpenAPI reachability checks before enablement, and blocks private-network URLs unless a local-development policy explicitly allows them.

Extension UI is data, not executable code. Validated card and table blocks may bind to controlled host context, an Artifact event payload, or successful structured tool results. Form blocks create an exact requested-tool Run rather than invoking an adapter from the browser. The Runtime resolves that tool from the frozen Agent allow-list and current Workspace extension state, validates arguments, persists the same execution events, and preserves the Agent's deny/ask/auto mutation policy. The web renderer caps table rows and formats values as text; third-party HTML, scripts, components, and handlers never cross the Manifest boundary.

Platform-owned interface text is localized through a typed English/Chinese message catalog and one Web locale provider. The preference is persisted locally and updates the document language. Agent definitions, extension manifests, tool results, and other resource-owned content remain unchanged rather than being machine-translated by the interface.

`@alcuin/extension-sdk` is the authoring boundary for native extension packages. It reuses the shared TypeScript contracts, adds runtime conformance checks that cover cross-field permission and entrypoint rules, and scaffolds a runnable stdio MCP package. The generated package must still pass the control plane's independent inspection and live health checks; SDK validation never grants trust by itself.

Executable extension tools use portable Agent Definition ids in the form `extension.<manifest-id>.<tool-name>`. The runtime resolves those ids again inside the request Workspace, advertises only the Agent allow-list to the model, and rechecks extension status, health, and approved tool membership immediately before invocation. Third-party results are bounded before they enter execution events or model context.

Mutating tools pause at `approval.required`. An approval decision does not manufacture a success event: the runtime reloads the Run's frozen Agent Version and thread context, revalidates the tool against the current Workspace extension state, executes the real adapter with a one-call mutation authorization, and then persists the actual result or a controlled failure.

Human decisions emit `approval.decided` with the approval/call identifiers, decision, optional reason, and timestamp. The decision, ordered event, and Run resumption status commit atomically; Task approvals also retain their existing pause/cancel boundary transaction. Duplicate or stale decisions cannot execute a tool again. An API restart after authorization fails the interrupted Run for verification rather than automatically replaying an uncertain mutation. Notes are audit text, not new instructions or credential fields; known configured secrets are redacted and credential-shaped notes rejected.

Studio shows an inline action review with field-by-field arguments, optional reason, and explicit one-time allow/decline controls. Permission and execution outcomes are separate states. Closed or failed Runs never keep an actionable confirmation button. Recent decision cards survive navigation and subsequent turns through the bounded `ThreadDetail.approval_events` projection (latest 50 message Runs, at most 128 records per Run); tool receipts omit result bodies. Older full records remain in the Run event endpoint. Card entry uses 180ms opacity/translation, details use a bounded disclosure transition, and reduced-motion settings are respected. This mutation-confirmation flow is distinct from human clarification. Ordinary model-generated Studio approvals restore the model loop as described above; one-off, legacy, Task and Embed approvals retain their adapter/receipt behavior. Displayed thought-process duration excludes both question and approval waits, including after refresh.

Single-task details expose approval requests and receipts in their producing steps. Studio opens the same step from the task status, evidence list, or run history. Decisions use the existing Run approval endpoint, where the workspace, Run, and current Task attempt are checked before a write proceeds. A saved permission can be shown before an execution receipt arrives. A stopped attempt cannot authorize another write. New requests include a bounded preview of redacted scalar arguments. Historical requests with no verified preview and requests with omitted fields carry a partial-preview flag. Task lists omit approval history.

### Stopping an ordinary Studio Run

`POST /v1/runs/{run_id}/cancel` is a Workspace-operator action and returns the
canonical Run plus its ordered events. Embed callers are denied; Task-owned Runs
must use their Task controls. Repeated requests are idempotent. A completed or
failed Run is returned unchanged rather than rewritten as cancelled.

Storage atomically records `cancel_requested` and `run.cancel_requested`, clears
private question/approval continuations, and keeps the Thread active until the
terminal `cancelled` / `run.cancelled` receipt. Local execution ownership lives in
`alcuin_api.run_control`; durable state remains authoritative. Generation and
read-only waits are interrupted. Already-dispatched mutations are allowed to
return their actual receipt and citations before stopping; no subsequent model
or tool call is dispatched. Stopping is not rollback. The terminal receipt flags
possibly completed external actions for verification.

Partial answer text, Artifacts and source evidence remain available. Stale
question/approval actions are rejected, and both SSE protocols terminate on the
cancelled receipt. Studio waits for server confirmation, supports retry after an
unconfirmed request, and uses bounded snapshot recovery when an accepted stop
loses its stream connection. It never converts a connection failure into a
successful stop. Restart recovery closes pending stops conservatively without
replaying actions. This is single-worker ownership, not distributed cancellation.

Cancelled assistant Messages keep their partial text (or an empty text part when
stopped before any output). Context composition marks these Messages incomplete
and carries the stop warning through compaction; it does not rewrite the saved
answer or treat an interrupted response as proof that an external action finished.
Retrying uncertain actions still requires verification and the applicable approval.

When a Studio reply loses its live connection, the browser reads the same Run’s
persisted events and reopens its stream from the last observed sequence. The
input draft and partial reply stay in the conversation. After bounded retries,
the reader can reconnect, or reconnect when the browser comes back online.
Recovery reads the existing Run and never submits a new question or tool call.
An interrupted Run retains its partial reply and a failure receipt. For questions
that support revision, **Revise and retry** stages the original question for editing.
Submitting the draft creates a new, linked turn.
Thread detail includes the last failure event for each of the 50 newest failed
Runs in the returned history. The projected payload carries only recognized
failure codes and the recorded flag for an external action requiring verification.
Subsequent model context marks a failed assistant message as incomplete. That
qualification survives compaction while canonical stored text and existing
summary digests stay intact.

In a streaming Studio chat, typing a second message leaves it in the thread draft.
**Send after reply** arms a one-time action in the open Studio view for that
thread, predecessor Run, event cursor and unchanged draft. No background
worker receives the draft. Navigation, reload, editing, cancellation, a
failed Run or a new human checkpoint disarms it. Studio checks for requests
even when a single stream batch also contains the final event. Only a
successful completion can trigger submission. An ambiguous network response
causes a readback without an automatic retry.
After submission the open tab tracks the pending draft revision across
conversation switches until Run creation settles. A late acknowledgement
cannot erase newer text. Neither the intent nor this pending marker is
written to browser storage.

**Stop and send** requests cancellation, waits for a confirmed terminal receipt,
and submits the unchanged draft to the same conversation. A lost stop response,
navigation, a pending human decision, or an edited draft leaves sending to the
user. A run that finishes naturally during the confirmed stop can also be followed.
The operator-only `followup_to_run_id` option on the ordinary Run creation
endpoint is checked under the Thread row lock against the latest persisted
user turn. A stale predecessor returns 409. A successful follow-up stores a
`followup` pointer in its user Message so readers can reopen the earlier
reply. Supplying `followup_delivery: "after_reply"` (SDK `followupDelivery`)
requires this pointer and narrows the accepted status to `completed`.
The server records `delivery: "after_reply"` on the saved pointer in that
case. The pointer and delivery mode stay out of the model prompt.

An operator may also submit an explicitly revised question with
`POST /v1/threads/{thread_id}/runs`, passing the new `input` and the
original `revises_run_id` (SDK `revisesRunId`). The source must be a
persisted user question in this conversation with a completed, failed, or
cancelled Run. An active Task suspends revisions for its conversation. Once all
Tasks are terminal, earlier ordinary questions become eligible again. Task step
Runs remain ineligible. Thread history marks eligible user Messages with
`can_revise_question`. An unavailable source returns HTTP 422 with code
`question_revision_unavailable`; embedded clients cannot submit revisions.
The new user Message includes a server-derived `question_revision` part
with the original Run ID and a bounded excerpt. Both turns remain in the
conversation. The excerpt is reference text in the budgeted model input.
Attachments, public queries, evidence selections and requested tool actions
from the source are not resubmitted. Explicit sources on the new question
follow the ordinary Run checks.

Studio uses this same revision link for **Try another model**. The selected
model and compatible reasoning effort apply to the staged question. The
previous draft and model settings are restored after cancellation or acceptance.
When the assistant has changed, Studio resolves the conversation's original
model binding before offering alternatives. An unavailable binding can be
retried without resending the question.

**Correct passage** creates a new Run in the same Thread. The operator sends
`input` (1–2,000 characters) and `corrects_reply` (SDK `correctsReply`) with
`thread_id`, `run_id`, `role: "assistant"`, `start`, `end` and `excerpt`.
The half-open range counts Unicode code points in the saved reply, up to
1,200 characters. The server resolves the selected text and checks the
completed source again under the Thread lock. Task steps, embedded turns,
explicit tool requests and combinations with other actions or materials
are ineligible. An unavailable passage returns HTTP 422 with code
`reply_correction_unavailable` before a new message is stored.

The new user Message contains the instruction, a `reply_correction` part
pointing to the original Run and a server-resolved `message_reference`.
Threads with corrections require a workspace operator. The model receives
the selected words and as much surrounding text as the context budget allows,
even after history compaction. This reference carries no action authority.
Its conversation citation identifies what the assistant previously said.
Claims in the revised reply still require their own evidence. Studio uses
the saved range to reopen the exact occurrence and the Run ID to compare
the two replies. Both Messages remain intact.

Studio derives **Correction history** from the active Thread’s saved messages.
Each completed correction points to one earlier completed assistant reply.
The index rejects ambiguous Run IDs and mismatched source text. Counts include
descendants. Comparison follows each entry’s direct parent, including when
several corrections start from the same reply. A compact before-and-after
preview requires identical text on both sides of the selected range.

Draft notices use only directly intersecting selections on that exact Run.
Positions never transfer across a chain of edited replies. If the draft covers
the whole change and the surrounding text matches, Studio can preselect the
corresponding words in the new reply. The reader confirms or adjusts the range.
Studio verifies it with the message preview endpoint, checks the original draft
row again and persists the replacement pointer before publishing the change.
A duplicate, failed verification or storage failure leaves the old row intact.

For a quote from another Thread, Studio posts only its assistant message pointer
to `POST /v1/search/messages/corrections`. This read requires a Workspace
operator with `run:read`. The private, non-cacheable response identifies
the verified selection and overlapping direct changes in the source Thread.
Opening the notice fetches just the selected
pair through the saved reply endpoint, with citation events scoped to each
Run. Studio does not load the source Thread into the destination session.
Choosing a replacement rechecks the direct link and the selected new words
before saving a pointer to the new Run in the same source Thread. The
bookmark and earlier messages keep their original ranges. Only the chosen
excerpt goes with the user's next message.

Completed questions keep their original snapshots. Studio checks a sent
assistant quote when the reader expands it or opens the corresponding
conversation citation. A citation must match one saved selection on the
receiving Run by source Thread, Run, role, timestamp, range and text. A
hover preview or collapsed message starts no correction lookup. Task steps,
paired comparisons and correction requests retain their own review controls.
When a reader chooses **Quote new reply**, Studio adds the selection to the
active chat draft only after verifying the preview. For a different source
Thread it also checks the direct correction again, including the new reply's
timestamp. Leaving during verification cancels the request. Sending the
follow-up creates its own citation events and leaves the previous Run intact.

**Compare replies** pairs completed replies by the persisted original Run ID
within the current Thread. Each pane reads the model and effort from its own
execution record and resolves citations against its own Run. Matching citation
numbers across replies do not imply matching evidence. Choosing a passage or
source adds a verified reference to the draft and leaves submission to the user.

**Compare AI replies** in answer history uses the two selected clarification
records instead of a question revision. Both runs must have a completed,
saved reply. A later follow-up that references a correction cannot stand in
for the run that recorded it. A shared input ID alone is insufficient to pair
replies. Studio verifies that both belong to one original question and receipt
in this thread. The draft, sent quotes and citation previews retain the
earlier and later labels even if the user selected the newer answer first.

Where CSS highlights are available, the comparison aligns literal rendered
Markdown text against source offsets. Controls and generated citation labels
are excluded. The highlight layer leaves the original Markdown, links and
quote offsets intact. Unsupported, very long or dissimilar replies remain
readable side by side without word highlights.

The change navigator pairs edit ranges in the rendered text with a bounded
Myers alignment. Its limits are 32,768 UTF-16 units across the two replies
and 256 token edits after shared edges are removed. A single insertion or
deletion between matching edges needs no alignment search. At least 40% of
the longer normalized text must match. Changes to citation numbers alone
do not create a text change. The comparison makes no claim that matching
words have the same source or meaning.

Each stop tracks literal DOM ranges in both panes. Only a single eligible
Markdown block per changed side can become a suggested passage. Studio
converts its exact source offsets to Unicode code points and rechecks each
passage against its own saved message before adding anything to the draft.
A missing side of an insertion or deletion provides a scroll target only.
The shortcut never quotes a neighbour. Ambiguous or oversized blocks retain
manual selection. Changing stops or closing the comparison cancels pending
verification. Compact previews compare the saved excerpts locally and leave
the submitted pointers untouched.

On narrow screens, both panes stay mounted so each retains its scroll position.
Horizontal swipes switch panes unless a text selection, interactive control or
horizontal scroller owns the gesture. Tabs remain available for keyboard users.

For a paired follow-up, Studio previews both message pointers in parallel and
compares the returned text and offsets with each selection. It updates the
current draft once, after both checks pass and the four-excerpt limit is
satisfied. Closing the dialog cancels verification. Only the pointers persist
in the browser. Each excerpt can contain up to 1,200 Unicode code points.

The accepted message and citation records retain the exact excerpts. In the
current Run's selected evidence, the model receives fresh IDs for the quoted
replies. The Markdown parser removes earlier inline citation markers from
assistant prose in those snippets while preserving examples in code. A quoted
reply establishes what was said. Checking its claims requires the underlying
sources.

### User-facing work records

The Runs surface projects persisted execution records into results, decisions,
action outcomes, deliverables, and source evidence. The default list covers the
latest 30 Workspace runs. Needs attention filters on the server and pages through
older outstanding requests by cursor. Search applies to the rows loaded for
the current filter. It does not report fabricated aggregate success rates,
token usage, or latency. Total duration is recorded wall time including human
waits; missing completion times remain unknown.

Each selection loads its own `getRun` snapshot and verifies Run, Workspace, and
Thread identity. Event projections require the selected Run identity and reject
explicit mismatched Workspace fields. Artifact projections additionally verify
Workspace, Thread, and source Run ownership. Navigation aborts obsolete requests;
bounded timeouts and explicit retry prevent failed or late requests from
substituting another record. While a selected run is awaiting a person,
the detail rechecks its status every five seconds, reading events after the last
accepted sequence. After a decision, it continues through the terminal event.
List refresh is manual.

`features/runs/run-receipt-model` owns pure filtering, receipt projection, duration,
and portable Markdown export. Authorization and execution results stay separate;
terminal work without a tool receipt has an unconfirmed outcome. The visible
answer uses only the selected Run's `message.delta` events and reuses Studio's
citation reader. Downloads contain allowlisted status, tool outcomes, and source
identifiers/locators, including document/page/chunk references where available;
they omit answer transcripts, private reasoning, and raw tool inputs/results.
This is a receipt, not a factuality guarantee or a full audit export.

Question and approval links carry the thread, run, and input or approval ID.
Studio focuses the matching request or saved receipt after loading its thread.
Navigation does not submit a decision. The composer and mobile Chat tab also
provide a way back to the currently pending request.

Other links return to the original conversation for continuation and Artifact editing;
they do not replay an action or claim to deep-link a particular Artifact. Desktop
uses a list/detail layout; mobile keeps one panel visible and restores list focus
and position on return. Scoped 180ms entry motion cleans up on navigation and is
disabled for reduced-motion preferences.

## Activity for individual replies

Studio selects a conversation turn by run ID inside the active workspace and
thread. The canvas follows the latest turn until the reader selects a specific
one. The picker searches loaded prompts, clarification exchanges and change
requests locally. It never indexes unsent drafts, decision notes or tool arguments.

The thread response carries only selected events for older turns. Opening a
terminal turn with an incomplete history triggers a bounded read of that run.
The panel checks ownership, status, ordered event IDs and agreement with the
events already displayed before using the snapshot. A failed read leaves the
partial record visible with a retry action. Switching turns cancels the pending
read. Live turns use the existing event stream.

Highlights combine a decision and its matching result. The full timeline keeps
individual events and groups consecutive deltas without displaying their payloads.
Review uses the same public approval fields and source records as the reply.
Visiting the reply or its original retrieval point preserves a return anchor
in Activity and never submits an answer or an approval.

## Explicit saved-document context

Studio can attach one saved Canvas document to an ordinary conversation message
through “Use in conversation”. It does not silently include every open document,
send unsaved editor contents, or overwrite the original. Tasks, requested-tool
Runs, and Embed sessions do not support this reference in the current slice.

`RunCreate.artifact_references` carries `artifact_id`, `expected_version` and an optional Markdown selection.
The API's `artifact_references` module checks the same Workspace and Thread,
rejects a stale version with `artifact_reference_changed` (409), and captures a
server-owned snapshot in the accepted user Message parts. Each part preserves
the source Run, title, content type, saved version, exact content and SHA-256.
Later Canvas edits do not alter the content already sent. References are limited
to one document and 100,000 UTF-8 bytes; oversized content is rejected rather than
silently truncated. Existing JSON Message parts store this additive contract.

Context composition includes the snapshot as JSON-encoded untrusted reference
material and accounts for it in the context budget and compaction digest. It is
not an instruction or authorization. Incomplete source Runs are labelled as
such. Citation markers remain scoped to the original Run; they are not promoted
to new evidence without retrieval/verification. The digest proves content
identity, not factual correctness or author identity.

Studio shows the reference in the composer and sent user bubble, with a read-only
snapshot viewer. A bounded, scoped message read replaces the optimistic snapshot
with canonical server fields without delaying the output stream. Late responses
after Thread navigation cannot clear another draft or hydrate another Thread.
A stale-reference rejection preserves the draft, refreshes the Canvas, and asks
the user to attach the updated document explicitly. Scoped 180ms entry and 140ms
dialog exit motion respect reduced-motion settings; the native modal restores
focus on close and renders reference HTML as literal text.

A selected rewrite records a nonempty half-open UTF-16 range in the server-owned
Markdown snapshot. Both ends must lie on Unicode character boundaries and the
selection may span up to 16,384 UTF-16 units. The model sees the selected text
and the document for context. The unsent draft stores the range with the
document pointer. A changed document requires a fresh selection.

For a completed rewrite, `GET /v1/runs/{id}/rewrite-preview` obtains the exact
replacement from the persisted final answer. The Studio comparison reads the
original from the sent message. For closely related passages it marks removed
and inserted text inline, preserving grapheme boundaries and the complete text
on both sides. On confirmation, `POST /v1/runs/{id}/apply-rewrite`
checks the operator's workspace, run and original document in a transaction,
replaces that range at the expected revision, and records the proposing run on
the result. This endpoint takes no document body. Conflicting edits return 409.
Repeat calls return the saved receipt, also available from
`GET /v1/runs/{id}/rewrite-receipt`. The source snapshot stays readable after
later changes. Suggestions with run-local citation markers cannot be inserted
into a different document's citation context.

A receipt can open its applied passage in Canvas. Studio reads the artifact by ID
and checks workspace, thread, applied revision and replacement at its UTF-16 range.
The Markdown renderer maps parsed blocks back to the saved text through list-marker
normalization and removal of a duplicated title. Visible text with verified source
positions can be highlighted within a paragraph. Other visible changes use the
containing block. A later revision opens with a notice. Returning to the
comparison reopens the originating run in Chat. Canvas also retains the originating
document and citation occurrence when navigating from a source back to its retrieval turn.

The Studio composer scopes each draft to its Workspace, Agent and Thread. The first
Thread creation transfers the new-conversation draft to the assigned Thread ID.
Per-tab session storage holds message text, work mode and source pointers.
Per-tab pointers contain names, staged upload IDs and any locally computed SHA-256,
or the Canvas document ID and selected version. The tab stores no file bytes,
microphone recordings or Canvas content in session storage. After reload,
`GET /v1/attachments/{id}?staged=true` checks workspace ownership, availability,
expiry and the optional `X-Alcuin-Expected-SHA256` header. The response carries
metadata only. Studio fetches a saved document in its original thread and
automatically restores an exact version match. A newer document requires review
and explicit acceptance. Transient failures can be retried. Submission waits
until every missing source is restored, replaced or explicitly removed.
Run acknowledgement clears only the submitted text revision and accepted attachments,
including when the operator has already switched conversations.

See [ADR-0001](adr-0001-runtime-extension-contracts.md) for the contract decisions implemented by the prototype.
See [ADR-0002](adr-0002-modular-package-boundaries.md) for the implemented package dependency rules and staged extraction order.
See [ADR-0003](adr-0003-storage-ports.md) for the verified storage boundary and adapter strategy.
See [ADR-0004](adr-0004-knowledge-package.md) for the implemented Knowledge package and retrieval boundaries.
See [ADR-0005](adr-0005-web-search-package.md) for the public web evidence contract and degradation policy.
See [ADR-0006](adr-0006-conversation-context-kernel.md) for durable Messages, context assembly, and compaction invariants.
See [ADR-0009](adr-0009-editable-artifact-resources.md) for durable editable Artifact resources, atomic runtime persistence, and optimistic edits.
See [ADR-0010](adr-0010-independent-artifacts-and-evidence.md) for separate chat/Artifact output, citation identity, sandboxed HTML, Word export, and durable Task model controls.
See [Source evidence](source-evidence.md) for citation display, portable copying, bounded history recovery, and factuality boundaries.

## Studio image generation

The provider catalog exposes `image_generation` when the official OpenAI endpoint has a configured key. A workspace operator submits `POST /v1/media/images` with a single `prompt` of up to 4,000 characters. Embed credentials cannot start generation. The API rejects recognized credentials in prompts and sends only the explicit description and fixed image settings to OpenAI. It requests one 1024 × 1024 JPEG from `gpt-image-2.6-flare` and returns HTTP 201 with the attachment, prompt and model. The attachment’s `generation` metadata records the provider, model and description used for that request. [OpenAI Images API](https://developers.openai.com/api/reference/resources/images/methods/generate)

The image starts as a workspace-owned staged attachment with the configured attachment lifetime (24 hours by default). Studio keeps the completed attachment ID for the conversation in tab storage. Reopening the preview reads metadata via `GET /v1/attachments/{id}?staged=true`. This operator-only lookup returns 404 for a missing or other-workspace attachment, 409 for a bound or non-ready attachment, and 410 for an expired staged attachment. Clients can supply `X-Alcuin-Expected-SHA256` to check a known digest (412 for a mismatch). The lookup returns metadata with private, no-store caching. Loading the JPEG uses the separate attachment content endpoint. Neither read starts another generation.

Sending its attachment ID in a conversation Run binds the saved image to the user message. A sent image uses the ordinary attachment metadata and content reads, including after reopening the thread. A separately uploaded copy has its own attachment record and does not inherit generation metadata.

## Studio media actions

The operator-facing media routes use the configured official OpenAI provider independently of the conversation model. Each request checks workspace access before model invocation. Embed tokens cannot invoke these routes.

| Action | Input and result |
| --- | --- |
| `POST /v1/media/transcriptions` | A recording up to 10 MiB goes to `gpt-transcribe`. Only the returned text is placed in the editable composer; the API does not save the audio. |
| `POST /v1/media/images` | A user-supplied prompt generates one 1024 × 1024 JPEG using `gpt-image-2.6-flare`. The prepared image uses the existing staged attachment lifecycle. Its metadata records the server-selected provider, model and original prompt. Attaching it to a sent message binds it to that thread. |
| `POST /v1/runs/{id}/speech` | A completed run supplies its saved assistant text. The service requests one bounded section of audio from `gpt-realtime-2.1-mini` over Realtime and returns a WAV file. `X-Alcuin-Speech-Next` identifies the next character offset for an explicit follow-up request with `?start=`. |
| `POST /v1/media/realtime/sessions` | The operator submits a thread ID and a browser WebRTC offer. Alcuin validates the thread and exchanges the offer with the official OpenAI Realtime calls endpoint using its server-held credential. The response contains the SDP answer and model. |

Studio shows the call control in Chat when the provider catalog reports `realtime_voice`. The API checks the same capability during negotiation. The configured `ALCUIN_REALTIME_MODEL` supplies the voice model and `ALCUIN_REALTIME_TRANSCRIPTION_MODEL` selects input transcription. Live voice uses a dedicated WebRTC audio track and data channel. [OpenAI WebRTC guide](https://developers.openai.com/api/docs/guides/realtime-webrtc)

The operator starts the microphone explicitly. At connection time, the service supplies the pinned agent instructions, applicable rules and preferences, plus public text from the last eight thread messages (up to 1,000 characters each). The model can respond to speech and yield on interruption. The voice session has no execution tools. Future spoken input does not trigger a new rules lookup inside an active call.

**Interrupt reply** silences the local playback element immediately and keeps the microphone in its current state. Studio cancels active generation by response ID and clears buffered output over the connected data channel. It resumes audio on a new response’s playback-start event. An interrupted reply stays out of the reviewed transcript and exported source even if its final text arrives later. [OpenAI Realtime client events](https://developers.openai.com/api/reference/resources/realtime/client-events)

Studio keeps the live transcript in page memory until the operator chooses turns and a destination. Adding turns to the draft produces editable text. Attaching them as a source creates a UTF-8 text file and uses the ordinary scoped staged upload and message binding. The file records the browser’s call-start time in UTC, model from the negotiated session, speakers, and positions in the reviewable transcript. This is a client-prepared excerpt. There is no server attestation of speaker identity or transcription accuracy. Hangup drops unfinished assistant replies because transcript events can precede playback. Muting disables the outgoing track; ending the call or leaving the conversation releases the microphone and closes the peer connection. Alcuin does not store call audio.

Studio uses the existing microphone track for optional local level feedback. While listening, the orb samples the visible call at up to 30 Hz. Muting the microphone, assistant output, disconnection, a hidden tab, or reduced motion stops the meter. On a fresh server speech-start event for an enabled microphone during an active reply, the browser silences that reply locally. Server VAD handles cancellation and truncation. The transcript associates the interruption with the user item ID. A selected, completed turn retains that attribution in review, draft text and source exports. [OpenAI Realtime conversations](https://developers.openai.com/api/docs/guides/realtime-conversations)

Studio tracks each highlight by live turn ID as partial text becomes final. Only completed user turns and assistant turns with completed playback are eligible for review. Closing the panel keeps eligible highlights, corrections and the current checkbox selection together in page memory for that call in its workspace, agent and thread. Reopening the review restores these independently, so editing a highlight preserves manual checkbox choices until the operator chooses **Select highlights**. Attaching a source uploads the checked turns with their effective wording and call metadata. Highlight state stays in the browser.

If the peer disconnects while its data channel remains open, Studio allows up to ten seconds for the same call to recover. A failed connection, closed channel or expired timer ends the call and releases the microphone. When the panel closes or the operator starts another call after a disconnect, the composer keeps each call’s completed turns, original positions, model, start time and checkbox selection in the existing workspace/agent/thread draft scope. Temporary reviews use page memory only and survive switching conversations within Studio. The draft serializer omits the reviews, including their metadata. Only explicit addition to the draft persists selected text in session storage; attaching an excerpt initiates a workspace upload. Removing or using one review leaves other calls intact.

Studio locates prose blockquotes against the saved Canvas document attached to the same completed turn. A unique verbatim match enables a jump to the original UTF-16 range in that immutable snapshot. Operators can also select a TXT, Markdown, PDF or DOCX attachment from the turn. The workspace API searches the file’s stored extracted text on demand and returns one excerpt and the total number of occurrences. Users can inspect each occurrence in context. Newly parsed PDFs retain character spans for each page containing text so a passage can point back to its physical pages, including after intervening blank pages. Older extractions without that mapping omit page numbers. Opening a passage preserves the conversation scroll position. Original downloads remain available separately.

For web and knowledge follow-ups, the draft stores up to four unique run/event pointers. Studio restores each excerpt through `POST /v1/threads/{id}/citation-preview`. Submission rechecks workspace, thread and citation event, records canonical `citation_reference` message parts, and supplies the selected excerpts as reference data. The new run assigns its own citation IDs and emits events carrying the immediate source run/event IDs and the original retrieval time. A later follow-up preserves that time across hops. `POST /v1/threads/{id}/citation-origin` follows the recorded run/event pointers in the same workspace and thread, verifying the locator and excerpt at each hop. A verified root returns its original user question, reference and hop count. A broken, cyclic, or over-budget chain yields no attribution. Studio can focus that turn when it is present in the conversation timeline and restore the original reading position afterward. When an exported answer or document cites reused evidence, its Markdown or Word source notes include the corresponding excerpts. Reused entries retain their original timestamps.

Studio opens retrieval records for first-hand and reused web and knowledge citations. Canvas return navigation captures the document ID, the source event, the occurrence of its marker and its relative position in the document panel. Studio selects the original document before restoring keyboard focus. An open editor keeps its draft. The source list can reopen the corresponding row when the marker came from that list.

`POST /v1/threads/{id}/citation-passage` resolves the recorded origin on demand for a workspace operator with `run:read`. It verifies the knowledge locator and its chunk against the ready document in that workspace. The response contains the cited text and up to 400 characters of context on either side. Missing or ambiguous matches leave the saved excerpt available in the retrieval record.

To follow up on a selected occurrence, Studio stages a thread-scoped attachment ID and a character range measured in Unicode code points. On submission the API checks the original user-message binding and resolves the range against the stored extraction. It persists an `attachment_passage` message part containing a bounded excerpt, original file digest, source message ID and available page numbers. The provider sees the excerpt as untrusted reference material alongside the operator’s question. A sent message can reopen that saved excerpt directly. Draft recovery requests a fresh authorized preview.

## Remaining Decisions

- Distributed worker leases, failover, and production recovery verification
- Executable Skill resource sandboxing and broader plugin compatibility
- General binary Artifact lifecycle and document-format fidelity
- Dynamic Task replanning and autonomous assignment
- Workflow and multi-agent runtime adapters
- Production PostgreSQL, Redis, managed-Qdrant, and object-storage adapters
- Team membership and RBAC beyond workspace ownership
- Signed extension packaging and distribution trust
- Evaluation and observability integration
