"""Pydantic data models for the intent classification step."""
from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel, Field

from app.services.pipeline.intent.taxonomy import CLASSIFICATION_FAILURE


class IntentResult(BaseModel):
    intent: str
    tags: List[str] = Field(default_factory=list)
    # Populated only when intent == CLASSIFICATION_FAILURE; the prompt requires
    # the model to explain why it could not classify so a human can triage.
    reason: Optional[str] = None


class IntentClassification(BaseModel):
    results: List[IntentResult]
    raw_response: str
    usage: dict[str, int] = Field(default_factory=dict)

    @property
    def intents(self) -> List[str]:
        return [r.intent for r in self.results]

    @property
    def is_failure(self) -> bool:
        return any(r.intent == CLASSIFICATION_FAILURE for r in self.results)

    @property
    def failure_reason(self) -> Optional[str]:
        for r in self.results:
            if r.intent == CLASSIFICATION_FAILURE:
                return r.reason
        return None
