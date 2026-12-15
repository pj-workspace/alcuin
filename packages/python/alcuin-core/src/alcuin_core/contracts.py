"""Stable, framework-neutral contracts shared across Alcuin packages."""

from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Mapping
from datetime import datetime, timezone
from enum import StrEnum
from typing import Annotated, Any, Literal
from urllib.parse import quote, urlsplit

from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError
from pydantic import BaseModel, ConfigDict, Field, HttpUrl, field_validator, model_validator

from .customization import AgentRuleBinding, AgentSkillBinding


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class EventType(StrEnum):
    RUN_STARTED = "run.started"
    CONTEXT_COMPACTION_STARTED = "context.compaction.started"
    CONTEXT_COMPACTION_COMPLETED = "context.compaction.completed"
    CONTEXT_COMPACTION_FAILED = "context.compaction.failed"
    CONTEXT_ASSEMBLED = "context.assembled"
    REASONING_DELTA = "reasoning.delta"
    MESSAGE_DELTA = "message.delta"
    TOOL_REQUESTED = "tool.requested"
    TOOL_COMPLETED = "tool.completed"
    APPROVAL_REQUIRED = "approval.required"
    APPROVAL_DECIDED = "approval.decided"
    INPUT_REQUIRED = "input.required"
    INPUT_ANSWERED = "input.answered"
    ARTIFACT_UPDATED = "artifact.updated"
    CITATION_CREATED = "citation.created"
    RUN_COMPLETED = "run.completed"
    RUN_FAILED = "run.failed"
    RUN_CANCEL_REQUESTED = "run.cancel_requested"
    RUN_CANCELLED = "run.cancelled"


class ReasoningEffort(StrEnum):
    NONE = "none"
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"
    XHIGH = "xhigh"
    MAX = "max"


class ModelBinding(StrictModel):
    provider: str = "openai-compatible"
    model: str = "gpt-4.1-mini"
    credential_ref: str | None = None

    @model_validator(mode="after")
    def validate_credential_ref(self) -> "ModelBinding":
        if self.credential_ref and not self.credential_ref.startswith("secret://"):
            raise ValueError("credential_ref must use the secret:// scheme")
        return self


class AgentIdentity(StrictModel):
    name: str = Field(min_length=2, max_length=80)
    description: str = Field(default="", max_length=400)
    icon: str = "spark"


class RuntimeBinding(StrictModel):
    adapter: str = "langgraph-react"
    max_steps: int = Field(default=8, ge=1, le=32)


class ApprovalPolicy(StrictModel):
    mutating_tools: Literal["ask", "deny", "auto"] = "ask"
    external_side_effects: Literal["ask", "deny", "auto"] = "ask"


class AgentDefinition(StrictModel):
    schema_version: str = "2026-08-28"
    identity: AgentIdentity
    instructions: str = Field(min_length=8, max_length=20_000)
    model: ModelBinding = Field(default_factory=ModelBinding)
    extensions: list[str] = Field(default_factory=list)
    tools: list[str] = Field(default_factory=list)
    knowledge: list[str] = Field(default_factory=list)
    skills: list[AgentSkillBinding] = Field(default_factory=list, max_length=32)
    rules: list[AgentRuleBinding] = Field(default_factory=list, max_length=64)
    runtime: RuntimeBinding = Field(default_factory=RuntimeBinding)
    policies: ApprovalPolicy = Field(default_factory=ApprovalPolicy)
    context_policy: dict[str, Any] = Field(default_factory=dict)
    output_schema: dict[str, Any] = Field(default_factory=lambda: {"type": "artifact"})
    starter_prompts: list[str] = Field(default_factory=list, max_length=6)

    @model_validator(mode="after")
    def validate_customization_bindings(self) -> "AgentDefinition":
        skill_ids = [binding.skill_version_id for binding in self.skills]
        if len(skill_ids) != len(set(skill_ids)):
            raise ValueError("Agent Skill version bindings must be unique")
        rule_ids = [binding.rule_version_id for binding in self.rules]
        if len(rule_ids) != len(set(rule_ids)):
            raise ValueError("Agent Rule version bindings must be unique")
        return self


class AgentCreate(StrictModel):
    slug: str = Field(pattern=r"^[a-z][a-z0-9-]{2,63}$")
    definition: AgentDefinition


class AgentVersionCreate(StrictModel):
    definition: AgentDefinition


class MessageSearchRequest(StrictModel):
    thread_id: str | None = Field(default=None, min_length=1, max_length=200, pattern=r"^[^\x00]+$", strict=True)
    quotable_only: bool = Field(default=False, strict=True)
    query: str = Field(min_length=1, max_length=200)

    @field_validator("thread_id")
    @classmethod
    def require_supplied_thread_id(cls, value: str | None) -> str:
        if value is None or not value.strip():
            raise ValueError("thread_id must identify a thread when supplied")
        return value


class MessageReferenceInput(StrictModel):
    """Half-open Unicode code point offsets in the saved public text parts."""

    thread_id: str = Field(min_length=1, max_length=200, pattern=r"^[^\x00]+$", strict=True)
    run_id: str = Field(min_length=1, max_length=200, pattern=r"^[^\x00]+$", strict=True)
    role: Literal["user", "assistant"]
    start: int = Field(ge=0, lt=2**31, strict=True)
    end: int = Field(gt=0, lt=2**31, strict=True)

    @model_validator(mode="after")
    def validate_range(self) -> "MessageReferenceInput":
        if not 0 < self.end - self.start <= 1200:
            raise ValueError("Select between 1 and 1200 characters")
        return self


class ReplySelection(MessageReferenceInput):
    role: Literal["assistant"]
    excerpt: str = Field(min_length=1, max_length=1200, strict=True)

    @model_validator(mode="after")
    def validate_excerpt(self) -> "ReplySelection":
        if len(self.excerpt) != self.end - self.start or not self.excerpt.strip():
            raise ValueError("Excerpt does not match the selected range")
        return self


class ReplyCorrection(StrictModel):
    type: Literal["reply_correction"] = "reply_correction"
    run_id: str = Field(min_length=1, max_length=200, strict=True)


class MessageReference(MessageReferenceInput):
    type: Literal["message_reference"]
    thread_title: str = Field(max_length=300, strict=True)
    created_at: str = Field(min_length=1, max_length=80, strict=True)
    excerpt: str = Field(min_length=1, max_length=1200, strict=True)

    @model_validator(mode="after")
    def validate_excerpt(self) -> "MessageReference":
        if len(self.excerpt) != self.end - self.start or not self.excerpt.strip():
            raise ValueError("Excerpt does not match the selected range")
        return self


QUESTION_REVISION_EXCERPT_CHARS = 240


class QuestionRevision(StrictModel):
    type: Literal["question_revision"] = "question_revision"
    run_id: str = Field(min_length=1, max_length=200, strict=True)
    excerpt: str = Field(min_length=1, max_length=QUESTION_REVISION_EXCERPT_CHARS, strict=True)

    @classmethod
    def from_question(cls, run_id: str, question: str) -> "QuestionRevision":
        excerpt = " ".join(question.split())
        if len(excerpt) > QUESTION_REVISION_EXCERPT_CHARS:
            excerpt = excerpt[:QUESTION_REVISION_EXCERPT_CHARS - 1] + "…"
        return cls(run_id=run_id, excerpt=excerpt)


class MessageCitationMarker(StrictModel):
    """Half-open Unicode code point offsets relative to the containing excerpt or reading window."""

    start: int = Field(ge=0, strict=True)
    end: int = Field(gt=0, strict=True)
    citation_id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$", strict=True)


class SavedMessageReference(MessageReference):
    """Only the server may add source-relative marker spans to a saved quote."""

    citation_markers: list[MessageCitationMarker] | None = None

    @model_validator(mode="after")
    def validate_markers(self) -> "SavedMessageReference":
        if self.citation_markers is None:
            return self
        if self.role != "assistant":
            raise ValueError("Only assistant excerpts can have citation markers")
        cursor = 0
        for marker in self.citation_markers:
            if (not cursor <= marker.start < marker.end <= len(self.excerpt)
                    or self.excerpt[marker.start:marker.end] != f"[[cite:{marker.citation_id}]]"):
                raise ValueError("Citation marker does not match the selected text")
            cursor = marker.end
        return self


class MessageReferenceContext(StrictModel):
    reference: MessageReference
    before: str = Field(max_length=800)
    after: str = Field(max_length=800)
    has_earlier: bool
    has_later: bool
    citation_markers: list[MessageCitationMarker] = Field(default_factory=list)
    context_markers: list[MessageCitationMarker] = Field(
        default_factory=list, description="Unicode code point spans within before + reference.excerpt + after.",
    )


class MessageSearchResult(StrictModel):
    start: int
    end: int
    thread_id: str
    thread_title: str
    run_id: str
    role: Literal["user", "assistant"]
    excerpt: str
    created_at: str


class ThreadCreate(StrictModel):
    agent_id: str | None = None
    agent_version_id: str | None = None
    title: str | None = Field(default=None, max_length=120)
    context: dict[str, Any] = Field(default_factory=dict)


class ThreadBranchCreate(StrictModel):
    run_id: str = Field(min_length=1, max_length=128)
    request_id: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")


class ThreadTitleUpdate(StrictModel):
    title: str = Field(min_length=1, max_length=120)
    expected_title: str

    @field_validator("title")
    @classmethod
    def single_line_title(cls, value: str) -> str:
        if not value.strip() or any(
            unicodedata.category(char) in {"Cc", "Cs", "Zl", "Zp"} for char in value
        ):
            raise ValueError("Provide a non-empty, single-line title")
        return value.strip()


class AttachmentDocumentMetadata(StrictModel):
    format: Literal["txt", "markdown", "pdf", "docx"]
    page_count: int | None = Field(default=None, ge=1)
    extracted_chars: int = Field(ge=1)


class ImageGenerationSource(StrictModel):
    provider: Literal["openai"]
    model: str
    prompt: str = Field(min_length=1, max_length=4000)


class EditedImageSource(StrictModel):
    attachment_id: str
    thread_id: str
    name: str = Field(min_length=1, max_length=180)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class ImageEditGenerationSource(ImageGenerationSource):
    source: EditedImageSource


class AttachmentResource(StrictModel):
    id: str
    workspace_id: str
    name: str = Field(min_length=1, max_length=180)
    media_type: str = Field(min_length=1, max_length=160)
    kind: Literal["image", "document"]
    size_bytes: int = Field(gt=0)
    status: Literal["ready"] = "ready"
    document: AttachmentDocumentMetadata | None = None
    generation: ImageEditGenerationSource | ImageGenerationSource | None = None
    created_at: str
    expires_at: str

    @model_validator(mode="after")
    def validate_document_metadata(self) -> "AttachmentResource":
        if self.kind == "document" and self.document is None:
            raise ValueError("document attachments require document metadata")
        if self.kind == "image" and self.document is not None:
            raise ValueError("image attachments cannot include document metadata")
        if self.kind != "image" and self.generation is not None:
            raise ValueError("only image attachments can have image generation metadata")
        return self


class ArtifactResource(StrictModel):
    """Latest public projection of a Workspace-scoped editable Artifact."""

    id: str
    workspace_id: str
    thread_id: str
    source_run_id: str
    title: str = Field(min_length=1, max_length=200)
    kind: str = Field(
        default="document",
        min_length=1,
        max_length=80,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]*$",
    )
    content_type: Literal["text/markdown", "text/plain", "application/json", "text/html"] = (
        "text/markdown"
    )
    version: int = Field(ge=1)
    content: str = Field(max_length=500_000)
    created_at: str
    updated_at: str


class ArtifactUpdate(StrictModel):
    """Optimistic edit against the latest Artifact projection."""

    expected_version: int = Field(ge=1)
    title: str | None = Field(default=None, min_length=1, max_length=200)
    content: str | None = Field(default=None, max_length=500_000)

    @model_validator(mode="after")
    def validate_changes(self) -> "ArtifactUpdate":
        if self.title is None and self.content is None:
            raise ValueError("an Artifact update requires title or content")
        if self.title is not None and not self.title.strip():
            raise ValueError("Artifact title cannot be blank")
        return self


class RequestedToolCall(StrictModel):
    name: str = Field(min_length=1, max_length=200)
    arguments: dict[str, Any] = Field(default_factory=dict)
    extension_manifest_id: str = Field(pattern=r"^[a-z][a-z0-9.-]{2,127}$")
    ui_block_id: str = Field(pattern=r"^[a-z][a-z0-9-]{1,63}$")

    @model_validator(mode="after")
    def validate_size(self) -> "RequestedToolCall":
        if len(json.dumps(self.arguments, ensure_ascii=False, default=str)) > 32_000:
            raise ValueError("requested tool arguments exceed 32000 characters")
        return self


def attachment_passage_locator(part: Mapping[str, Any]) -> str:
    return f"attachment://{part['attachment_id']}/passage/{part['start']}-{part['end']}"


def human_answer_locator(thread_id: str, run_id: str, input_id: str) -> str:
    path = "/".join(quote(value, safe="") for value in (thread_id, run_id, input_id))
    return f"answer://{path}"


def answer_quote_locator(thread_id: str, run_id: str, input_id: str) -> str:
    """Identify a clarification's quote without disclosing its source selection."""
    path = "/".join(quote(value, safe="") for value in (thread_id, run_id, input_id))
    return f"conversation://answer-quote/{path}"


def citation_locator_kind(locator: str) -> str | None:
    """Classify a recorded locator without connecting to it or resolving DNS."""
    if len(locator) > 4096 or "\\" in locator or any(
        char.isspace() or ord(char) < 32 or ord(char) == 127 for char in locator
    ):
        return None
    try:
        url = urlsplit(locator)
        if not url.hostname or url.username is not None or url.password is not None:
            return None
        if url.scheme in {"http", "https"}:
            _ = url.port  # Reject malformed/out-of-range ports.
            return "web"
        if url.scheme == "attachment" and re.fullmatch(r"attachment://[A-Za-z0-9_-]+/passage/[0-9]+-[0-9]+", locator):
            return "attachment"
        if url.scheme == "knowledge" and url.path.strip("/") and not url.query and url.port is None:
            return "knowledge"
    except ValueError:
        pass
    return None


CONTIGUOUS_CHUNK_SCHEME = "contiguous-v1"


def citation_reference_metadata(raw: dict[str, Any], kind: str) -> dict[str, Any]:
    """Project only bounded values suitable for a stored citation excerpt."""
    metadata: dict[str, Any] = {"kind": kind}
    if kind == "knowledge" and "chunk_scheme" in raw:
        metadata["chunk_scheme"] = (
            CONTIGUOUS_CHUNK_SCHEME if raw["chunk_scheme"] == CONTIGUOUS_CHUNK_SCHEME else "unsupported"
        )
    for key in ("source_id", "document_id"):
        value = raw.get(key)
        if isinstance(value, str) and 0 < len(value) <= 200 and not value.lstrip().lower().startswith("data:"):
            metadata[key] = value
    for key in ("chunk_index", "page_number", "page_end", "page"):
        value = raw.get(key)
        if type(value) is int and 0 <= value <= 2**31 - 1:
            metadata[key] = value
    if isinstance(raw.get("degraded"), bool):
        metadata["degraded"] = raw["degraded"]
    uri = raw.get("source_uri")
    if isinstance(uri, str) and citation_locator_kind(uri):
        metadata["source_uri"] = uri
    return metadata


class CitationReferenceInput(StrictModel):
    run_id: str = Field(min_length=1, max_length=200, pattern=r"^\S+$", strict=True)
    event_id: str = Field(min_length=1, max_length=200, pattern=r"^\S+$", strict=True)


class AnswerUpdate(CitationReferenceInput):
    """Server-resolved target. The new answer lives in the accompanying text part."""

    type: Literal["answer_update"] = "answer_update"
    input_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,200}$", strict=True)
    question: str = Field(min_length=1, max_length=500, strict=True)


class CitationReference(CitationReferenceInput):
    type: Literal["citation_reference"]
    citation_id: str | None = Field(max_length=128, pattern=r"^[A-Za-z0-9_-]+$", strict=True)
    source: str = Field(min_length=1, max_length=120, strict=True)
    label: str = Field(min_length=1, max_length=300, strict=True)
    locator: str = Field(min_length=1, max_length=4096, strict=True)
    snippet: str = Field(min_length=1, max_length=1200, strict=True)
    retrieved_at: str = Field(min_length=1, max_length=100, strict=True)
    metadata: dict[str, Any]

    @model_validator(mode="after")
    def validate_snapshot(self) -> "CitationReference":
        if self.metadata.get("kind") == "human_answer":
            # Private receipts are valid only as structured snapshots. They
            # must never become generally accepted source URLs.
            fields = {"kind", "thread_id", "run_id", "input_id", "question", "answered_at"}
            updated = "original_run_id" in self.metadata
            if updated:
                fields.update({"original_run_id", "original_event_id"})
            if (self.metadata.keys() - {"truncated"} != fields
                    or self.metadata.get("truncated", True) is not True
                    or any(not isinstance(self.metadata[key], str) for key in fields)):
                raise ValueError("Invalid human answer metadata")
            ids = [self.metadata[key] for key in ("thread_id", "run_id", "input_id")]
            if updated:
                if self.metadata["original_run_id"] == self.metadata["run_id"]:
                    raise ValueError("An answer update must reference a different run")
                ids.extend([self.metadata["original_run_id"], self.metadata["original_event_id"]])
            question = self.metadata["question"]
            if (any(not re.fullmatch(r"[A-Za-z0-9_-]{1,200}", value) for value in ids)
                    or self.locator != human_answer_locator(*ids[:3])
                    or self.source != "human_answer" or not re.fullmatch(r"s[1-9][0-9]*", self.citation_id or "")
                    or self.retrieved_at != self.metadata["answered_at"]
                    or datetime.fromisoformat(self.retrieved_at).tzinfo is None
                    or not question.strip() or len(question) > 500 or self.label != question[:300]
                    or question.lstrip().casefold().startswith("data:") or not self.snippet.strip()
                    or ("truncated" in self.metadata and len(self.snippet) != 1200)):
                raise ValueError("Invalid human answer snapshot")
            return self
        kind = citation_locator_kind(self.locator)
        if not kind or not self.snippet.strip() or self.metadata.get("kind", kind) != kind:
            raise ValueError("Invalid citation locator, kind or excerpt")
        if any(value.lstrip().casefold().startswith("data:") for value in (self.source, self.retrieved_at)):
            raise ValueError("Inline data cannot identify a citation source or retrieval time")
        if self.metadata != citation_reference_metadata(self.metadata, kind):
            raise ValueError("Invalid citation metadata")
        return self


class CitationPassage(StrictModel):
    before: str = Field(max_length=400)
    excerpt: str = Field(min_length=1, max_length=1200)
    after: str = Field(max_length=400)


class CitationOriginTaskStep(StrictModel):
    title: str
    goal: str


class CitationOrigin(StrictModel):
    reference: CitationReference
    question: str
    task_step: CitationOriginTaskStep | None = None
    hops: int = Field(ge=0)


class ArtifactSelection(StrictModel):
    """Half-open UTF-16 code unit offsets in an immutable Markdown snapshot."""

    start: int = Field(ge=0, lt=100_000, strict=True)
    end: int = Field(gt=0, le=100_000, strict=True)

    @model_validator(mode="after")
    def validate_range(self) -> "ArtifactSelection":
        if not 0 < self.end - self.start <= 16_384:
            raise ValueError("Select between 1 and 16384 UTF-16 code units")
        return self

    def selected_text(self, content: str, content_type: str) -> str:
        if content_type != "text/markdown":
            raise ValueError("Only Markdown documents support passage rewrites")
        encoded = content.encode("utf-16-le")
        if self.end * 2 > len(encoded):
            raise ValueError("Selection exceeds the saved document")
        try:
            text = encoded[self.start * 2:self.end * 2].decode("utf-16-le")
        except UnicodeDecodeError as exc:
            raise ValueError("Selection splits a Unicode character") from exc
        if not text.strip():
            raise ValueError("Select a passage containing text")
        return text


class ArtifactReferenceInput(StrictModel):
    artifact_id: str = Field(min_length=1, max_length=200)
    expected_version: int = Field(gt=0, strict=True)
    selection: ArtifactSelection | None = None


PASSAGE_MATCH_CHARS = 16_384
PASSAGE_CONTEXT_CHARS = 240
PASSAGE_SOURCE_CHARS = 500_000


class PassageReferenceInput(StrictModel):
    attachment_id: str = Field(min_length=1, max_length=200, strict=True)
    start: int = Field(ge=0, lt=PASSAGE_SOURCE_CHARS, strict=True)
    end: int = Field(gt=0, le=PASSAGE_SOURCE_CHARS, strict=True)

    @model_validator(mode="after")
    def validate_range(self) -> "PassageReferenceInput":
        if self.end <= self.start:
            raise ValueError("passage end must follow start")
        return self


class AttachmentPassage(PassageReferenceInput):
    type: Literal["attachment_passage"]
    name: str = Field(min_length=1, max_length=512, strict=True)
    source_message_id: str = Field(min_length=1, max_length=200, strict=True)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$", strict=True)
    before: str = Field(max_length=PASSAGE_CONTEXT_CHARS, strict=True)
    match: str = Field(min_length=1, max_length=PASSAGE_MATCH_CHARS, strict=True)
    after: str = Field(max_length=PASSAGE_CONTEXT_CHARS, strict=True)
    page_start: int | None = Field(ge=1, strict=True)
    page_end: int | None = Field(ge=1, strict=True)


class RunCreate(StrictModel):
    corrects_reply: ReplySelection | None = None
    updates_answer: CitationReferenceInput | None = None
    revises_run_id: str | None = Field(default=None, min_length=1, max_length=200, strict=True)
    followup_to_run_id: str | None = Field(default=None, min_length=1, max_length=200)
    followup_delivery: Literal["after_reply"] | None = None
    message_references: list[MessageReferenceInput] = Field(default_factory=list, max_length=4)
    citation_references: list[CitationReferenceInput] = Field(default_factory=list, max_length=4)
    passage_reference: PassageReferenceInput | None = None
    input: str = Field(default="", max_length=40_000)
    attachment_ids: list[str] = Field(default_factory=list, max_length=4)
    artifact_references: list[ArtifactReferenceInput] = Field(default_factory=list, max_length=1)
    thinking: bool | None = None
    provider_override: Literal["deepseek", "openai-compatible"] | None = None
    model_override: str | None = Field(
        default=None,
        min_length=1,
        max_length=200,
        pattern=r"^[A-Za-z0-9][A-Za-z0-9._:/-]*$",
    )
    reasoning_effort: ReasoningEffort | None = None
    web_query: str | None = Field(default=None, min_length=1, max_length=500)
    requested_tool: RequestedToolCall | None = None

    @model_validator(mode="after")
    def validate_content(self) -> "RunCreate":
        if self.corrects_reply is not None:
            self.input = self.input.strip()
            if (not 1 <= len(self.input) <= 2_000 or "\x00" in self.input
                    or self.input.casefold().startswith("data:")
                    or self.updates_answer or self.revises_run_id or self.followup_to_run_id
                    or self.requested_tool or self.web_query or self.attachment_ids
                    or self.message_references or self.citation_references
                    or self.passage_reference or self.artifact_references):
                raise ValueError("Reply corrections require only 1 to 2000 characters of plain text")
        if self.updates_answer is not None:
            self.input = self.input.strip()
            if "\x00" in self.updates_answer.run_id or "\x00" in self.updates_answer.event_id:
                raise ValueError("Invalid answer pointer")
            if (not 1 <= len(self.input) <= 4_000 or "\x00" in self.input
                    or self.input.casefold().startswith("data:")
                    or self.revises_run_id or self.followup_to_run_id or self.requested_tool or self.web_query
                    or self.attachment_ids or self.message_references or self.citation_references
                    or self.passage_reference or self.artifact_references):
                raise ValueError("Answer updates require only 1 to 4000 characters of plain text")
        if self.revises_run_id is not None and (not self.input.strip() or self.requested_tool or self.followup_to_run_id):
            raise ValueError("question revisions require explicit text in a regular run")
        if self.web_query is not None and (not self.web_query.strip() or not self.input.strip() or self.requested_tool):
            raise ValueError("web_query requires a standalone query and a regular text message")
        if self.followup_delivery is not None and self.followup_to_run_id is None:
            raise ValueError("followup_delivery requires followup_to_run_id")
        if self.followup_to_run_id is not None and (not self.input.strip() or self.requested_tool):
            raise ValueError("follow-ups require explicit text in a regular run")
        if self.message_references:
            if not self.input.strip() or self.requested_tool:
                raise ValueError("message references require an explicit question in a regular run")
            pointers = {(ref.thread_id, ref.run_id, ref.role, ref.start, ref.end)
                        for ref in self.message_references}
            if len(pointers) != len(self.message_references):
                raise ValueError("message references must be unique")
        if self.citation_references:
            if not self.input.strip() or self.requested_tool:
                raise ValueError("citation references require an explicit question in a regular run")
            if len({(ref.run_id, ref.event_id) for ref in self.citation_references}) != len(self.citation_references):
                raise ValueError("citation references must be unique")
        if self.passage_reference and (not self.input.strip() or self.requested_tool):
            raise ValueError("passage references require an explicit instruction in a regular run")
        if self.artifact_references and not self.input.strip():
            raise ValueError("artifact references require an explicit instruction")
        if self.artifact_references and self.requested_tool:
            raise ValueError("requested tool runs cannot include artifact references")
        if not self.input.strip() and not self.attachment_ids and not self.requested_tool:
            raise ValueError("a run requires text, an attachment, or a requested tool")
        if self.requested_tool and self.attachment_ids:
            raise ValueError("requested tool runs cannot include attachments")
        if len(self.attachment_ids) != len(set(self.attachment_ids)):
            raise ValueError("attachment_ids must be unique")
        return self


class KnowledgeSourceCreate(StrictModel):
    name: str = Field(min_length=2, max_length=100)
    description: str = Field(default="", max_length=500)


class KnowledgeDocumentCreate(StrictModel):
    title: str = Field(min_length=1, max_length=200)
    content: str = Field(min_length=1, max_length=2_000_000)
    source_uri: str | None = Field(default=None, max_length=2_000)
    metadata: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_document(self) -> "KnowledgeDocumentCreate":
        if not self.content.strip():
            raise ValueError("knowledge document content cannot be blank")
        metadata_size = len(
            json.dumps(self.metadata, ensure_ascii=False, separators=(",", ":")).encode(
                "utf-8"
            )
        )
        if metadata_size > 16_384:
            raise ValueError("knowledge document metadata must be 16 KiB or smaller")
        return self


class ApprovalDecision(StrictModel):
    decision: Literal["approved", "denied"]
    note: str | None = Field(default=None, max_length=500)
    correction: str | None = Field(default=None, min_length=1, max_length=500)

    @field_validator("correction", mode="before")
    @classmethod
    def trim_correction(cls, value: Any) -> str:
        if not isinstance(value, str) or "\x00" in value:
            raise ValueError("Provide text when requesting a correction")
        return value.strip()

    @model_validator(mode="after")
    def validate_correction(self) -> "ApprovalDecision":
        if self.correction is not None and self.decision != "denied":
            raise ValueError("Only a denial can include a correction")
        return self


class ExecutionEvent(StrictModel):
    id: str
    run_id: str
    sequence: int
    type: EventType
    timestamp: str
    payload: dict[str, Any]


PUBLIC_RUN_FAILURE_CODES = (
    "provider_output_limit", "provider_content_filtered", "provider_empty_output",
    "provider_incomplete_stream", "provider_response_failed", "runtime_interrupted",
    "input_resume_failed", "approval_resume_failed", "tool_failed",
)


class ThreadDetail(StrictModel):
    """Conversation log with a bounded recent-source projection, not full Run traces."""

    thread: dict[str, Any]
    messages: list[dict[str, Any]]
    runs: list[dict[str, Any]]
    citation_events: list[ExecutionEvent] = Field(default_factory=list, max_length=6_400)
    approval_events: list[ExecutionEvent] = Field(default_factory=list, max_length=6_400)
    correction_context_events: list[ExecutionEvent] = Field(default_factory=list, max_length=50)
    input_events: list[ExecutionEvent] = Field(default_factory=list, max_length=400)
    failure_events: list[ExecutionEvent] = Field(default_factory=list, max_length=50)
    web_lookup_events: list[ExecutionEvent] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def validate_citation_scope(self) -> "ThreadDetail":
        run_ids = {run.get("id") for run in self.runs}
        if any(
            event.type != EventType.CITATION_CREATED or event.run_id not in run_ids
            for event in self.citation_events
        ):
            raise ValueError("Thread evidence must contain only this Thread's Run citations")
        if any(
            event.type not in {EventType.APPROVAL_REQUIRED, EventType.APPROVAL_DECIDED, EventType.TOOL_COMPLETED}
            or event.run_id not in run_ids
            for event in self.approval_events
        ):
            raise ValueError("Thread decisions must contain only this Thread's approval records")
        for event in self.correction_context_events:
            if (event.type != EventType.CONTEXT_ASSEMBLED or event.run_id not in run_ids
                    or not event.payload or event.payload.keys() - {"approval_corrections", "answer_updates"}):
                raise ValueError("Invalid Thread adjustment event")
            for name, refs in event.payload.items():
                updates = name == "answer_updates"
                keys = {"run_id", "source_run_id", "input_id"} if updates else {"run_id", "approval_id", "event_id"}
                if not isinstance(refs, list) or not 1 <= len(refs) <= (8 if updates else 6):
                    raise ValueError("Invalid Thread adjustment count")
                for ref in refs:
                    if (not isinstance(ref, dict) or ref.keys() != keys
                            or not all(isinstance(value, str) and value.strip() for value in ref.values())
                            or ref["run_id"] not in run_ids
                            or (not updates and ref["run_id"] == event.run_id)
                            or (updates and (ref["source_run_id"] not in run_ids
                                             or ref["source_run_id"] in (ref["run_id"], event.run_id)))):
                        raise ValueError("Invalid Thread adjustment reference")
        failed_ids = {run.get("id") for run in self.runs if run.get("status") == "failed"}
        seen_failures = set()
        for event in self.failure_events:
            payload = event.payload
            if (event.type != EventType.RUN_FAILED or event.run_id not in failed_ids
                    or event.run_id in seen_failures or payload.keys() - {"code", "external_tool_results"}
                    or ("code" in payload and payload["code"] not in PUBLIC_RUN_FAILURE_CODES)
                    or ("external_tool_results" in payload and payload["external_tool_results"] != "verification_required")):
                raise ValueError("Invalid Thread failure receipt")
            seen_failures.add(event.run_id)
        if any(event.type != EventType.TOOL_COMPLETED or event.run_id not in run_ids
               or event.payload.get("source") != "user_web_query" or event.payload.get("tool") != "web.search"
               for event in self.web_lookup_events):
            raise ValueError("Web lookup receipts must belong to an explicit search in this thread")
        if any(event.type not in {EventType.INPUT_REQUIRED, EventType.INPUT_ANSWERED} or event.run_id not in run_ids for event in self.input_events):
            raise ValueError("Thread questions must contain only this Thread's input records")
        return self


class PermissionSpec(StrictModel):
    id: str
    reason: str
    risk: Literal["low", "medium", "high"] = "low"
    required: bool = True


class MCPEntrypoint(StrictModel):
    type: Literal["mcp"] = "mcp"
    transport: Literal["stdio", "sse", "streamable_http"]
    command: str | None = None
    args: list[str] = Field(default_factory=list)
    cwd: str | None = None
    url: HttpUrl | None = None

    @model_validator(mode="after")
    def validate_transport(self) -> "MCPEntrypoint":
        if self.transport == "stdio" and not self.command:
            raise ValueError("stdio MCP entrypoints require command")
        if self.transport != "stdio" and not self.url:
            raise ValueError("remote MCP entrypoints require url")
        return self


class OpenAPIEntrypoint(StrictModel):
    type: Literal["openapi"] = "openapi"
    spec_url: HttpUrl | None = None
    base_url: HttpUrl | None = None
    auth: Literal["none", "api_key", "bearer"] = "none"


class BuiltinEntrypoint(StrictModel):
    type: Literal["builtin"] = "builtin"
    adapter: str


ExtensionEntrypoint = Annotated[
    MCPEntrypoint | OpenAPIEntrypoint | BuiltinEntrypoint,
    Field(discriminator="type"),
]


class UIBlockDataSource(StrictModel):
    kind: Literal["context", "artifact", "tool_result"]
    tool: str | None = Field(default=None, min_length=1, max_length=200)
    path: str = Field(default="", max_length=200, pattern=r"^[a-zA-Z0-9_.-]*$")

    @model_validator(mode="after")
    def validate_tool_source(self) -> "UIBlockDataSource":
        if any(
            segment in {"__proto__", "prototype", "constructor"}
            for segment in self.path.split(".")
        ):
            raise ValueError("UI data path contains a reserved segment")
        if self.kind == "tool_result" and not self.tool:
            raise ValueError("tool_result UI source requires a tool")
        if self.kind != "tool_result" and self.tool:
            raise ValueError("only tool_result UI sources may declare a tool")
        return self


class UIBlockValueField(StrictModel):
    label: str = Field(min_length=1, max_length=80)
    path: str = Field(max_length=200, pattern=r"^[a-zA-Z0-9_.-]*$")
    format: Literal["text", "number", "status", "date", "json"] = "text"

    @model_validator(mode="after")
    def validate_path(self) -> "UIBlockValueField":
        if any(
            segment in {"__proto__", "prototype", "constructor"}
            for segment in self.path.split(".")
        ):
            raise ValueError("UI value path contains a reserved segment")
        return self


class UICardBlock(StrictModel):
    id: str = Field(pattern=r"^[a-z][a-z0-9-]{1,63}$")
    type: Literal["card"] = "card"
    title: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=300)
    source: UIBlockDataSource
    fields: list[UIBlockValueField] = Field(min_length=1, max_length=12)


class UITableBlock(StrictModel):
    id: str = Field(pattern=r"^[a-z][a-z0-9-]{1,63}$")
    type: Literal["table"] = "table"
    title: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=300)
    source: UIBlockDataSource
    columns: list[UIBlockValueField] = Field(min_length=1, max_length=12)
    empty_state: str = Field(default="No data available", max_length=160)


class UIFormField(StrictModel):
    name: str = Field(pattern=r"^[a-zA-Z][a-zA-Z0-9_-]{0,63}$")
    label: str = Field(min_length=1, max_length=80)
    input: Literal["text", "textarea", "number", "select"] = "text"
    required: bool = False
    placeholder: str = Field(default="", max_length=160)
    default_path: str = Field(default="", max_length=200, pattern=r"^[a-zA-Z0-9_.-]*$")
    options: list[str] = Field(default_factory=list, max_length=20)

    @model_validator(mode="after")
    def validate_options(self) -> "UIFormField":
        if any(
            segment in {"__proto__", "prototype", "constructor"}
            for segment in self.default_path.split(".")
        ):
            raise ValueError("UI default path contains a reserved segment")
        if self.input == "select" and not self.options:
            raise ValueError("select UI fields require options")
        if self.input != "select" and self.options:
            raise ValueError("only select UI fields may declare options")
        if len(set(self.options)) != len(self.options):
            raise ValueError("UI field options must be unique")
        return self


class UIFormSubmit(StrictModel):
    tool: str = Field(min_length=1, max_length=200)
    label: str = Field(min_length=1, max_length=80)


class UIFormBlock(StrictModel):
    id: str = Field(pattern=r"^[a-z][a-z0-9-]{1,63}$")
    type: Literal["form"] = "form"
    title: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=300)
    fields: list[UIFormField] = Field(min_length=1, max_length=12)
    submit: UIFormSubmit

    @model_validator(mode="after")
    def validate_fields(self) -> "UIFormBlock":
        names = [field.name for field in self.fields]
        if len(names) != len(set(names)):
            raise ValueError("UI form field names must be unique")
        return self


UIBlockContribution = Annotated[
    UICardBlock | UITableBlock | UIFormBlock,
    Field(discriminator="type"),
]


class ExtensionContributions(StrictModel):
    tools: list[dict[str, Any]] = Field(default_factory=list)
    skills: list[dict[str, Any]] = Field(default_factory=list)
    agent_templates: list[dict[str, Any]] = Field(default_factory=list)
    knowledge_connectors: list[dict[str, Any]] = Field(default_factory=list)
    ui_blocks: list[UIBlockContribution] = Field(default_factory=list, max_length=24)


class ExtensionManifest(StrictModel):
    schema_uri: str | None = Field(default=None, alias="$schema", exclude=True)
    manifest_version: Literal["1"] = "1"
    id: str = Field(pattern=r"^[a-z][a-z0-9.-]{2,127}$")
    name: str = Field(min_length=2, max_length=100)
    version: str = Field(pattern=r"^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$")
    description: str = Field(default="", max_length=500)
    compatibility: str = ">=0.1.0"
    contributions: ExtensionContributions = Field(default_factory=ExtensionContributions)
    entrypoints: list[ExtensionEntrypoint] = Field(default_factory=list)
    config_schema: dict[str, Any] = Field(default_factory=lambda: {"type": "object"})
    permissions: list[PermissionSpec] = Field(default_factory=list)
    credential_requirements: list[dict[str, Any]] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_extension_semantics(self) -> "ExtensionManifest":
        if not self.entrypoints:
            raise ValueError("extension requires at least one entrypoint")
        tool_names: set[str] = set()
        has_mutating_tool = False
        for tool in self.contributions.tools:
            name = tool.get("name")
            if not isinstance(name, str) or not name.strip():
                raise ValueError("extension tool name is required")
            if name in tool_names:
                raise ValueError(f"duplicate extension tool name: {name}")
            tool_names.add(name)
            schema = tool.get("input_schema")
            if not isinstance(schema, dict) or schema.get("type") != "object":
                raise ValueError(
                    f"extension tool input_schema must be an object schema: {name}"
                )
            try:
                Draft202012Validator.check_schema(schema)
            except SchemaError as exc:
                raise ValueError(
                    f"extension tool input_schema is invalid: {name}"
                ) from exc
            if "mutating" in tool and not isinstance(tool["mutating"], bool):
                raise ValueError(f"extension tool mutating must be boolean: {name}")
            if tool.get("mutating"):
                has_mutating_tool = True
                if tool.get("approval") not in {None, "ask"}:
                    raise ValueError(
                        f"mutating extension tool must require approval: {name}"
                    )
        permission_ids = [permission.id for permission in self.permissions]
        if len(permission_ids) != len(set(permission_ids)):
            raise ValueError("extension permission ids must be unique")
        if has_mutating_tool and not any(
            permission.risk == "high" for permission in self.permissions
        ):
            raise ValueError(
                "mutating extension tools require a high-risk permission"
            )
        credential_ids: set[str] = set()
        for requirement in self.credential_requirements:
            requirement_id = requirement.get("id")
            requirement_type = requirement.get("type")
            if not isinstance(requirement_id, str) or not requirement_id.strip():
                raise ValueError("credential requirement id is required")
            if requirement_id in credential_ids:
                raise ValueError("credential requirement ids must be unique")
            credential_ids.add(requirement_id)
            if not isinstance(requirement_type, str) or not requirement_type.strip():
                raise ValueError("credential requirement type is required")
            if "required" in requirement and not isinstance(
                requirement["required"], bool
            ):
                raise ValueError("credential requirement required must be boolean")
        block_ids: set[str] = set()
        for block in self.contributions.ui_blocks:
            if block.id in block_ids:
                raise ValueError(f"duplicate UI block id: {block.id}")
            block_ids.add(block.id)
            if isinstance(block, (UICardBlock, UITableBlock)):
                source_tool = block.source.tool
                if source_tool and source_tool not in tool_names:
                    raise ValueError(
                        f"UI block references an undeclared tool: {source_tool}"
                    )
            if isinstance(block, UIFormBlock) and block.submit.tool not in tool_names:
                raise ValueError(
                    f"UI form references an undeclared tool: {block.submit.tool}"
                )
        return self


class ManifestInspectRequest(StrictModel):
    manifest: ExtensionManifest


class ExtensionInstallRequest(StrictModel):
    manifest: ExtensionManifest
    credential_refs: dict[str, str] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_secret_refs(self) -> "ExtensionInstallRequest":
        invalid = [value for value in self.credential_refs.values() if not value.startswith("secret://")]
        if invalid:
            raise ValueError("credentials must be secret:// references")
        return self


class ExtensionStatusUpdate(StrictModel):
    enabled: bool


class ExtensionCredentialBinding(StrictModel):
    credential_refs: dict[str, str] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_secret_refs(self) -> "ExtensionCredentialBinding":
        invalid = [
            value
            for value in self.credential_refs.values()
            if not value.startswith("secret://")
        ]
        if invalid:
            raise ValueError("credentials must be secret:// references")
        return self


class MCPToolCallRequest(StrictModel):
    arguments: dict[str, Any] = Field(default_factory=dict)


class OpenAPIImportRequest(StrictModel):
    name: str = Field(min_length=2, max_length=100)
    extension_id: str = Field(pattern=r"^[a-z][a-z0-9.-]{2,127}$")
    spec: dict[str, Any] | None = None
    spec_text: str | None = Field(default=None, max_length=2 * 1024 * 1024)
    spec_url: HttpUrl | None = None
    base_url: HttpUrl | None = None
    selected_operations: list[str] = Field(default_factory=list)
    auth: Literal["none", "api_key", "bearer"] = "none"

    @model_validator(mode="after")
    def validate_source(self) -> "OpenAPIImportRequest":
        if not self.spec and not self.spec_text and not self.spec_url:
            raise ValueError("OpenAPI import requires spec, spec_text, or spec_url")
        return self


class MCPImportRequest(StrictModel):
    name: str = Field(min_length=2, max_length=100)
    extension_id: str = Field(pattern=r"^[a-z][a-z0-9.-]{2,127}$")
    version: str = Field(
        default="0.1.0",
        pattern=r"^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$",
    )
    description: str = Field(default="", max_length=500)
    entrypoint: MCPEntrypoint
    selected_tools: list[str] = Field(default_factory=list)


class EmbedSessionCreate(StrictModel):
    agent_id: str
    origin: str = Field(pattern=r"^https?://")
    ttl_seconds: int = Field(default=900, ge=60, le=3600)
    allowed_actions: list[str] = Field(default_factory=lambda: ["thread:create", "run:create", "run:read"])


class EmbedClaims(StrictModel):
    workspace_id: str
    agent_id: str
    agent_version_id: str
    origin: str
    allowed_actions: list[str]
    issued_at: int
    expires_at: int


class HealthReport(StrictModel):
    status: Literal["healthy", "degraded", "unhealthy"]
    checked_at: str = Field(default_factory=utc_now)
    details: dict[str, Any] = Field(default_factory=dict)
