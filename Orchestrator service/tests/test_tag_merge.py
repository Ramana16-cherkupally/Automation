"""Tests for tag-step → intent merging in the intent classifier.

The tag step only attaches tags to the already-determined intents; it must not
re-classify. The model sometimes hallucinates extra intent entries (e.g. a
boarding-pass or seat ask in a FLIGHT_OPTIONS email surfacing as BOARDING_PASS /
OUT_OF_SCOPE). Those extras must be dropped, not crash the message. A determined
intent that receives no tags is still a hard error.
"""
from __future__ import annotations

import pytest

from app.services.logging import TraceLogger
from app.services.pipeline.intent.classifier import _merge_tags_onto_results
from app.services.pipeline.intent.models import IntentResult


def _tl() -> TraceLogger:
    return TraceLogger(trace_id="test")


def test_exact_match_applies_tags():
    results = [IntentResult(intent="FLIGHT_OPTIONS")]
    parsed = [{"intent": "FLIGHT_OPTIONS", "tags": ["DOM-FLIGHT-FARE"]}]
    _merge_tags_onto_results(results, parsed, _tl())
    assert results[0].tags == ["DOM-FLIGHT-FARE"]


def test_extra_hallucinated_intents_dropped():
    # The reported case: one determined intent, three returned entries.
    results = [IntentResult(intent="FLIGHT_OPTIONS")]
    parsed = [
        {"intent": "FLIGHT_OPTIONS", "tags": ["DOM-FLIGHT-FARE"]},
        {"intent": "BOARDING_PASS", "tags": ["DOM-BOARDING"]},
        {"intent": "OUT_OF_SCOPE", "tags": ["DOM-ANC-SEAT"]},
    ]
    _merge_tags_onto_results(results, parsed, _tl())
    assert [r.intent for r in results] == ["FLIGHT_OPTIONS"]
    assert results[0].tags == ["DOM-FLIGHT-FARE"]


def test_multiple_determined_intents_matched_by_intent():
    results = [
        IntentResult(intent="FLIGHT_OPTIONS"),
        IntentResult(intent="TICKET_ISSUANCE"),
    ]
    # Returned out of order, plus a hallucinated extra — should still match up.
    parsed = [
        {"intent": "TICKET_ISSUANCE", "tags": ["DOM-ISSUANCE"]},
        {"intent": "OUT_OF_SCOPE", "tags": ["DOM-CANCEL"]},
        {"intent": "FLIGHT_OPTIONS", "tags": ["DOM-OPTIONS"]},
    ]
    _merge_tags_onto_results(results, parsed, _tl())
    assert results[0].tags == ["DOM-OPTIONS"]
    assert results[1].tags == ["DOM-ISSUANCE"]


def test_first_entry_wins_for_duplicate_intent():
    results = [IntentResult(intent="FLIGHT_OPTIONS")]
    parsed = [
        {"intent": "FLIGHT_OPTIONS", "tags": ["DOM-OPTIONS"]},
        {"intent": "FLIGHT_OPTIONS", "tags": ["DOM-FLIGHT-FARE"]},
    ]
    _merge_tags_onto_results(results, parsed, _tl())
    assert results[0].tags == ["DOM-OPTIONS"]


def test_determined_intent_without_tags_raises():
    results = [IntentResult(intent="FLIGHT_OPTIONS")]
    # Tag step returned only an unrelated (hallucinated) intent.
    parsed = [{"intent": "BOARDING_PASS", "tags": ["DOM-BOARDING"]}]
    with pytest.raises(ValueError, match="FLIGHT_OPTIONS"):
        _merge_tags_onto_results(results, parsed, _tl())
