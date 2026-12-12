# Source evidence

A `citation.created` event records evidence available to a Run. The evidence can come
from a tool, a saved citation, or a passage the reader explicitly selects in a sent file.
An inline reference identifies the source the assistant associated with a claim.

## Runtime contract

`RunCitationRegistry` in `alcuin_api/evidence.py` belongs to one Run. It assigns stable
`citation_id` values (`s1`, `s2`, …), deduplicates web-page locators while preserving query
strings, and keeps separate knowledge chunk locators distinct. Resuming a Run seeds the
registry from that Run's persisted citation events; another Run's events are ignored.

Tool results reach the model as a bounded JSON envelope with `data`, `evidence`, an
untrusted-reference notice, and an explicit omitted-evidence count. Each included evidence
row preserves its complete ID and locator and a bounded excerpt. The default envelope cap
is 24,000 characters; large tool data is represented by an explicitly truncated prefix.

The model associates a claim with evidence using `[[cite:s1]]`. The Studio also recognizes
`[label](alcuin-citation:s1)` and existing links that match a retrieved locator. It never
guesses a source from arbitrary `[1]`, `(K1)`, list order, or a model-invented URL. Missing
or ambiguous IDs render as unverified references.

## Studio and history

The citation feature owns source normalization, inline previews, expandable evidence
lists, and history loading. Markdown processing only transforms text nodes, leaving code
samples unchanged. Source titles and excerpts render as text; original links accept only
HTTP(S) URLs without embedded credentials. Knowledge evidence displays the stored
document title, passage index, and page number when the tool supplied one.

`GET /v1/threads/{thread_id}` includes `citation_events` for the most recent 50 Runs
represented in the returned messages. The repository performs one Workspace-and-Thread
scoped query, with at most 128 citation events per selected Run. This does not change the
existing complete-message-history behavior.

An older response loads `GET /v1/runs/{run_id}/citations` when the user opens a missing
reference or its source entry. That endpoint checks Run ownership and Agent scope and
returns at most 128 source events, never reasoning or full tool traces. The browser
deduplicates requests and caches by API, Workspace, and Run for two minutes, retaining at
most 64 entries. It does not automatically issue one request per historical Run.

Conversation and Markdown Artifact views use the same citation renderer. An Artifact's
source Run supplies its evidence; citations from the currently active, unrelated Run must
not be reused even when both Runs have an `s1` marker.

Expanding a source lists the passages that actually cite it in the current answer or
Markdown document. Each excerpt jumps to that occurrence and offers a return to the
same list entry. These locations come from resolved inline references in that view.
A retrieved source with no matching reference has zero locations.

### Reading a knowledge citation

A reader can open a numbered reference in an answer or Markdown Artifact and choose **Read in document**. The same action is available in the expanded source list. On small screens the source opens in a bottom sheet. Its close control remains visible as the excerpt scrolls. Closing returns focus to the originating reference.

`POST /v1/threads/{thread_id}/citation-passage` takes the saved run ID and event ID. It verifies the operator, workspace, thread, recorded source and indexed document. It returns the highlighted excerpt and up to 400 characters on either side from the normalized import. Versioned chunks are reconstructed at their recorded index. For historical chunks, the reader requires the excerpt to map to consecutive offsets in the original text. Unavailable passages retain the saved excerpt in the interface. Opening a citation does not run a new search or invoke a model.

### Reading a passage selected in a conversation file

Sending a `passage_reference` stores the selected character range with the user message.
The Run registers the selected text before the model responds. Its citation event uses
`metadata.kind = "attachment"`, a private occurrence-specific locator, the filename, and an
excerpt of up to 1,200 characters. PDF page metadata comes from the stored extraction.
The model can use the same run-local marker in a reply and in a Markdown Artifact.

For this source kind, `citation-passage` follows any reused citation back to its original
Run. It checks the input message, file binding and digest, selected offsets, and saved text
in the same Workspace and Thread. Opening the source highlights that occurrence in
the extracted text. The saved excerpt remains available if the original can no longer
be matched. Markdown copy and both document downloads include the filename, recorded
pages when available, and excerpt for a cited file.

### Asking with selected evidence

In Studio, **Ask about this excerpt** returns from the knowledge reader to the current message draft. **Add to question** also accepts a saved web result. The composer can hold up to four sources and lets the reader compare or remove them before sending. Changing conversations keeps each draft separate for the current page session.

`POST /v1/threads/{thread_id}/citation-preview` resolves a run ID and event ID to their saved excerpt. Sending a question passes those same identifiers in `citation_references`. The server verifies workspace, thread and permissions, then stores the retrieved excerpts in the user message. The runtime supplies the excerpts to the model as quoted evidence and emits new run-local citation IDs. A later reader can open **Original retrieval** through `POST /v1/threads/{thread_id}/citation-origin` to see the first question, excerpt and retrieval time.

## Copy and document export

Conversation and Markdown Artifact copy use a shared, source-position-aware Markdown
formatter. Only actual citation syntax is converted: a matching public source becomes
a portable HTTP(S) Markdown link; a source without a public link keeps its document/
passage information and saved retrieval excerpt. Unknown or ambiguous references become
explicit unverified text, never an invented link. Authored Markdown outside these
references, including code samples containing literal protocol markers, is preserved.

Copy resolves missing historical evidence through the same scoped source cache. A
generating Artifact uses its currently received evidence without caching an incomplete
Run. A failed history lookup does not block copying; unmatched references remain visibly
unverified. Clipboard failure is reported, not acknowledged as a successful copy.

Studio offers **More → Save reply** on persisted terminal answers. The operator-scoped
`GET /v1/threads/{thread_id}/runs/{run_id}/reply/download` checks the workspace, thread,
run, saved assistant message and terminal status. It accepts `format=docx|md` and
`locale=en|zh`. A cancelled or failed run with saved text includes an incomplete notice.
Empty output and a run still in progress return HTTP 409. Downloads read the saved reply
and its citation events without creating an Artifact or issuing a model request.

Word and Markdown exports resolve sources against the originating run. Public links can
identify a source when the retrieved locator is unique. Query strings distinguish documents,
and URL fragments can point into the same page. Word numbers link to source bookmarks.
Knowledge notes use a recorded document title, page and excerpt where available, and link
to the original when its public URL was recorded. Saved replies identify cited prior
conversation excerpts by label, speaker and date, without including the historical message
text in the source notes. Code samples retain their literal citation syntax.

## Current boundaries

- Excerpts are retrieval snapshots, not an automatic entailment or factuality score.
- A knowledge chunk index is not a PDF page number. Page numbers are shown only if present.
- A source without an original URL remains inspectable through its saved excerpt and
  document/passage metadata; this does not provide a full original-document viewer.
- Sources from old Runs without persisted IDs remain browsable and match exact source
  links. The UI does not fabricate IDs for old numeric markers.
- Thread message pagination and full-document highlighting are separate follow-up work.

Regression coverage includes source-ID isolation, replay deduplication, Markdown code
literals, strict model-envelope bounds, bounded history loading, and Workspace/Thread/
Agent access checks.

### Confirmed clarification in the current Run

After storage claims an answered `human.ask`, the continuation registers the saved,
redacted answer in the Run's existing source registry. The model receives its
`citation_id` in the tool response's `evidence` array, with instructions to attribute
it to the user. The source event preserves up to 1,200 characters of the actual answer,
including single-character choices. Its `answer://{thread_id}/{run_id}/{input_id}`
locator and `human_answer` metadata identify the original question. The input receipt
retains the full saved answer. Skipping a question creates no source. The existing
128-source limit applies. Only markers written by the model appear in its reply.

### Explicitly quoting a clarification in a later turn

The existing `citation-preview` and Run creation endpoints accept the same
`{run_id, event_id}` pointer for a recorded answer. The operator selects a
`citation.created` event in the current thread. The client sends no answer
text, timestamp or locator in the pointer. Unsent source selections persist
as event pointers only. When a draft reopens, each citation or message
excerpt has its own 12-second preview timeout. A timeout keeps the draft
and other previews intact. Sending stays blocked until the user successfully
retries or removes the unresolved source.

The API checks the workspace, thread, original Run and unique citation against
the answered `run_inputs` row. It verifies the full question and answer against
the current credential filter before taking an excerpt. On a later citation
it follows the bounded source chain and verifies that each Run's user message
included the preceding snapshot. Invalid, ambiguous and skipped receipts are
unavailable. External tools cannot supply this source kind.

The snapshot uses the original answer time for `retrieved_at` and preserves
the original question, input and Run identifiers in `metadata`. Answers longer
than 1,200 Unicode code points carry `metadata.truncated: true`. The original
receipt retains the full answer. A new Run assigns a fresh local citation ID
and describes the excerpt to the model as prior user input. This grants no
permission to execute tools. Revising the follow-up requires selecting the
source again. Copy and download still omit private receipt details from the
source list.

### Updating a clarification

**Update answer** starts a new chat turn in the same thread. The editor starts
with the latest accepted text. It keeps edits in memory and leaves the main
composer draft and attachments alone. The original question, answer and
citations stay unchanged. **Quote original answer** still selects the historical
excerpt.

An operator sends `POST /v1/threads/{thread_id}/runs` with
`updates_answer: {run_id, event_id}` (SDK `updatesAnswer`) pointing to the
original `citation.created` and the replacement in `input` (1–4,000 Unicode
code points after trimming). Model controls are optional. The API rejects
re-citations, skipped answers, credentials, mixed input modes and sources
outside a completed ordinary turn in this workspace and thread. The saved
`answer_update` message part contains the verified pointer, question and
input ID. The adjacent text part contains the replacement. Threads with these
operator updates require operator access, including on subsequent reads.
Branch snapshots carry the question and revised answer as sanitized historical
text, without an editable reference.

The latest accepted message for each question takes precedence in the original
thread. Acceptance persists the change even if the subsequent reply fails.
For the new reply the model receives the complete replacement and up to 1,200
characters of the original request. The chat runtime omits mutating tools
and denies attempted writes during that reply, including after a clarification.
Later turns use the ordinary tool policy. Context assembly includes up to eight
recent effective changes, counting the current change. Historical changes
are included whole, newest first within the available budget, and replayed
in conversation order. A compacted change can be restored from its saved
message. Earlier summaries and replies may still discuss the old answer.

`context.assembled.answer_updates` in the event payload identifies the changes
included for that reply. Each entry contains the update Run ID, original
Run ID and original input ID. These pointers record what was supplied to
the model. They cannot prove how the model used the information. Studio
checks each pointer against the accepted message and original receipt
before showing the text. The recent 50-turn history projection can also
restore up to eight older original receipts within its existing size limits.
Unavailable records are identified explicitly.

### Quoting an updated answer

A change can be cited independently of the initial answer. The update Run
registers its own `human_answer` citation and includes the local citation ID
with the current change in model context. Its locator uses the update Run ID
and the original input ID. The metadata adds `original_run_id` and
`original_event_id` together. The timestamp is the creation time of the
accepted user message. Replaying historical context does not mint citations.

Preview, source navigation and selection verify the exact update message,
its unique citation and the original answered receipt within the same
workspace and thread. The credential check covers the full answer before the
1,200-character excerpt is taken. The origin returns the original question
even when a separate tool produced the citation during an update. An update
or a re-citation cannot itself be the target of `updates_answer`.

Studio keeps selected sources in their original order. A correction does
not rewrite a draft or a sent question. When both receipts are available,
the user can select both to compare them or choose **Use latest answer**.
Replacement rechecks the preview and replaces just that selection, including
when all four slots are full. A failed check leaves the old selection intact.
If the latest accepted change lacks a matching source event, Studio keeps
the link to the change and offers no shortcut to an older change as latest.
Following a citation to an update focuses the exact user message that
supplied it, even after later changes. Quoting an earlier answer supplies
historical evidence and grants no permission to act.

**Answer history** groups accepted updates by thread, original run, question,
input and original receipt. The timeline can show a confirmed message before
the thread preview includes its citation. When the user quotes that message,
Studio fetches its source on demand and checks each selected excerpt against
the server preview. A missing or mismatched source cancels the entire addition.
New quotes are appended in conversation order, skipping answers already in
the draft. Session storage retains only their event pointers. Comparing two
full answers is local and flags changes beyond the 1,200-character excerpt.
**Reuse as update** copies the full text into the editor. Only a confirmed
submission creates another update to the original question.

For **Compare with latest**, Studio checks the explicit answer pointer in
the reply's context against the accepted history up to that run. It also
requires a matching receipt for the most recent change. A missing receipt,
an unrelated change or a return to the same text produces no prompt. The
comparison identifies the recorded inputs and corresponding replies. It
does not infer which statements in a reply were caused by a particular input.
