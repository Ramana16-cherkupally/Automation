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
import re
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

    # Business rule: the first inbound mail of a thread can never be
    # TICKET_ISSUANCE — fares must be shown before any booking proceeds — so a
    # first-mail booking request is forced to FLIGHT_OPTIONS regardless of how
    # complete its details are. Applied here (before tagging) so tags are
    # assigned for the corrected intent. See _enforce_first_mail_options_rule.
    _enforce_first_mail_options_rule(results, messages, tl)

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

        _merge_tags_onto_results(taggable, parsed_tags, tl)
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


# Existing-booking / reissue signals in the latest customer turn. When the
# first inbound mail carries one of these, a TICKET_ISSUANCE classification
# refers to changing an EXISTING booking (Scenario B in INTENT_PROMPT) and is
# allowed to stand. Without such a signal, a first-mail TICKET_ISSUANCE is a
# new-booking request that must show fares first.
_REISSUE_SIGNAL_RE = re.compile(
    r"\bPNR\b"
    r"|\bre-?issue\w*"
    r"|\breschedul\w*"
    r"|\bprepone\w*|\bpostpone\w*"
    r"|\bchange\s+(?:my\s+|the\s+)?(?:flight|ticket|booking|date|timing|time)"
    r"|\bmodify\s+(?:my\s+|the\s+)?(?:flight|ticket|booking)"
    r"|\bmy\s+(?:existing\s+)?(?:ticket|flight|booking|pnr)\b",
    re.IGNORECASE,
)


def _latest_user_text(messages: List[Dict[str, Any]]) -> str:
    """Concatenated text of the latest ``user`` turn (the mail being classified)."""
    for m in reversed(messages):
        if m.get("role") == "user":
            return "".join(
                block.get("text", "")
                for block in (m.get("content") or [])
                if isinstance(block, dict) and "text" in block
            )
    return ""


def _is_first_inbound(messages: List[Dict[str, Any]]) -> bool:
    """True when no prior agent reply exists in history — i.e. the latest
    customer turn is the first inbound mail of the thread, so no flight options
    or fare have ever been shown."""
    return not any(m.get("role") == "assistant" for m in messages)


def _enforce_first_mail_options_rule(
    results: List[IntentResult],
    messages: List[Dict[str, Any]],
    tl: TraceLogger,
) -> None:
    """Force a first-mail TICKET_ISSUANCE down to FLIGHT_OPTIONS in place.

    The first inbound mail must always be FLIGHT_OPTIONS — fares must be shown
    before any booking proceeds — even when the customer supplies a complete
    fare, flight number, and route. The sole exception is a reissue/reschedule
    of an EXISTING booking (Scenario B), detected by a reissue signal in the
    latest customer turn; those are left untouched.
    """
    if not _is_first_inbound(messages):
        return
    if not any(r.intent == "TICKET_ISSUANCE" for r in results):
        return
    if _REISSUE_SIGNAL_RE.search(_latest_user_text(messages)):
        tl.info(
            step="INTENT.FIRST_MAIL_GUARD.REISSUE_KEPT",
            message="First-mail TICKET_ISSUANCE kept — reissue of an existing booking",
            data={"intents": [r.intent for r in results]},
        )
        return

    before = [r.intent for r in results]
    has_options = any(r.intent == "FLIGHT_OPTIONS" for r in results)
    rewritten: List[IntentResult] = []
    for r in results:
        if r.intent == "TICKET_ISSUANCE":
            if has_options:
                continue  # FLIGHT_OPTIONS already present — drop the duplicate
            r.intent = "FLIGHT_OPTIONS"
            r.tags = []
            has_options = True
        rewritten.append(r)
    results[:] = rewritten

    tl.info(
        step="INTENT.FIRST_MAIL_GUARD.DOWNGRADED",
        message="First-mail TICKET_ISSUANCE downgraded to FLIGHT_OPTIONS (no prior fare shown)",
        data={"before": before, "after": [r.intent for r in results]},
    )


def _merge_tags_onto_results(
    taggable: List[IntentResult],
    parsed_tags: List[Dict[str, Any]],
    tl: TraceLogger,
) -> None:
    """Map tags from the tag-step response onto matching IntentResults by intent.

    The tag step's only job is to attach tags to the already-determined intents;
    it must not re-classify. In practice the model sometimes hallucinates extra
    intent entries (e.g. surfacing BOARDING_PASS / OUT_OF_SCOPE from ancillary
    asks in the email). Those extras are dropped here rather than failing the
    whole message — we key strictly off the determined intents and ignore the
    rest. We still raise ValueError if a determined intent received no tags,
    since that would leave it silently untagged.
    """
    expected = [r.intent for r in taggable]

    # First entry wins for each intent; extra/duplicate entries are ignored.
    tags_by_intent: Dict[str, List[str]] = {}
    for item in parsed_tags:
        intent = item.get("intent")
        if intent in expected and intent not in tags_by_intent:
            tags_by_intent[intent] = list(item.get("tags") or [])

    missing = [intent for intent in expected if intent not in tags_by_intent]
    if missing:
        actual = [item.get("intent") for item in parsed_tags]
        raise ValueError(
            f"Tag step produced no tags for determined intent(s) {missing}; "
            f"returned intents {actual} for determined intents {expected}"
        )

    dropped = [
        item.get("intent")
        for item in parsed_tags
        if item.get("intent") not in expected
    ]
    if dropped:
        tl.warning(
            step="INTENT.TAGS.EXTRA_DROPPED",
            message="Tag step returned extra intents not in determined set — dropped",
            data={"determined": expected, "dropped": dropped},
        )

    for r in taggable:
        r.tags = tags_by_intent[r.intent]
