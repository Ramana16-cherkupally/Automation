"""Shape + taxonomy checks for parsed intent classifier results."""
from __future__ import annotations

from typing import List

from app.services.pipeline.intent.models import IntentResult
from app.services.pipeline.intent.taxonomy import (
    CLASSIFICATION_FAILURE,
    VALID_ANCILLARY_TAGS,
    VALID_INTENTS,
)


def validate_intents(results: List[IntentResult]) -> None:
    """Validate the output of the intent classification step (no tags yet)."""
    if not results:
        raise ValueError("Intent response must contain at least one result")

    intents = [r.intent for r in results]
    unknown = [i for i in intents if i not in VALID_INTENTS]
    if unknown:
        raise ValueError(f"Unknown intent(s) in response: {unknown}")

    if "OUT_OF_SCOPE" in intents and len(intents) > 1:
        raise ValueError(f"OUT_OF_SCOPE must be returned alone, got: {intents}")

    if CLASSIFICATION_FAILURE in intents and len(intents) > 1:
        raise ValueError(
            f"{CLASSIFICATION_FAILURE} must be returned alone, got: {intents}"
        )

    for r in results:
        if r.intent == CLASSIFICATION_FAILURE:
            if not (r.reason and r.reason.strip()):
                raise ValueError(
                    f"{CLASSIFICATION_FAILURE} must include a non-empty 'reason'"
                )


def validate_tags(results: List[IntentResult]) -> None:
    """Validate the output of the tag-assignment step (tags merged onto results).

    Run AFTER tags have been merged onto each non-failure IntentResult.
    """
    for r in results:
        if r.intent == CLASSIFICATION_FAILURE:
            if r.tags:
                raise ValueError(
                    f"{CLASSIFICATION_FAILURE} must not carry tags, got: {r.tags}"
                )
            continue

        if not r.tags:
            raise ValueError(f"{r.intent} must have at least one tag, got none")

        if r.intent == "OUT_OF_SCOPE":
            bad = [t for t in r.tags if t not in VALID_ANCILLARY_TAGS]
            if bad:
                raise ValueError(f"OUT_OF_SCOPE has invalid ancillary tag(s): {bad}")
        else:
            # Primary-tag count/membership checks remain intentionally relaxed
            # during the multi-turn Converse migration — the prompt allows
            # FLIGHT_OPTIONS to carry both OPTIONS and FARE tags, and
            # TICKET_ISSUANCE may carry REISSUE/MISC tags that live in
            # VALID_ANCILLARY_TAGS today. Re-tighten once taxonomy reconciles.
            pass
