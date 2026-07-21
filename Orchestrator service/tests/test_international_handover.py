"""Tests for the `is_international` gate on the classification result.

International trips are not serviceable by the pipeline — the airport resolver
only knows Indian airports — so any INT-* tag must flag the whole ticket for
agent handover before entity extraction runs. These are offline unit tests of
the deterministic property; the gate in process.py reuses the same handover
primitives already exercised elsewhere.
"""
from __future__ import annotations

from app.services.pipeline.entity_extractor import (
    EntityExtraction,
    EntityExtractionResult,
)
from app.services.pipeline.intent.models import IntentClassification, IntentResult
from app.services.sqs_consumer.process import _flight_options_confirmed_domestic


def _classify(*results: IntentResult) -> IntentClassification:
    return IntentClassification(results=list(results), raw_response="", usage={})


def _extract_flight_options(*legs: dict) -> EntityExtraction:
    """An EntityExtraction holding one FLIGHT_OPTIONS result with the given legs."""
    return EntityExtraction(
        results=[
            EntityExtractionResult(
                intent="FLIGHT_OPTIONS", payload={"payloads": list(legs)}
            )
        ]
    )


def test_int_tag_is_international():
    c = _classify(
        IntentResult(intent="FLIGHT_OPTIONS", tags=["INT-OPTIONS", "INT-FLIGHT-FARE"])
    )
    assert c.is_international is True


def test_dom_only_is_not_international():
    c = _classify(IntentResult(intent="FLIGHT_OPTIONS", tags=["DOM-OPTIONS"]))
    assert c.is_international is False


def test_mixed_dom_and_int_is_international():
    # A ticket mixing a domestic and an international leg still trips the gate —
    # the whole ticket is handed over (no partial automation).
    c = _classify(
        IntentResult(intent="FLIGHT_OPTIONS", tags=["DOM-OPTIONS", "INT-OPTIONS"])
    )
    assert c.is_international is True


def test_no_tags_is_not_international():
    c = _classify(IntentResult(intent="FLIGHT_OPTIONS", tags=[]))
    assert c.is_international is False


# ── Deterministic resolver veto (_flight_options_confirmed_domestic) ──────────
# Regression for trace 71424337: HYD → Surat (both India) was tagged INT-* by
# the LLM because Surat/STV is missing from the prompt whitelist. The resolver
# stamps isInternational=False on both legs, so the veto downgrades INT → DOM.


def test_veto_overrides_int_when_all_legs_domestic():
    c = _classify(
        IntentResult(intent="FLIGHT_OPTIONS", tags=["INT-OPTIONS", "INT-FLIGHT-FARE"])
    )
    e = _extract_flight_options(
        {"isInternational": False}, {"isInternational": False}
    )
    assert _flight_options_confirmed_domestic(c, e) is True


def test_veto_holds_off_when_a_leg_is_international():
    c = _classify(IntentResult(intent="FLIGHT_OPTIONS", tags=["INT-OPTIONS"]))
    e = _extract_flight_options(
        {"isInternational": False}, {"isInternational": True}
    )
    assert _flight_options_confirmed_domestic(c, e) is False


def test_veto_holds_off_when_a_leg_is_unresolved():
    # A foreign city resolves to "unknown" under the India hint, so the extractor
    # never sets isInternational on that leg — the tag must stand.
    c = _classify(IntentResult(intent="FLIGHT_OPTIONS", tags=["INT-OPTIONS"]))
    e = _extract_flight_options({"isInternational": False}, {})
    assert _flight_options_confirmed_domestic(c, e) is False


def test_veto_holds_off_when_int_rides_on_other_intent():
    # The resolver only checks FLIGHT_OPTIONS routes; an INT-* on TICKET_ISSUANCE
    # is trusted verbatim (see TODO(intl-resolver)).
    c = _classify(
        IntentResult(intent="FLIGHT_OPTIONS", tags=["DOM-OPTIONS"]),
        IntentResult(intent="TICKET_ISSUANCE", tags=["INT-REISSUE"]),
    )
    e = _extract_flight_options({"isInternational": False})
    assert _flight_options_confirmed_domestic(c, e) is False


def test_veto_holds_off_when_no_flight_options_payloads():
    c = _classify(IntentResult(intent="FLIGHT_OPTIONS", tags=["INT-OPTIONS"]))
    e = _extract_flight_options()
    assert _flight_options_confirmed_domestic(c, e) is False
