"""Step 2 of the orchestration pipeline: per-intent entity extraction.

Given a validated `IntentClassification`, dispatch each intent to its
corresponding extraction prompt, parse the model response, and return one
`EntityExtractionResult` per intent.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Any, Callable, Dict, List

from pydantic import BaseModel, Field

from app.prompts import (
    BOARDING_PASS_PROMPT,
    FLIGHT_OPTIONS_PROMPT,
    OUT_OF_SCOPE_PROMPT,
    TICKET_ISSUANCE_PROMPT,
    reference_date_today,
)
from app.services.llm import Conversation
from app.services.logging import TraceLogger
from app.services.pipeline.intent_classifier import IntentClassification, IntentResult

logger = logging.getLogger(__name__)


_PROMPT_BUILDERS: Dict[str, Callable[[], str]] = {
    "FLIGHT_OPTIONS": lambda: FLIGHT_OPTIONS_PROMPT.format(
        reference_date=reference_date_today()
    ),
    "TICKET_ISSUANCE": lambda: TICKET_ISSUANCE_PROMPT.format(
        reference_date=reference_date_today()
    ),
    "BOARDING_PASS": lambda: BOARDING_PASS_PROMPT.format(),
    "OUT_OF_SCOPE": lambda: OUT_OF_SCOPE_PROMPT.format(),
}

_CONVO_NAMES = {
    "FLIGHT_OPTIONS": "flight_options",
    "TICKET_ISSUANCE": "ticket_issuance",
    "BOARDING_PASS": "boarding_pass",
    "OUT_OF_SCOPE": "out_of_scope",
}


class EntityExtractionResult(BaseModel):
    intent: str
    payload: Dict[str, Any]
    usage: Dict[str, int] = Field(default_factory=dict)


class EntityExtraction(BaseModel):
    results: List[EntityExtractionResult]

    @property
    def by_intent(self) -> Dict[str, EntityExtractionResult]:
        return {r.intent: r for r in self.results}

    @property
    def usage_total(self) -> Dict[str, int]:
        total: Dict[str, int] = {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0}
        for r in self.results:
            for k, v in r.usage.items():
                total[k] = total.get(k, 0) + v
        return total


async def extract_entities(
    *,
    classification: IntentClassification,
    email_text: str,
    tl: TraceLogger,
) -> EntityExtraction:
    """Run entity extraction for every intent in the classification."""
    results: List[EntityExtractionResult] = []
    for r in classification.results:
        if r.intent not in _PROMPT_BUILDERS:
            tl.warning(
                step="ENTITY.SKIP",
                message=f"No extractor wired for intent {r.intent}; skipping",
                data={"intent": r.intent},
            )
            continue
        results.append(await _extract_for_intent(r, email_text=email_text, tl=tl))
    return EntityExtraction(results=results)


async def _extract_for_intent(
    r: IntentResult, *, email_text: str, tl: TraceLogger
) -> EntityExtractionResult:
    intent = r.intent
    system_prompt = _PROMPT_BUILDERS[intent]()
    convo_name = _CONVO_NAMES[intent]

    tl.info(
        step=f"ENTITY.{intent}.START",
        message=f"Starting entity extraction for {intent}",
        data={"intent": intent, "tags": r.tags, "email_text_len": len(email_text)},
    )

    convo = Conversation(name=f"entity.{convo_name}", system=system_prompt, tl=tl)
    raw = await convo.send(email_text)
    payload = _parse_json_object(raw, tl=tl, intent=intent)

    tl.info(
        step=f"ENTITY.{intent}.DONE",
        message=f"Entity extraction complete for {intent}",
        data={"intent": intent, "payload": payload, "usage": convo.usage_total},
    )

    return EntityExtractionResult(
        intent=intent,
        payload=payload,
        usage=convo.usage_total,
    )


_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


def _parse_json_object(text: str, *, tl: TraceLogger, intent: str) -> Dict[str, Any]:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = _FENCE_RE.sub("", cleaned).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start == -1 or end == -1 or end <= start:
            tl.error(
                step=f"ENTITY.{intent}.PARSE",
                message="Failed to parse model response as JSON object",
                data={"intent": intent, "raw": text},
            )
            raise
        try:
            return json.loads(cleaned[start : end + 1])
        except json.JSONDecodeError:
            tl.error(
                step=f"ENTITY.{intent}.PARSE",
                message="Failed to parse model response as JSON object",
                data={"intent": intent, "raw": text},
            )
            raise
