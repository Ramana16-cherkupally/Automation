"""Pydantic data models for the intent classification step."""
from __future__ import annotations

from typing import List

from pydantic import BaseModel, Field


class IntentResult(BaseModel):
    intent: str
    tags: List[str] = Field(default_factory=list)


class IntentClassification(BaseModel):
    results: List[IntentResult]
    raw_response: str
    usage: dict[str, int] = Field(default_factory=dict)

    @property
    def intents(self) -> List[str]:
        return [r.intent for r in self.results]
