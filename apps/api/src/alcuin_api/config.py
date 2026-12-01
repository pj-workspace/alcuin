from __future__ import annotations

from dataclasses import dataclass, field
from functools import lru_cache
from urllib.parse import urlsplit

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


@dataclass(frozen=True)
class ProviderModelConfig:
    id: str
    label: str
    tier: str
    input_modalities: tuple[str, ...]
    reasoning_efforts: tuple[str, ...]

    def public(self) -> dict[str, object]:
        return {
            "id": self.id,
            "label": self.label,
            "tier": self.tier,
            "input_modalities": list(self.input_modalities),
            "reasoning_efforts": list(self.reasoning_efforts),
        }


@dataclass(frozen=True)
class ProviderConfig:
    id: str
    api_key: str | None = field(repr=False)
    base_url: str
    default_model: str
    protocol: str
    input_modalities: tuple[str, ...]
    models: tuple[ProviderModelConfig, ...]

    @property
    def supports_official_media(self) -> bool:
        if self.id != "openai-compatible" or not self.api_key:
            return False
        try:
            endpoint = urlsplit(self.base_url)
        except ValueError:
            return False
        return endpoint.scheme == "https" and endpoint.netloc.lower() in {
            "api.openai.com", "api.openai.com:443",
        }

    @property
    def realtime_voice(self) -> bool:
        return self.supports_official_media

    def model(self, model_id: str) -> ProviderModelConfig | None:
        return next((model for model in self.models if model.id == model_id), None)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="ALCUIN_",
        env_file=(".env", "../../.env"),
        extra="ignore",
    )

    app_name: str = "Alcuin API"
    environment: str = "development"
    operator_api_key: SecretStr | None = Field(default=None, repr=False)
    database_url: str = "postgresql://alcuin:alcuin@localhost:5432/alcuin"
    postgres_pool_min_size: int = Field(default=1, ge=1, le=20)
    postgres_pool_max_size: int = Field(default=10, ge=1, le=100)
    postgres_pool_timeout_seconds: float = Field(default=10.0, ge=1.0, le=60.0)
    signing_secret: str = "alcuin-development-signing-secret"
    cors_origins: str = "http://localhost:3000,http://localhost:3001"
    openai_api_key: str | None = Field(default=None, repr=False, exclude=True)
    openai_base_url: str = "https://api.openai.com/v1"
    realtime_model: str = "gpt-realtime-2.1-mini"
    realtime_transcription_model: str = "gpt-transcribe"
    openai_model: str = "gpt-4.1-mini"
    provider_mode: str = Field(
        default="responses", pattern="^(responses|chat_completions)$"
    )
    deepseek_api_key: str | None = None
    deepseek_base_url: str = "https://api.deepseek.com"
    deepseek_model: str = "deepseek-v4-flash-vision-exp"
    deepseek_protocol: str = Field(
        default="chat_completions", pattern="^(responses|chat_completions)$"
    )
    context_window_tokens: int = Field(default=131_072, ge=8_192, le=2_000_000)
    context_reserved_output_tokens: int = Field(default=16_384, ge=256, le=131_072)
    context_reserved_tool_tokens: int = Field(default=8_192, ge=0, le=131_072)
    context_compaction_trigger_ratio: float = Field(default=0.8, gt=0.0, le=1.0)
    searxng_url: str | None = None
    searxng_timeout_seconds: float = Field(default=8.0, ge=1.0, le=30.0)
    web_search_total_timeout_seconds: float = Field(default=15.0, ge=3.0, le=60.0)
    web_search_cache_ttl_seconds: float = Field(default=300.0, ge=0.0, le=3600.0)
    web_search_stale_if_error_seconds: float = Field(
        default=1_800.0,
        ge=0.0,
        le=86_400.0,
    )
    web_page_timeout_seconds: float = Field(default=5.0, ge=1.0, le=20.0)
    web_page_cache_ttl_seconds: float = Field(default=1800.0, ge=0.0, le=86_400.0)
    web_page_max_bytes: int = Field(default=524_288, ge=16_384, le=2_097_152)
    web_page_max_chars: int = Field(default=6_000, ge=1_000, le=50_000)
    qdrant_url: str | None = None
    qdrant_api_key: str | None = None
    qdrant_timeout_seconds: int = Field(default=10, ge=1, le=60)
    dashscope_api_key: str | None = None
    dashscope_http_api_url: str = "https://dashscope.aliyuncs.com/api/v1"
    qwen_embedding_model: str = "text-embedding-v3"
    embedding_timeout_seconds: float = Field(default=20.0, ge=2.0, le=60.0)
    embedding_max_retries: int = Field(default=2, ge=0, le=4)
    embedding_batch_size: int = Field(default=10, ge=1, le=10)
    knowledge_collection: str = Field(
        default="alcuin_knowledge_qwen_native_v1",
        pattern=r"^[a-zA-Z][a-zA-Z0-9_-]{2,127}$",
    )
    knowledge_dense_dimensions: int = Field(default=1_024, ge=32, le=4_096)
    knowledge_index_revision: str = "qwen-native-v1"
    knowledge_upload_max_bytes: int = Field(
        default=8 * 1024 * 1024,
        ge=64 * 1024,
        le=32 * 1024 * 1024,
    )
    knowledge_extracted_max_chars: int = Field(
        default=2_000_000,
        ge=1_000,
        le=5_000_000,
    )
    knowledge_pdf_max_pages: int = Field(default=500, ge=1, le=2_000)
    extension_allow_private_networks: bool = False
    extension_health_timeout_seconds: float = Field(default=5.0, ge=1.0, le=20.0)
    attachment_image_max_bytes: int = Field(
        default=5 * 1024 * 1024,
        ge=64 * 1024,
        le=20 * 1024 * 1024,
    )
    attachment_document_max_bytes: int = Field(
        default=8 * 1024 * 1024,
        ge=64 * 1024,
        le=32 * 1024 * 1024,
    )
    attachment_run_total_max_bytes: int = Field(
        default=20 * 1024 * 1024,
        ge=64 * 1024,
        le=80 * 1024 * 1024,
    )
    attachment_extracted_max_chars: int = Field(
        default=120_000,
        ge=1_000,
        le=500_000,
    )
    attachment_pdf_max_pages: int = Field(default=100, ge=1, le=500)
    attachment_staged_ttl_seconds: int = Field(
        default=24 * 60 * 60,
        ge=60,
        le=7 * 24 * 60 * 60,
    )

    @property
    def allowed_origins(self) -> list[str]:
        return [
            origin.strip() for origin in self.cors_origins.split(",") if origin.strip()
        ]

    @property
    def is_production(self) -> bool:
        return self.environment.strip().casefold() == "production"

    def model_post_init(self, context: object) -> None:
        del context
        operator_api_key = (
            self.operator_api_key.get_secret_value().strip()
            if self.operator_api_key is not None
            else ""
        )
        if self.is_production and not operator_api_key:
            raise ValueError("ALCUIN_OPERATOR_API_KEY must be configured in production")
        if operator_api_key.startswith("alc1."):
            raise ValueError(
                "ALCUIN_OPERATOR_API_KEY cannot use the reserved embed-token prefix"
            )
        if self.postgres_pool_max_size < self.postgres_pool_min_size:
            raise ValueError(
                "postgres_pool_max_size must be greater than or equal to postgres_pool_min_size"
            )
        # Derive smaller defaults for small context windows. Explicit operator
        # budgets are never silently rewritten, including environment values.
        if "context_reserved_output_tokens" not in self.model_fields_set:
            available = self.context_window_tokens - (
                self.context_reserved_tool_tokens
                if "context_reserved_tool_tokens" in self.model_fields_set
                else 0
            )
            self.context_reserved_output_tokens = min(16_384, max(256, available // 4))
        if "context_reserved_tool_tokens" not in self.model_fields_set:
            available = self.context_window_tokens - self.context_reserved_output_tokens
            self.context_reserved_tool_tokens = min(8_192, max(0, available // 4))
        if (
            self.context_reserved_output_tokens + self.context_reserved_tool_tokens
            >= self.context_window_tokens
        ):
            raise ValueError(
                "context token reserves must leave capacity for model input"
            )

    def provider(self, provider_id: str) -> ProviderConfig:
        if provider_id == "deepseek":
            reasoning_efforts = ("none", "low", "medium", "high")
            models = [
                ProviderModelConfig(
                    id="deepseek-v4-flash-vision-exp",
                    label="DeepSeek Vision Flash",
                    tier="vision",
                    input_modalities=("text", "image"),
                    reasoning_efforts=reasoning_efforts,
                ),
                ProviderModelConfig(
                    id="deepseek-v4-flash",
                    label="DeepSeek Flash",
                    tier="flash",
                    input_modalities=("text",),
                    reasoning_efforts=reasoning_efforts,
                ),
                ProviderModelConfig(
                    id="deepseek-v4-pro",
                    label="DeepSeek Pro",
                    tier="pro",
                    input_modalities=("text",),
                    reasoning_efforts=reasoning_efforts,
                ),
            ]
            if not any(model.id == self.deepseek_model for model in models):
                models.append(
                    ProviderModelConfig(
                        id=self.deepseek_model,
                        label=self.deepseek_model,
                        tier="custom",
                        input_modalities=("text",),
                        reasoning_efforts=reasoning_efforts,
                    )
                )
            default_model = next(
                model for model in models if model.id == self.deepseek_model
            )
            return ProviderConfig(
                id="deepseek",
                api_key=self.deepseek_api_key,
                base_url=self.deepseek_base_url,
                default_model=self.deepseek_model,
                protocol=self.deepseek_protocol,
                input_modalities=default_model.input_modalities,
                models=tuple(models),
            )
        default_model = ProviderModelConfig(
            id=self.openai_model,
            label=self.openai_model,
            tier="standard",
            input_modalities=("text", "image"),
            reasoning_efforts=("none", "low", "medium", "high"),
        )
        return ProviderConfig(
            id="openai-compatible",
            api_key=self.openai_api_key,
            base_url=self.openai_base_url,
            default_model=self.openai_model,
            protocol=self.provider_mode,
            input_modalities=default_model.input_modalities,
            models=(default_model,),
        )

    def provider_statuses(self) -> list[dict[str, object]]:
        return [
            {
                "id": provider.id,
                "realtime_voice": provider.realtime_voice,
                "image_generation": provider.supports_official_media,
                "configured": bool(provider.api_key),
                "base_url": provider.base_url,
                "default_model": provider.default_model,
                "protocol": provider.protocol,
                "input_modalities": list(provider.input_modalities),
                "models": [model.public() for model in provider.models],
            }
            for provider in (
                self.provider("deepseek"),
                self.provider("openai-compatible"),
            )
        ]


@lru_cache
def get_settings() -> Settings:
    return Settings()
