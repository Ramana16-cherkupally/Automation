"""Shape + taxonomy checks for parsed intent classifier results."""
from __future__ import annotations

from typing import List

from app.services.pipeline.intent.models import IntentResult
from app.services.pipeline.intent.taxonomy import (
    CLASSIFICATION_FAILURE,
    VALID_ANCILLARY_TAGS,
    VALID_INTENTS,
    VALID_PRIMARY_TAGS,
)


def validate(results: List[IntentResult]) -> None:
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
            if r.tags:
                raise ValueError(
                    f"{CLASSIFICATION_FAILURE} must not carry tags, got: {r.tags}"
                )
            if not (r.reason and r.reason.strip()):
                raise ValueError(
                    f"{CLASSIFICATION_FAILURE} must include a non-empty 'reason'"
                )
        elif r.intent == "OUT_OF_SCOPE":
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
