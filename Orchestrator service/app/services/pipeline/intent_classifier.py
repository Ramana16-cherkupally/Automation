"""Step 1 of the orchestration pipeline: classify intent + assign tags."""
from __future__ import annotations

import json
import logging
import re
from typing import Any, List, Set

from pydantic import BaseModel, Field

from app.prompts import INTENT_PROMPT
from app.services.llm import Conversation
from app.services.logging import TraceLogger

logger = logging.getLogger(__name__)

VALID_INTENTS: Set[str] = {
    "FLIGHT_OPTIONS",
    "TICKET_ISSUANCE",
    "BOARDING_PASS",
    "OUT_OF_SCOPE",
}

VALID_PRIMARY_TAGS: Set[str] = {
    "DOM-OPTIONS", "INT-OPTIONS",
    "DOM-ISSUANCE", "INT-ISSUANCE",
    "DOM-BOARDING", "INT-BOARDING",
    "DOM-FLIGHT-FARE", "INT-FLIGHT-FARE"
}

VALID_ANCILLARY_TAGS: Set[str] = {
    "DOM-ANC-SEAT", "DOM-ANC-MEAL", "DOM-ANC-BAGGAGE",
    "DOM-REISSUE", "DOM-CANCEL", "DOM-MISC", "DOM-ESCALATION",
    "INT-ANC-SEAT", "INT-ANC-MEAL", "INT-ANC-BAGGAGE",
    "INT-REISSUE", "INT-CANCEL", "INT-MISC", "INT-ESCALATION",
}

_PRIORITY_ORDER = {
    "FLIGHT_OPTIONS": 0,
    "TICKET_ISSUANCE": 1,
    "BOARDING_PASS": 2,
    "OUT_OF_SCOPE": 3,
}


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


async def classify_intent(*, email_text: str, tl: TraceLogger) -> IntentClassification:
    """Run intent + tag classification on the customer email."""
    tl.info(
        step="INTENT.START",
        message="Starting intent classification",
        data={"email_text_len": len(email_text)},
    )

    convo = Conversation(name="intent", system=INTENT_PROMPT.format(), tl=tl)
    raw = await convo.send(email_text)

    parsed = _parse_response(raw, tl=tl)
    results = [IntentResult(**item) for item in parsed]
    _validate(results)
    results.sort(key=lambda r: _PRIORITY_ORDER.get(r.intent, 99))

    tl.info(
        step="INTENT.DONE",
        message="Intent classification complete",
        data={
            "intents": [r.intent for r in results],
            "tags": [t for r in results for t in r.tags],
            "usage": convo.usage_total,
        },
    )
    return IntentClassification(
        results=results,
        raw_response=raw,
        usage=convo.usage_total,
    )


def _parse_response(text: str, *, tl: TraceLogger) -> Any:
    try:
        return _extract_json_array(text)
    except json.JSONDecodeError as e:
        tl.error(
            step="INTENT.PARSE",
            message="Failed to parse model response as JSON array",
            data={"error": str(e), "raw": text},
        )
        raise


_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


def _extract_json_array(text: str) -> Any:
    text = text.strip()
    if text.startswith("```"):
        text = _FENCE_RE.sub("", text).strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        start = text.find("[")
        end = text.rfind("]")
        if start == -1 or end == -1 or end <= start:
            raise
        return json.loads(text[start : end + 1])


def _validate(results: List[IntentResult]) -> None:
    if not results:
        raise ValueError("Intent response must contain at least one result")

    intents = [r.intent for r in results]
    unknown = [i for i in intents if i not in VALID_INTENTS]
    if unknown:
        raise ValueError(f"Unknown intent(s) in response: {unknown}")

    if "OUT_OF_SCOPE" in intents and len(intents) > 1:
        raise ValueError(f"OUT_OF_SCOPE must be returned alone, got: {intents}")

    for r in results:
        if r.intent == "OUT_OF_SCOPE":
            bad = [t for t in r.tags if t not in VALID_ANCILLARY_TAGS]
            if bad:
                raise ValueError(f"OUT_OF_SCOPE has invalid ancillary tag(s): {bad}")
        else:
            if len(r.tags) != 1:
                raise ValueError(
                    f"{r.intent} must have exactly one primary tag, got: {r.tags}"
                )
            if r.tags[0] not in VALID_PRIMARY_TAGS:
                raise ValueError(
                    f"{r.intent} has invalid primary tag: {r.tags[0]!r}"
                )
