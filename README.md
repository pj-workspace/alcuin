# Alcuin

> Intelligence, composed.

Open Studio and start a conversation. Click the model name in the message box to adjust reasoning or select a model. General chat offers models from your configured providers. Each model supplies its own reasoning levels. You can bring a file, ask for a plan, or work on a document alongside the chat. Under a completed answer, expand its sources to see which ones the text cites and which others were retrieved. When Alcuin needs an answer or approval, **Waiting for you** in the sidebar takes you back to the exact request. Your decision stays with the conversation.

Scroll up, select a passage, or open a citation while an answer is streaming to read at your own pace. Choose **Back to latest** to follow the answer again. When you switch chats or refresh in the same tab, Studio remembers your reading position. Opening a search result, citation, or pending question takes you directly to that item.

For a multi-step request, choose **+ → Plan first** and describe your goal. Edit any step or ask for a change in chat, such as “Check the sources before writing the summary.” You can also choose **Refine plan** in the canvas. The model receives the current goal, steps and request, including your manual edits. Review the changes and choose **Apply changes** to update the draft. Open **Changes applied** to check the last request and compare steps. You can undo that change until you edit the draft again.

Choose **Save for later** to put the plan aside and free up the message box. Return to the same chat in this tab and choose **Resume plan**. You can review unfinished edits, suggested changes and the last undo after a refresh. Closing the panel also keeps the original prompt. **Discard draft** removes the local plan. Plans marked **Kept in memory until reload** can’t survive a refresh.

**Confirm & run** submits the reviewed steps. If you lose the connection, choose **Check submission**. It checks for the existing task without starting work. If the task was created, review it and choose **Start** when ready. Otherwise, review your draft and confirm again.

Choose **Tasks** in the Studio sidebar to see plans across chats. **In progress** includes tasks that are paused, waiting for you, or ready to start. **Finished** includes completed, stopped and failed tasks. Unsubmitted plan drafts stay in their original chat. Opening a task takes you to its current step, pending question or confirmation, or its completed result. Nothing runs until you choose an action.

If a chat has several tasks, the earlier ones keep their own results and sources. Choose **Back to current task** to see the latest plan in that chat, or **Back to draft** to resume what you were writing elsewhere. When a task loses its connection, Studio keeps the last progress visible and checks for updates again without resending your answer.

To get another take in the same conversation, choose **More → Try another model** under a completed reply. Review the question, add any files or searches you need, and send when ready. Sending or canceling restores your previous draft and model settings. Choose **Compare replies** under the new answer to check each model and its sources, quote either answer, or jump back to it in the chat.

On a phone, swipe between the two replies or tap their tabs. Each keeps its own reading position. Choose **Quote both replies** to bring both into your draft, or **Select passages** to pick a section from each. For replies longer than 1,200 characters, select a passage instead of quoting the whole reply. Studio checks both excerpts before adding either one. You can review the pair and edit your question before sending.

For similar replies, select the change count above the comparison. **Next change** and **Previous change** move both replies to the same edit. Tap either word in the change summary to see it in context. You can quote both passages or adjust the selection first. For an addition or removal, the shortcut quotes only the passage that exists. Check the numbered sources in each reply to see what supports it.

To try a different direction, open **More → Branch from here** under a completed chat reply. The new chat can use the earlier conversation through that reply. Expand **Earlier messages** to see the text it received or jump to the original message and its sources. Choose **Back to branch** to return to your draft. You can continue either chat independently.

To keep a dedicated assistant, choose **Workspace tools → Assistants → New assistant**. Give it a name, add any working preferences, then choose **Save and start chatting**. The directory also offers customization for knowledge and permissions. A fresh workspace prepares its own private assistant automatically. Running a conversation uses the saved configuration and requires no publishing step.

To look something up, choose **+ → Search the web** in a chat with web search available. Enter the public keywords there and keep any notes or files in the message. Only the keywords are sent to the search service. Open a citation in the answer to inspect its source.

Use **Revise question** under an earlier question to try a different wording. The reply appears in a new turn with a link back to the original. **Reuse sources** lets you choose which saved excerpts to send with it.

The project is named after Alcuin of York, a scholar and organizer of knowledge whose work helped shape the Carolingian Renaissance.

## Vision

Most agent applications begin as a prompt connected to a few tools. As they grow, model routing, retrieval, credentials, human approval, execution state, observability, and permissions become scattered across the codebase.

Alcuin aims to treat those concerns as first-class platform capabilities:

- **Composable** — assemble an agent from a model, instructions, tools, knowledge, memory, and runtime policy.
- **Extensible** — add capabilities through built-in extensions, MCP servers, and pluggable runtimes.
- **Model-agnostic** — support multiple LLM providers behind a consistent contract.
- **Knowledge-native** — bind governed RAG collections and structured data sources to agents.
- **Human-guided** — support approvals, structured questions, secure credential collection, and resumable runs.
- **Observable** — preserve streaming events, tool traces, citations, usage, failures, and execution history.

## Agent Foundation

The current pre-alpha product path is a full-stack, Studio-centered Agent workspace rather than a thin framework:

```text
Studio Experience
  Conversations · Task progress · Source inspection · Artifact Canvas · Agent Builder

Agent Foundation
  Agent definitions · Threads · Messages · Tasks · Artifacts · Context · Run events

Governed Capabilities
  Model adapters · Skills/Rules · MCP/OpenAPI · Knowledge · Web search · Approvals

Implemented Infrastructure
  PostgreSQL · Qdrant · SearXNG
```

The existing `@alcuin/embed` Web Component and Embed Session API remain in the repository as a frozen compatibility layer. Third-party quick embedding is not the current product route and does not drive new foundation contracts.

## Roadmap, Not Current Capability

- Skill script execution and full third-party plugin hooks, commands, and subagents. Installed Skill instructions and resources already participate in scoped context assembly.
- Automatic Task decomposition, dynamic planning, assignment, and distributed worker scheduling. Current Tasks execute explicit steps sequentially above durable Runs.
- Arbitrary binary Artifact generation, collaborative editing, and broad document-format fidelity. Text Artifacts already support editing, isolated HTML preview, and editable DOCX export.
- Workflow and multi-agent runtimes beyond the current replaceable runtime boundary.
- Team membership and RBAC, production secrets infrastructure, cost accounting, evaluation, and full observability integration.
- Redis, object storage, and production multi-worker failover guarantees. PostgreSQL Task checkpoints and explicit restart recovery are implemented.

## Architecture Principles

1. **Definitions are declarative; runtimes are replaceable.**
2. **Domain behavior belongs in extensions, not the platform core.**
3. **Every tool is permissioned, bounded, and observable.**
4. **Knowledge access is scoped to the active user and workspace.**
5. **Human decisions are explicit events, not hidden prompt conventions.**
6. **Provider-specific behavior stays behind stable interfaces.**

See [Architecture Overview](docs/architecture/overview.md), [Extension Authoring](docs/extensions/authoring.md), and [Project Vision](docs/vision.md).

## Project Status

Alcuin is a working **pre-alpha prototype**. It currently includes:

- A Next.js Agent Studio with durable multi-turn Threads and Messages, refresh restoration, run trace, approval handling, context inspection, light/dark themes, and responsive navigation
- A provider-neutral Context Kernel with deterministic layer ordering, bounded input budgets, immutable per-Run context snapshots, traceable complete-turn compaction, and Workspace-scoped conversation persistence
- Workspace-owned Artifacts with independent storage, optimistic edits, multiple outputs per Run, live Canvas updates, isolated HTML preview, and editable Word export from Markdown/plain text/JSON; ordinary chat answers do not automatically become Artifacts
- Run-local citation IDs shared by tool evidence, inline answer references, source inspection, Markdown Artifacts, and Word references; sources include available snippets and metadata without invented PDF pages or claims of automatic fact verification
- Installed native Skills, always/conditional/manual Rules, Workspace preferences, and scoped per-Run snapshots; plugin importers adapt supported declarative resources without executing arbitrary imported scripts or hooks
- Durable sequential Tasks with explicit steps, checkpoints, approvals, and pause/resume/cancel/retry controls. A step can ask for missing information. You can answer or skip, continue the same step, and reopen its question and your response from the task or work records.
- Before answering a question or approving an action, choose **Review step** to check an earlier reply and its sources. Use the arrows to compare completed steps. **Back to question** or **Back to approval** keeps your draft and leaves the decision to you.
- When a step asks a question, choose **Review step → Quote in answer** to bring back a passage. You can also select text in the earlier reply. Check the quote next to your own answer, replace it or remove it. Only **Answer and continue** sends both. Afterward, open **Result → Your questions and answers** to inspect the passage in context and follow its citations.
- Open **Result** while a task is running or paused to read finished steps. If the task stops before the end, **View completed steps** in chat takes you back to the replies that are still available. The list updates as steps finish without interrupting an open reply.
- Send follow-up instructions while a Task is running or waiting. Use **Choose step** in chat or **Add guidance to this step** in the plan to reserve one message for a step that hasn't started. Other messages go to the next available step or retry in order. This leaves the current step, its questions and approvals unchanged.
- Open **Your guidance** to see what is scheduled and what was delivered. Withdraw a message before assignment, put it back in your draft, or jump to its step. If the selected step becomes unavailable while you are writing, the draft waits for you to change or remove the selection. For a completed step, **View reply** pairs the original guidance with the matching reply. **Back to guidance** returns to that record.
- Open **View task result** to read the full reply and check its sources. Expand an earlier step to see its reply and the guidance it received. Choose **Quote and ask** or select a passage to add it to your draft. You can combine up to four excerpts of 1,200 characters each before sending a question.
- Choose **Result → Export results** to combine completed replies in one editable Word or Markdown file. Name the document, preview each step and uncheck anything you want to leave out. You can do this while the task is waiting for you. Newly completed steps stay unchecked until you select them. The file keeps the original step numbers and lists the sources cited by the included replies. Review the text before sharing, as a reply may repeat information from the conversation.
- To explain a decision, expand **Answers and decisions** in the export window. Review the question and answer or action outcome, then check the records you want in the appendix. None are included by default. Removing a step clears its selections, and closing the window forgets them. Approval notes, tool parameters and passages attached to answers stay out of the appendix.
- In the same chat, quotes from a completed task show the step number and title. Expand a quote in your draft or a sent message and choose **View step** to find the passage. **Back to quote** returns you to the same spot, even if a newer task is open.
- When a reply cites a quoted step, open the number beside the claim or expand the sources below the answer. Choose **View step** to check the highlighted passage and its own sources. **Back to source** reopens that citation or returns to the expanded source row. To change the excerpt, choose **Quote and ask** in the step. The picker starts with the highlighted words selected. Adjust the selection and choose **Add quote** to continue writing.
- Workspace-scoped Agent creation and selection with versioned declarative definitions behind a FastAPI control plane
- An authoritative Workspace Tool Catalog that exposes configured built-ins and installed Extension tools with runtime availability, mutation metadata, and contributing Extension ownership
- A replaceable runtime boundary with a LangGraph ReAct demo adapter and an optional OpenAI-compatible streaming adapter
- A bounded OpenAI-compatible tool loop with Agent allow-lists, JSON Schema validation, workspace context, per-tool deadlines, call budgets, and structured results
- An independently packaged `web.search` capability for self-hosted SearXNG with quick/deep modes, tracking-aware URL deduplication, bounded page extraction, SSRF guards, explicit stale/partial degradation, and citation events
- A built-in `knowledge.search` adapter with Builder-based document import, deterministic chunking, Qwen dense+sparse hybrid retrieval, Agent-version source binding, and `knowledge://` citations
- A persisted English/Chinese interface switch across Studio, Builder, Extensions, Runs, and the frozen Embed compatibility UI, while keeping Agent and extension-owned content unchanged
- Persisted normalized execution events with resumable SSE delivery and Alcuin's compact chat stream projection
- Extension inspection, disabled-first installation, permission review, live health state, and enable/disable lifecycle
- A typed `@alcuin/extension-sdk` with offline conformance validation, stable tool-id helpers, and a runnable stdio MCP scaffold
- Workspace-scoped MCP/OpenAPI tool resolution from enabled extensions into Agent Definitions and model tool loops, with runtime state rechecks and bounded results
- MCP discovery and invocation over stdio, SSE, and Streamable HTTP
- OpenAPI JSON/YAML import from request bodies or URLs and read-only execution, with mutating operations routed to approval-gated runs
- A frozen Embed compatibility layer consisting of origin-bound Embed Session tokens and a framework-neutral `<alcuin-agent>` Web Component; it is retained for compatibility, not active product development
- Standard `Last-Event-ID` recovery in Studio and the frozen Embed layer, with bounded reconnects and replay suppression
- Declarative extension card/table/form blocks with scoped data binding and approval-gated Tool Runs
- An explicit Operations Copilot example proving that a domain Extension can run without entering Alcuin Core
- Framework-neutral Python `alcuin-core`, independently packaged `alcuin-knowledge`, configurable `@alcuin/sdk`, enforced web feature boundaries, and an independently packaged Operations example
- PostgreSQL-only control-plane persistence with Workspace-scoped Repository ports, pooled connections, Alembic migrations, and atomic Run event sequencing

The contracts are not yet stable. PostgreSQL stores control-plane metadata, Tasks, Artifact text, and canonical knowledge text; Qdrant is the implemented knowledge vector index. Redis remains roadmap infrastructure. Internal revisions do not introduce a version-history product workflow.

Provider output uses the same `ALCUIN_CONTEXT_RESERVED_OUTPUT_TOKENS` budget reserved by
context assembly: 16,384 tokens by default, with smaller implicit reserves for small context
windows. Explicit configured budgets take precedence. Chat Completions and Responses receive
this shared limit without a model-specific token cap. Truncated, filtered, failed, or empty
answers produce `run.failed` while retaining partial output; reasoning alone is not completion.

## Quick Start

Requirements: Node.js 22+, pnpm 11+, Python 3.11+, `uv`, and Docker.

```bash
cp .env.example .env
pnpm install
uv sync --project apps/api
pnpm dev
```

Open [http://localhost:3000/studio](http://localhost:3000/studio). The API and interactive OpenAPI reference run at [http://localhost:8000/docs](http://localhost:8000/docs).

`pnpm dev` starts PostgreSQL, Qdrant, and SearXNG, applies Alembic migrations, and then runs the API and web apps. It reuses an existing Compose PostgreSQL port or selects a free local port automatically. Press `Ctrl+C` to stop the complete development stack; set `ALCUIN_DEV_KEEP_SERVICES=1` only when the infrastructure should remain running.

No model credential is required for the domain-neutral Alcuin Starter preview. The preview records the request but never invokes a bound tool or invents a result. DeepSeek is the first configured provider preset: put the key in the ignored local `.env` as `ALCUIN_DEEPSEEK_API_KEY`; the default endpoint is `https://api.deepseek.com`, model is the experimental `deepseek-v4-flash-vision-exp`, and protocol is Chat Completions. Studio enables thinking and renders its native stream in a compact, collapsible trace before the final Markdown output; API clients can disable thinking per run. Studio accepts up to four PNG, JPEG, or WebP attachments of 5 MiB each and can include earlier images from the same conversation when the selected model accepts images. DeepSeek V4 Flash text remains selectable, while generic OpenAI-compatible endpoints remain available through the `ALCUIN_OPENAI_*` variables.

For OpenAI-compatible deployments, set `ALCUIN_OPENAI_IMAGE_MODELS` to a JSON array of image-capable model IDs from the existing catalog. For example, `["gpt-4.1-mini"]` enables image input only for that model, and `[]` disables it for every model in this provider. Omitting the setting preserves image input for all models in this catalog.

For local development with OpenAI, set `ALCUIN_OPENAI_API_KEY` or place the absolute path of a key-only text file in the Git-ignored `.data/openai-key-file`. On macOS the referenced file can also be RTF. `pnpm dev` and `pnpm dev:api` resolve this optional vault reference inside the API worker at startup for `https://api.openai.com/v1`. Restart the API after rotating the key. An explicitly configured key takes precedence. The default OpenAI model is `gpt-4.1-mini`.

In **Agents → Model**, select **OpenAI** to see the available models. The official endpoint also offers `gpt-5.4-mini` for image input and optional low, medium, high, or extra-high reasoning effort. With this model, the default effort is none.

In Studio, open a saved document in Canvas and choose **Summarize** or **Check evidence**. The action attaches the saved snapshot and adds an editable request to your current message. The sent reference opens the exact document used in that turn, including after later edits. To transcribe a screenshot, upload it in Chat with a vision-capable model and choose **Extract text**. You can adjust the instructions before sending.

In a saved Markdown document, choose **Rewrite passage**. Select a paragraph or a few words, then describe the edit in Chat. **Review change** shows the original beside the suggestion, with individual changes marked when the wording overlaps. Choose **Apply change** to update that occurrence. **View in Canvas** takes you to the edited passage. You can return to the comparison from there, even after reopening the conversation. If the document changed before you applied the suggestion, select the passage again from the latest text.

In a completed answer, **Show in document** opens the sent snapshot at the highlighted passage. Studio offers this action for prose blockquotes with a unique verbatim match in that turn’s document. Closing the preview returns you to the quote.

An unfinished message appears as **Draft** in the conversation list. Text and the Chat or Plan selection survive a refresh in the same tab. You can switch conversations and return to attachments and recordings on the same page. Before refreshing, download any recording you want to keep. After refresh, Studio recovers available uploads and matching saved Canvas documents in their original order. If a document changed, review the new version before using it. A failed lookup can be retried; missing or expired sources can be replaced or removed.

While a reply is streaming, type your next message and choose **Send after reply** to let the assistant finish first. Typing or pressing Enter alone keeps the message as a draft. Only one draft can wait in the open chat. You can cancel with **Esc** in the composer or the cancel button. Editing the draft, leaving or reloading the chat, stopping generation, a failed reply, or a new question or approval request cancels auto-send. After delivery, **View previous reply** takes you to the answer you followed up on. If you need to interrupt the current reply instead, choose **Stop and send**.

With the official OpenAI provider configured, Studio's attachment menu also accepts a microphone recording or an audio file for transcription into an editable draft. **More → Read aloud** on a completed answer plays a synthesized voice, with longer answers available in sections. These actions use the workspace's OpenAI connection even when the conversation uses another model.

### Pick up a request from your agent

Open **Runs → Needs attention** to find conversations waiting for you. Select a record, then choose **Answer question** or **Review approval** to open that exact request in Studio. You can type an answer, skip a question, or inspect an action before choosing whether to allow it. On a phone, the Chat tab shows when a request is waiting while you read in Canvas.

If you’re writing in Studio, open **Waiting for you** in the sidebar. Select the eye icon to preview a question or proposed action alongside your message or the task goal and step. Use the arrows to browse requests without leaving your draft. Press Escape to close the preview.

With more than one request, choose **View all** to see the full list, including requests beyond the first five. Search by chat title or filter by **Questions**, **Actions** or **Drafts**. Open a request to check its source. **Back to list** keeps your filter and search while you move between the list and the conversation. Search terms stay in this page and clear on refresh.

Choose **Go to question** or **Review action** to open the request in its original conversation. Choose **Back to draft** to keep writing where you left off. Without a draft, choose **Back to chat**. Close the return bar to stay in the current conversation.

If you leave a response unfinished, choose **Resume answer**, **Resume reason** or **Resume edit** in **Waiting for you**. When an action has **2 drafts**, select it to choose which one to keep writing. The preview shows the original request and keeps your drafts private. Opening a draft never sends it or approves an action.

Studio can recover eligible answers after a refresh in the same tab. Reasons and change requests stay on the open page and clear on refresh. After the agent continues, open the work record to see your saved answer or approval decision in context.

Choose **Review request** on a confirmation to compare the proposed change with your original message or the task goal and step. Expand a long message to read it in full. If some details are hidden, check the scope before you decide. **Back to confirmation** returns to your unsent reason.

If the agent picked the wrong target, choose **Request changes** when available. Describe what to change and choose **Decline and send**. The original operation is declined. The agent receives your instruction in the same conversation. If it proposes another write, review it and decide again. For a revised proposal using the same tool, **Review request** shows your instruction and compares the visible values with the previous proposal.

In a follow-up, open **1 earlier change included** above the reply to see which request the agent received as background. Choose **Action history** to check the original proposal and your decision. This applies to recent changes in the same chat. Each new write still needs approval.

If the agent proposed the same action again in response to your change, **Action history** brings the original and its revisions together. Select a proposal to see the fields, your decision and any confirmed result. Use the arrow keys to move between proposals. **Tool information** reveals the underlying tool and field names. Reviewing a proposal never runs it.

**Add a reason** saves a note in the decision record. It does not send instructions to the model. Unsent edits stay on the open page and clear on refresh.

After you decide, **Action history** shows your choice and any matching execution receipt separately. Allowing an action does not guarantee it succeeded. A declined action ends at your decision.

In a completed task, choose **View task result** and expand **Your answers and decisions**. If the task only involved questions or only involved confirmations, the heading names just that kind of record. You can check which questions you answered or skipped, why you allowed or declined an action, and whether an allowed action succeeded. Expand the action name to see any recorded details. **View reply** takes you to that step’s response. **Back to record** returns to your place without submitting anything.

This summary covers the attempts that produced the displayed replies. Opening a quoted step narrows the summary to that step. Use **Evidence** to review records from an earlier attempt or a replaced plan.

### Generate an image in Studio

After configuring the official OpenAI connection with an API key or the local vault reference above, open **Generate an image** in the Chat composer. Describe the image and choose **Generate image**. OpenAI receives the description you enter here. You can close the panel and keep writing while the request runs in the open tab.

The preview shows the 1024 × 1024 JPEG, its original description and model. Choose **Download image** or **Attach to draft**. Send the draft using an image-capable chat model to save the attachment in the conversation. Reopen a sent image to inspect its description and model. If you refresh after generation completes, Studio can reopen the saved preview in the same tab while the attachment is still staged.

To change a picture you already sent, open it in its conversation and choose **Edit this image**. Enter a change such as “make the cup white” and choose **Generate edit**. Switch between **Original** and **Edited** to compare. You can download the edit or attach it to your draft. When you reopen a sent edit, **View original** takes you back to the exact picture it used.

### Review how an answer came together

Choose **More → View activity** under a reply. The canvas opens that turn. Check what the assistant asked, what you answered, which changes you requested and which actions actually ran. Choose **Action history** to compare proposals. Expand a source to inspect the saved passage and, where available, open its retrieval record or add it to your next question.

In a longer conversation, open the question at the top of **Activity**. Search by your original prompt, a clarification or a change you requested. **Questions and confirmations** narrows the list to turns that involved you. Use **Enter** for the first match or select one with the arrow keys. Use **All steps** to see the full sequence, including preparation and tool calls.

Choose **Show in chat** to go to the reply and **Back to activity** to return. If the assistant is waiting for your input, the button takes you to the pending question or confirmation. Your draft stays in place. If part of an older record cannot be loaded, use **Retry** to read it again without repeating the action.

### Reuse an answer you gave

When the assistant asks who a report is for, your answer stays with the original question. To refer to it later in the same chat, select **Use my answer** below your answer, in its citation, or in **Activity**. Your draft stays editable. Choose **Review question sources** to check the question, your words, and the time you answered. For long answers, the preview shows the first 1,200 characters and labels the excerpt. Remove it with the close button or send your follow-up when ready.

If the audience changes, choose **Update answer** on the original question. A quote already in your draft still points to your original words. Open **Review question sources** and select **Use latest answer** to replace just that quote. To ask what changed, select both **Quote original answer** and **Quote latest answer** and send them together.

If you changed your answer several times, open **Answer history** from the original question or the history icon on any update. Select two answers to highlight what changed. **Quote selected answers** adds the verified excerpts to your draft in chronological order. To bring back an earlier answer, select it alone and choose **Reuse as update**. Review the text before choosing **Update and reply**. Canceling keeps the current answer and your draft intact.

To see how the assistant responded each time, select two answers with completed replies and choose **Compare AI replies**. Each pane shows your answer above the reply it received. On a phone, swipe or use the tabs to switch sides. Use **Highlight differences** to toggle word highlights when available. Choose **Quote both replies** or **Select passages** to ask a follow-up. Nothing is sent until you send the draft.

From an older reply, expand **Updated answers in context**. If you changed an answer again, **Compare with latest** preselects the answer that was in that reply’s context and the most recent one. Going back from the comparison preserves both selections.

Expand the quoted answer in your sent message and select **View original question** or **View update** to read the exact message you quoted. **Back to question** returns you to the follow-up. If you revise the follow-up, choose **Reuse sources** to include the answer again. A quoted answer supplies context only. Any action that requires your approval still needs a separate decision.

### Find an earlier message

To rename a conversation on desktop, select its pencil in the sidebar or focus its row and press **F2**. On mobile, choose **Rename** above the list, then tap a conversation. Save with the check button or **Enter**, or cancel with **Escape**. You can rename another conversation while keeping your current draft open. Search will find it by the new name.

Open **Search or jump to** in the top bar, or press **⌘K** on Mac or **Ctrl+K** on Windows and Linux. Enter a few words from a conversation. Each matching message shows the speaker, the thread title and the surrounding words. Choose a result to read it in the original conversation. You can keep typing in your draft after closing search.

Choose **More → Save reply** under a saved answer to download it as Word or Markdown. The file includes the sources cited in that answer. In Word, a citation number jumps to its source entry. If you save a stopped or failed reply, the file identifies it as incomplete.

To follow up on a specific passage, select text in a completed reply and choose **Quote selection**. You can also open **More → Quote reply** beneath the answer to select a sentence with the keyboard or adjust a longer passage. The quote stays in your draft until you send your question. Its source link takes you back to the original words.

If a reply gets a detail wrong, select the words and choose **Correct passage**. You can also select them under **More → Quote reply**. If Saturday and Sunday both say “2 pm”, select the second “2 pm” and check the highlight next to Sunday. Describe the change, then choose **Correct and reply**. This sends a separate request and leaves your message draft in place. Select up to 1,200 characters and describe the change in up to 2,000 characters.

The original reply stays in the conversation. Expand the quoted passage above your correction to return to the exact words. When the new reply is ready, choose **Compare replies** to review what actually changed and inspect each reply’s sources. On a phone, switch between **Original reply** and **New reply**.

When you come back to an older reply, the correction count under it opens **Correction history**. Each entry shows what you asked to change and which reply you were editing. Compare a pair or open the new reply, then choose **Back to original reply** to return. The history includes later edits to a corrected reply, so you can follow several changes from the first answer.

If a draft quotes words you corrected in the original conversation, **Correction available** appears beside that quote. For the book club example, only the Sunday quote gets a notice when you change Sunday’s time. Choose **Use new reply** to review a proposed selection or pick the words yourself. **Replace quote** checks the new passage and saves it in place. Your other quotes and draft text stay put. Nothing is sent until you choose **Send message**.

To keep an exact passage for later, select text in a completed reply and choose the bookmark icon, or choose **More → Save passage**. Bookmarks are shared with operators in this workspace. **Search → Saved** finds passages by the original words or conversation title. Open one to see the exact selection in context, then choose **Back to search results** to return. Removing a bookmark leaves the conversation and existing drafts intact.

To reuse saved words in another chat, choose **+ → Quote saved passages**. Choose up to four excerpts and select **Add to draft**. You can review the original sources before sending. Saving or selecting a passage never sends a message.

A quote from another chat can also show **Correction available**, even in a new chat. Open it to see where the change came from and compare the two replies without leaving your draft. If several corrections were made to those words, use the arrows to review each one. Replacing the quote leaves your bookmark and the original conversation untouched. If the check fails, choose **Retry correction check**.

Already sent the question? Expand the quote in your message, or open the citation number next to the claim in the reply. **Correction available** shows what changed in that passage. Choose **Compare replies** to read both versions, then **Quote new reply** to select the updated words. **Add quote** puts them in your current draft. You can edit the question before sending. The earlier message and its citations still show the words you used at the time.

To compare decisions from different conversations, choose **Select excerpts** in search. Select up to four messages across searches, then choose **Add to draft**. Open a selection to check the exact words or remove it before sending. Sending copies the selected words into the current conversation, where its readers can see them.

To check the wording before sending, expand a draft excerpt and choose **Review original**. Use the arrows to compare excerpts without closing the reader. Each keeps its reading position. Select a numbered source or its title to see the record behind that reply. The conversation title opens the original message in a new tab.

Choose **Adjust excerpt**, select the words you want, then **Use selection**. To quote one sentence, place the cursor in it and choose **Select sentence**. Include the entire citation number to keep the source. Only the current excerpt changes. Closing the reader without saving keeps your previous selection.

If an excerpt cannot be restored after a refresh, Studio shows its position, speaker and length. Retry that row or remove it before sending. Your question and other excerpts stay in place.

In the answer, select a citation to read the excerpt, its speaker and its original time. Follow the original message link to see those words in context. **Back to citation** returns to the reference you were reading.

To reuse an assistant excerpt from this chat, open its numbered citation, source row or the quote in your sent message. Choose **Ask about this excerpt**. Studio checks the original wording, adds it once and returns to your draft with your question intact. You decide when to send. After comparing two replies, look for **Original reply** and **New reply** to tell their sources apart.

When you quote a reply, include its numbered citation to keep the source within reach. Expand the quote in your draft, sent message or follow-up answer. Under **Cited in this passage**, choose a source to check the original question, saved excerpt and retrieval time. For a document, choose **Read in context** to see the highlighted passage. **Go back** returns to the same source. If the source belongs to this chat, **Add to question** puts it in your draft for review.

### Talk to your agent

With the official OpenAI connection configured, open **Studio → Chat** and select the waveform beside **Send**, then **Start call**. Live voice uses the current agent’s instructions and recent chat text. To take a turn, speak or choose **Interrupt reply**. The button also works with your microphone muted and keeps the call connected. If the connection briefly drops, Studio allows up to ten seconds for recovery. You can still hang up during that time.

The ring around the orb responds to your microphone level while Studio listens. When you speak over a reply, Studio marks your turn **Interrupted a reply** in the transcript. Selecting that turn keeps its label in your draft or source attachment.

During a call, choose **Highlight turn** beside either speaker, even while the words are still appearing. After hang-up, Studio checks the completed highlights for you. If the only highlighted reply was interrupted, the review opens with nothing checked. A call without highlights starts with every completed turn checked. You can change individual checkboxes or choose **Select highlights** to return to your marked turns.

**Add transcript to draft** puts the selected words into your editable message. **Attach as a source** uploads only the checked turns in a separate text excerpt so you can write a request such as “Turn these decisions into action items.” The excerpt includes the start time, voice model, speakers and turn numbers. You can reopen it from the sent message.

Choose **Edit transcript** on a turn to correct a misheard name or time. You can compare your edit with the original transcription, save it, or restore the original. Both the draft and source attachment use the selected wording and mark changed turns with **Edited by you**.

Closing the call panel stops the microphone immediately. Choose **Review voice transcript** in the composer to return to the completed turns. Starting a new call after a disconnect keeps the previous call and its selection separate. These temporary transcripts stay in the current tab and conversation. Add the parts you want to your draft or attach them before refreshing or closing the tab.

Live voice defaults to `gpt-realtime-2.1-mini`, with `gpt-transcribe` for input transcription. You can change them with `ALCUIN_REALTIME_MODEL` and `ALCUIN_REALTIME_TRANSCRIPTION_MODEL` independently of the conversation model.

### Work with sources

To write a report from a PDF you have sent in Chat, open the file in your message. Select the passage you want to use, choose **Ask about this excerpt**, and ask for a Canvas report with sources. When the report is ready, choose its title in the reply to open that document in Canvas. Open its numbered reference and choose **Read in document** to return to that occurrence, even when another page has the same wording. References to selected text carry the filename, recorded PDF page or page range, and saved excerpt into Markdown and Word downloads.

In an answer or Markdown Canvas document, open the numbered citation beside a claim. For a knowledge source, choose **Read in document** to see the cited words highlighted with the surrounding text. If Alcuin cannot locate them, you can still read the saved excerpt. On a phone, close the source sheet to return to the same line in the answer.

To check a claim against your files, attach a PDF, Word (.docx), TXT, or Markdown document and choose **Quote sources**. This adds an editable request for supporting quotations. After sending, choose **Find in attachment** beneath a blockquote in the answer. Select a file from that message to search its full extracted text. You can read the surrounding words, move between repeated passages and download the original. Newly uploaded PDFs show the original page number when available. TXT and Markdown also have a quick preview in the composer and chat history.

Choose **Ask about this passage** to bring the displayed occurrence into your next question. Your existing draft stays editable. When you send, the message records the selected words, their surrounding text, and the available PDF page numbers. Open the source beside your question to review it later. A same-tab refresh restores an unsent selection from its location in the original attachment.

When the Agent pauses for a clarification, choose **Go to question** near the composer. You can edit a suggestion or type your own answer. The regular composer keeps its own draft. Ordinary unsent answers can be restored after refreshing the same tab. Studio keeps recognized sensitive answers in memory and shows when a draft cannot survive a refresh. **Answer and continue** resumes the same run and leaves a timestamped receipt in the conversation.

Choose **Quote earlier reply** on the question to include a passage from this chat. Search the earlier questions and replies. If a schedule mentions the clock tower twice, the results show the morning meeting and the afternoon handover separately. Pick the one you mean, then choose **Select sentence** to include the whole instruction. In a long reply, use **Find in reply** (Ctrl or ⌘ + F) to move between matches.

**Change quote** reopens your selection. Removing the quote keeps your answer. Skipping sends neither. Before sending or later on the receipt, choose **Review original → View full reply** to read the highlighted passage in context. **Back to question** takes you back without submitting or changing either draft.

Your answer and the passage you selected can each have their own source number. For example, you might say the brief is for management and quote an earlier AI reply about the afternoon handover. Open the audience citation to see your answer. Open the time citation to check the earlier AI wording, then choose **View full reply** and **Back to citation**. **Ask about this excerpt** brings just that passage into your next question and keeps your draft. Only sources marked in the reply count as cited. You can still inspect the others under **Other sources**. An earlier AI reply may itself be wrong. Check its original sources before relying on it.

To compare evidence from earlier answers in the same conversation, open a web or knowledge citation and choose **Add to question**. You can select up to four excerpts. Use **Review question sources** to read them together before sending. The sent question keeps a copy of each excerpt. If the next answer cites one, its citation opens the excerpt with the original retrieval time. Open a numbered citation in a reply or Canvas document, then choose **View retrieval record**. For a source reused from a previous answer, choose **View original retrieval**. The record shows the question that prompted the search, its time and the saved excerpt. Choose **Read in context** on a recorded knowledge passage to highlight the cited words inside the imported text. **Show in conversation** takes you to the original question. **Back to previous position** returns to the same citation in the document, even after you inspect another document.

Operations Copilot is intentionally separate from Core. Run the optional example API with `uv run --project apps/api uvicorn examples.operations_copilot.app:app --reload --port 8000`; see [its README](examples/operations_copilot/README.md).

Public web search uses the bundled SearXNG service and does not require another API key. `pnpm dev` starts it at `http://localhost:9888`; keep `ALCUIN_SEARXNG_URL` pointed there for the locally run API. Quick search returns normalized, deduplicated snippets. Deep search additionally reads at most three validated public pages under strict byte, time, and output limits. Partial page reads and stale-cache fallback remain usable but are explicitly marked as degraded evidence.

Workspace knowledge uses the bundled Qdrant service at `http://localhost:6333` and Qwen `text-embedding-v3` through DashScope. Put `ALCUIN_DASHSCOPE_API_KEY` in the ignored local `.env`; Workspace-specific DashScope endpoints can be set with `ALCUIN_DASHSCOPE_HTTP_API_URL`. In **Agents → Knowledge**, upload TXT, Markdown, PDF, or DOCX files—or paste text—then bind the resulting source and publish the Agent version. Uploads are signature-checked, limited to 8 MiB, parsed without executing embedded content, and reduced to at most two million characters of canonical text; raw files are not persisted. `knowledge.search` fuses Qwen dense and sparse vectors only across the bound source IDs and active Workspace. Embedding requests are batched, bounded, validated, and never expose provider credentials or raw provider errors.

Run the complete verification suite with:

```bash
pnpm lint
pnpm build
pnpm test
pnpm test:e2e
```

Docker Compose provides the local PostgreSQL, Qdrant, and SearXNG dependencies. `pnpm dev` owns the complete local lifecycle; `pnpm dev:prepare` remains available when only infrastructure and migrations are needed.

## Development Workflow

```text
main
└── develop
    ├── feat/*
    ├── fix/*
    ├── refactor/*
    ├── docs/*
    └── chore/*
```

- `main` contains reviewed release-ready history and is protected.
- `develop` is the integration branch.
- All implementation work starts from `develop` on a short-lived branch.
- Pull requests target `develop`; release pull requests promote `develop` into `main`.

Read [CONTRIBUTING.md](CONTRIBUTING.md) before making changes.

## Technology Boundary

The current pre-alpha uses:

- **Backend:** Python, FastAPI, LangGraph, LangChain, SQLAlchemy
- **Frontend:** Next.js, React, TypeScript, Tailwind CSS
- **Data and retrieval:** PostgreSQL, Qdrant, SearXNG
- **Protocols:** MCP, SSE, OpenAPI
- **Operations:** Docker Compose and Alembic

Repository ports keep runtime and service code independent of connection and transaction details, but PostgreSQL 17 is the single implemented control-plane database. Redis, object storage, and OpenTelemetry integration remain roadmap items.

## Security

Please do not open public issues for security vulnerabilities. Follow the private reporting process in [SECURITY.md](SECURITY.md).

## License

A license will be selected before the first public release. Until then, all rights are reserved.
