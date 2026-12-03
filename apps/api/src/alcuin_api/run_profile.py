"""Shared per-execution model controls for chat Runs and durable Task Steps."""

from alcuin_core.contracts import AgentDefinition, ReasoningEffort, RunCreate
from alcuin_storage import ControlPlaneRepository
from fastapi import HTTPException

from .config import Settings


def resolve_run_model_controls(
    settings: Settings,
    definition: AgentDefinition,
    payload: RunCreate,
    attachments: tuple[dict, ...] = (),
    *,
    operator_thread: tuple[ControlPlaneRepository, str, str] | None = None,
) -> tuple[str, ReasoningEffort]:
    """Resolve controls against the owning Agent provider's explicit catalog."""
    provider_id = payload.provider_override or definition.model.provider
    provider = settings.provider(provider_id)
    if payload.provider_override and provider.id != settings.provider(definition.model.provider).id:
        agent = None
        if operator_thread:
            repository, workspace_id, agent_id = operator_thread
            agent = repository.get_agent(workspace_id, agent_id)
        if not agent or not agent.get("is_chat_default"):
            raise HTTPException(403, "This Agent is bound to its model provider")
        if not payload.model_override:
            raise HTTPException(422, "A provider override requires a model from that provider")
        if not provider.api_key:
            raise HTTPException(422, "Selected model provider is not configured")
    effective_model = (
        payload.model_override or definition.model.model or provider.default_model
    )
    catalog_model = provider.model(effective_model)
    if payload.model_override is not None and catalog_model is None:
        raise HTTPException(
            status_code=422,
            detail="model_override is unavailable for this Agent provider",
        )

    effort = payload.reasoning_effort
    if effort is None:
        if payload.thinking is False:
            effort = ReasoningEffort.NONE
        elif catalog_model and payload.thinking is None:
            effort = ReasoningEffort(catalog_model.default_reasoning_effort)
        elif catalog_model and "high" not in catalog_model.reasoning_efforts:
            effort = ReasoningEffort(catalog_model.reasoning_efforts[-1])
        else:
            effort = ReasoningEffort.HIGH
    if payload.reasoning_effort is not None and catalog_model is None:
        raise HTTPException(
            status_code=422,
            detail="reasoning_effort requires a catalog model",
        )
    if (
        catalog_model is not None
        and effort.value not in catalog_model.reasoning_efforts
        # Older clients and durable Tasks may explicitly use DeepSeek's accepted
        # medium alias. Retain their selection while listing only distinct levels.
        and effort.value not in catalog_model.compatible_reasoning_efforts
    ):
        raise HTTPException(
            status_code=422,
            detail="reasoning_effort is unavailable for this model",
        )
    if any(attachment.get("kind") == "image" for attachment in attachments) and (
        catalog_model is None or "image" not in catalog_model.input_modalities
    ):
        raise HTTPException(
            status_code=422,
            detail="selected model does not accept image attachments",
        )
    return effective_model, effort
