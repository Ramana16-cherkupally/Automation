"""Step 1 of the orchestration pipeline: classify intent + assign tags."""
from __future__ import annotations

import logging

from app.prompts import INTENT_PROMPT
from app.services.llm import Conversation
from app.services.logging import TraceLogger
from app.services.pipeline.intent.models import IntentClassification, IntentResult
from app.services.pipeline.intent.parser import parse_response
from app.services.pipeline.intent.taxonomy import PRIORITY_ORDER
from app.services.pipeline.intent.validator import validate

logger = logging.getLogger(__name__)


async def classify_intent(*, email_text: str, tl: TraceLogger) -> IntentClassification:
    """Run intent + tag classification on the customer email."""
    tl.info(
        step="INTENT.START",
        message="Starting intent classification",
        data={"email_text_len": len(email_text)},
    )

    convo = Conversation(name="intent", system=INTENT_PROMPT.format(), tl=tl)
    raw = await convo.send(email_text)

    parsed = parse_response(raw, tl=tl)
    results = [IntentResult(**item) for item in parsed]
    validate(results)
    results.sort(key=lambda r: PRIORITY_ORDER.get(r.intent, 99))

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
