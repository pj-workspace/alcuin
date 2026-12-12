"""User clarification contracts, separate from mutation permission decisions."""
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .contracts import MessageReferenceInput, StrictModel


class HumanQuestion(StrictModel):
    question: str = Field(min_length=1, max_length=500)
    options: list[Annotated[str, Field(min_length=1, max_length=160)]] = Field(default_factory=list, max_length=5)

    @model_validator(mode="after")
    def validate_question(self) -> "HumanQuestion":
        self.question = self.question.strip()
        self.options = [option.strip() for option in self.options]
        if not self.question or any(not option for option in self.options):
            raise ValueError("Question and options cannot be blank")
        if len(set(self.options)) != len(self.options):
            raise ValueError("Question options must be distinct")
        return self


class StepReferenceInput(MessageReferenceInput):
    role: Literal["assistant"]
    excerpt: str = Field(min_length=1, max_length=1200, strict=True)

    @model_validator(mode="after")
    def validate_excerpt(self) -> "StepReferenceInput":
        if len(self.excerpt) != self.end - self.start or not self.excerpt.strip():
            raise ValueError("Excerpt does not match the selected range")
        return self


class HumanAnswer(StrictModel):
    answer: str = Field(default="", max_length=4_000)
    skip: bool = False
    step_reference: StepReferenceInput | None = None
    reply_reference: StepReferenceInput | None = None

    @model_validator(mode="after")
    def validate_answer(self) -> "HumanAnswer":
        self.answer = self.answer.strip()
        if self.step_reference and self.reply_reference:
            raise ValueError("Select only one reference")
        if self.skip and (self.step_reference or self.reply_reference):
            raise ValueError("A reference requires an answer")
        if self.skip == bool(self.answer):
            raise ValueError("Provide an answer or choose to continue without one")
        return self
