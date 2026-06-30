"""Step 1 of the orchestration pipeline: classify intent, then assign tags.

Runs two sequential Bedrock Converse calls against the same conversation:

  1. INTENT_PROMPT  -> picks the intent label(s) only (no tags).
  2. TAGGING_PROMPT -> assigns tag(s) for each determined intent.

Tags are merged back onto the IntentResult list so downstream consumers
(entity_extractor, sqs_consumer) see the original `(intent, tags)` shape.
"""
from __future__ import annotations

import json
import logging
from typing import Any, Dict, List

from app.prompts import INTENT_PROMPT, TAGGING_PROMPT
from app.services.llm import Conversation
from app.services.logging import TraceLogger
from app.services.pipeline.intent.history import (
    project_for_intent_step,
    project_for_tags_step,
    total_text_chars,
)
from app.services.pipeline.intent.models import IntentClassification, IntentResult
from app.services.pipeline.intent.parser import parse_response
from app.services.pipeline.intent.taxonomy import CLASSIFICATION_FAILURE, PRIORITY_ORDER
from app.services.pipeline.intent.validator import validate_intents, validate_tags

logger = logging.getLogger(__name__)


async def classify_intent(
    *, messages: List[Dict[str, Any]], tl: TraceLogger
) -> IntentClassification:
    """Run intent classification, then tag assignment, on the customer conversation.

    `messages` is a Bedrock Converse-shaped list (alternating user/assistant
    turns, ending with the latest customer ``user`` turn).
    """
    tl.info(
        step="INTENT.START",
        message="Starting intent classification",
        data={"message_count": len(messages)},
    )

    # Project prior assistant turns into the per-step output shape so each
    # classifier call sees in-context examples matching what it must emit
    # (and doesn't imitate our `{classification, extraction}` storage
    # wrapper). Entity extraction does the same trick per-intent — see
    # `entity_extractor._project_assistant_for_intent`.
    intent_messages = project_for_intent_step(messages)
    tags_messages = project_for_tags_step(messages)
    tl.info(
        step="INTENT.HISTORY_PROJECTED",
        message="Projected assistant turns into per-step output shape",
        data={
            "original_chars": total_text_chars(messages),
            "intent_step_chars": total_text_chars(intent_messages),
            "tags_step_chars": total_text_chars(tags_messages),
            "assistant_turns_projected": sum(
                1 for m in messages if m.get("role") == "assistant"
            ),
        },
    )

    # ── Step 1: intent only ────────────────────────────────────────────
    convo_intent = Conversation(name="intent", system=INTENT_PROMPT.format(), tl=tl)
    raw_intent = await convo_intent.send_with_history(intent_messages)
    parsed_intent = parse_response(raw_intent, tl=tl)
    results: List[IntentResult] = [IntentResult(**item) for item in parsed_intent]
    validate_intents(results)

    tl.info(
        step="INTENT.CLASSIFY.DONE",
        message="Intent classification complete (tags pending)",
        data={
            "intents": [r.intent for r in results],
            "usage": convo_intent.usage_total,
        },
    )

    # ── Step 2: tags for every non-failure intent ──────────────────────
    taggable = [r for r in results if r.intent != CLASSIFICATION_FAILURE]
    raw_tags = ""
    tags_usage: Dict[str, int] = {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0}

    if taggable:
        determined = [r.intent for r in taggable]
        tl.info(
            step="INTENT.TAGS.START",
            message="Starting tag assignment",
            data={"determined_intents": determined},
        )

        convo_tags = Conversation(
            name="intent.tags",
            system=TAGGING_PROMPT.format(determined_intents=json.dumps(determined)),
            tl=tl,
        )
        raw_tags = await convo_tags.send_with_history(tags_messages)
        parsed_tags = parse_response(raw_tags, tl=tl)

        _merge_tags_onto_results(taggable, parsed_tags)
        validate_tags(results)
        tags_usage = convo_tags.usage_total

        tl.info(
            step="INTENT.TAGS.DONE",
            message="Tag assignment complete",
            data={
                "tags": [{"intent": r.intent, "tags": r.tags} for r in taggable],
                "usage": tags_usage,
            },
        )

    results.sort(key=lambda r: PRIORITY_ORDER.get(r.intent, 99))

    total_usage = {
        k: convo_intent.usage_total.get(k, 0) + tags_usage.get(k, 0)
        for k in ("inputTokens", "outputTokens", "totalTokens")
    }
    raw_combined = (
        f"INTENT:\n{raw_intent}" + (f"\n\nTAGS:\n{raw_tags}" if raw_tags else "")
    )

    tl.info(
        step="INTENT.DONE",
        message="Intent classification + tagging complete",
        data={
            "intents": [r.intent for r in results],
            "tags": [t for r in results for t in r.tags],
            "usage": total_usage,
        },
    )
    return IntentClassification(
        results=results,
        raw_response=raw_combined,
        usage=total_usage,
    )


def _merge_tags_onto_results(
    taggable: List[IntentResult], parsed_tags: List[Dict[str, Any]]
) -> None:
    """Map tags from the tag-step response onto matching IntentResults by intent.

    Raises ValueError if the tag response's intent set doesn't exactly match
    the determined intents — silent mis-tagging would be worse than failing.
    """
    expected = [r.intent for r in taggable]
    if len(parsed_tags) != len(expected):
        raise ValueError(
            f"Tag step returned {len(parsed_tags)} entries for "
            f"{len(expected)} determined intents: {expected}"
        )

    actual = [item.get("intent") for item in parsed_tags]
    if sorted(actual) != sorted(expected):
        raise ValueError(
            f"Tag step intents {actual} do not match determined intents {expected}"
        )

    tags_by_intent: Dict[str, List[str]] = {
        item["intent"]: list(item.get("tags") or []) for item in parsed_tags
    }
    for r in taggable:
        r.tags = tags_by_intent[r.intent]
