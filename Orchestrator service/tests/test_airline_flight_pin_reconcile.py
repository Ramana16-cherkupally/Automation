"""Tests for airline reconciliation on flight-number-pinned legs.

Covers the reported case where a customer pasted "Air India Express AI 427":
AI427 is an Air India (AI) service, not Air India Express (IX), so the airline
filter vetoed the very flight the customer named. When a flight number is pinned
its IATA prefix is authoritative — preferredAirline is overwritten to match.
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from app.services.logging import TraceLogger
from app.services.pipeline.entity_extractor import (
    _carrier_from_flight_number,
    _reconcile_airline_when_flight_pinned,
)


def _prefs(flight: Optional[str], airline: Optional[List[str]]) -> Dict[str, Any]:
    return {"flightNumber": flight, "preferredAirline": airline}


def _payload(legs: List[Dict[str, Any]]) -> Dict[str, Any]:
    return {"payloads": legs}


def test_mislabelled_airline_overwritten_from_flight_number():
    # The reported bug: "Air India Express AI 427".
    fp = _payload(
        [{"payloadIndex": 1, "preferences": _prefs("AI427", ["Air India Express"])}]
    )
    _reconcile_airline_when_flight_pinned(fp, tl=TraceLogger())
    assert fp["payloads"][0]["preferences"]["preferredAirline"] == ["Air India"]


def test_return_leg_reconciled_independently():
    fp = _payload(
        [
            {
                "payloadIndex": 1,
                "preferences": _prefs("AI427", ["Air India Express"]),
                "returnPreferences": _prefs("6E830", ["IndiGo"]),
            }
        ]
    )
    _reconcile_airline_when_flight_pinned(fp, tl=TraceLogger())
    leg = fp["payloads"][0]
    assert leg["preferences"]["preferredAirline"] == ["Air India"]
    # Already-correct return leg is left untouched.
    assert leg["returnPreferences"]["preferredAirline"] == ["IndiGo"]


def test_no_flight_number_leaves_airline_untouched():
    fp = _payload(
        [{"payloadIndex": 1, "preferences": _prefs(None, ["Air India Express"])}]
    )
    _reconcile_airline_when_flight_pinned(fp, tl=TraceLogger())
    assert fp["payloads"][0]["preferences"]["preferredAirline"] == ["Air India Express"]


def test_unknown_carrier_code_leaves_airline_untouched():
    fp = _payload([{"payloadIndex": 1, "preferences": _prefs("ZZ999", ["Acme Air"])}])
    _reconcile_airline_when_flight_pinned(fp, tl=TraceLogger())
    assert fp["payloads"][0]["preferences"]["preferredAirline"] == ["Acme Air"]


def test_spaced_flight_number_parsed():
    fp = _payload([{"payloadIndex": 1, "preferences": _prefs("AI 427", None)}])
    _reconcile_airline_when_flight_pinned(fp, tl=TraceLogger())
    assert fp["payloads"][0]["preferences"]["preferredAirline"] == ["Air India"]


def test_carrier_from_flight_number_variants():
    assert _carrier_from_flight_number("6E830") == "IndiGo"
    assert _carrier_from_flight_number("IX 1071") == "Air India Express"
    assert _carrier_from_flight_number("ai427") == "Air India"
    assert _carrier_from_flight_number("ZZ999") is None
    assert _carrier_from_flight_number(None) is None
    assert _carrier_from_flight_number("garbage") is None
