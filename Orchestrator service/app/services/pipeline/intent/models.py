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
    def is_out_of_scope(self) -> bool:
        return any(r.intent == "OUT_OF_SCOPE" for r in self.results)

    @property
    def is_international(self) -> bool:
        """True when any determined intent carries an INT-* tag. International
        trips are not serviceable by the pipeline (the airport resolver only
        knows Indian airports), so the whole ticket is handed to an agent."""
        return any(t.startswith("INT-") for r in self.results for t in r.tags)

    @property
    def failure_reason(self) -> Optional[str]:
        for r in self.results:
            if r.intent == CLASSIFICATION_FAILURE:
                return r.reason
        return None
