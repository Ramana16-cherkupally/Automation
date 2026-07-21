"""Tests for the connecting-itinerary forward-chain backstop.

Covers ``_consolidate_forward_chain``: a pasted options/itinerary table that
chains through a connection (e.g. the HYD→DEL→PGH sample, two rows under one
"Option 1", same date) must collapse to ONE oneWay HYD→PGH search — not two —
while genuine multi-city manifests, round-trip mirrors, and different-date legs
are left untouched.
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from app.services.logging import TraceLogger
from app.services.pipeline.entity_extractor import _consolidate_forward_chain


def _leg(
    *,
    from_iata: str,
    to_iata: str,
    dep: str,
    flight: Optional[str] = None,
    adults: int = 1,
    children: int = 0,
    infant: int = 0,
    index: int = 1,
) -> Dict[str, Any]:
    return {
        "payloadIndex": index,
        "tripType": "oneWay",
        "fromCityName": from_iata,
        "toCityName": to_iata,
        "fromCity": from_iata,
        "toCity": to_iata,
        "toCountry": "IN",
        "depDate": dep,
        "arrDate": None,
        "preferences": {"flightNumber": flight, "timeFrom": "00:00", "timeTill": "23:59"},
        "noOfAdults": adults,
        "noOfChildren": children,
        "noOfInfant": infant,
    }


def _success(payloads: List[Dict[str, Any]]) -> Dict[str, Any]:
    return {
        "result": "SUCCESS",
        "totalPayloads": len(payloads),
        "payloads": payloads,
        "missingFields": [],
    }


def test_connecting_itinerary_collapses_to_single_oneway():
    # The HYD→DEL→PGH sample: two legs, same date, one option.
    fp = _success(
        [
            _leg(from_iata="HYD", to_iata="DEL", dep="2026-06-29", flight="6E6281", index=1),
            _leg(from_iata="DEL", to_iata="PGH", dep="2026-06-29", flight="6E7425", index=2),
        ]
    )
    _consolidate_forward_chain(fp, tl=TraceLogger())

    assert fp["totalPayloads"] == 1
    p = fp["payloads"][0]
    assert p["tripType"] == "oneWay"
    assert p["fromCity"] == "HYD" and p["toCity"] == "PGH"
    assert p["toCityName"] == "PGH"
    assert p["depDate"] == "2026-06-29"
    # No single flight number can pin a connecting A→C journey.
    assert p["preferences"]["flightNumber"] is None


def test_three_leg_chain_collapses_to_endpoints():
    fp = _success(
        [
            _leg(from_iata="AAA", to_iata="BBB", dep="2026-06-29", index=1),
            _leg(from_iata="BBB", to_iata="CCC", dep="2026-06-29", index=2),
            _leg(from_iata="CCC", to_iata="DDD", dep="2026-06-29", index=3),
        ]
    )
    _consolidate_forward_chain(fp, tl=TraceLogger())

    assert fp["totalPayloads"] == 1
    p = fp["payloads"][0]
    assert p["fromCity"] == "AAA" and p["toCity"] == "DDD"


def test_round_trip_mirror_is_not_forward_collapsed():
    # Returns to origin → a round trip, handled by the mirror consolidator, not here.
    fp = _success(
        [
            _leg(from_iata="HYD", to_iata="BLR", dep="2026-07-11", index=1),
            _leg(from_iata="BLR", to_iata="HYD", dep="2026-07-11", index=2),
        ]
    )
    _consolidate_forward_chain(fp, tl=TraceLogger())
    assert fp["totalPayloads"] == 2


def test_different_dates_not_collapsed():
    # Legs on different dates are a genuine multi-city itinerary, not a connection.
    fp = _success(
        [
            _leg(from_iata="HYD", to_iata="DEL", dep="2026-06-29", index=1),
            _leg(from_iata="DEL", to_iata="PGH", dep="2026-06-30", index=2),
        ]
    )
    _consolidate_forward_chain(fp, tl=TraceLogger())
    assert fp["totalPayloads"] == 2


def test_manifest_distinct_routes_not_collapsed():
    # The 8-pax manifest shape: separate routes converging on HYD do NOT chain
    # (a leg's destination != the next leg's origin), so they stay separate.
    fp = _success(
        [
            _leg(from_iata="IXR", to_iata="HYD", dep="2026-04-15", adults=1, index=1),
            _leg(from_iata="SAG", to_iata="HYD", dep="2026-04-15", adults=4, index=2),
            _leg(from_iata="JLG", to_iata="HYD", dep="2026-04-15", adults=3, index=3),
        ]
    )
    _consolidate_forward_chain(fp, tl=TraceLogger())
    assert fp["totalPayloads"] == 3


def test_differing_pax_chain_not_collapsed():
    fp = _success(
        [
            _leg(from_iata="HYD", to_iata="DEL", dep="2026-06-29", adults=2, index=1),
            _leg(from_iata="DEL", to_iata="PGH", dep="2026-06-29", adults=1, index=2),
        ]
    )
    _consolidate_forward_chain(fp, tl=TraceLogger())
    assert fp["totalPayloads"] == 2


def test_failed_result_untouched():
    fp = _success(
        [
            _leg(from_iata="HYD", to_iata="DEL", dep="2026-06-29", index=1),
            _leg(from_iata="DEL", to_iata="PGH", dep="2026-06-29", index=2),
        ]
    )
    fp["result"] = "FAILED"
    _consolidate_forward_chain(fp, tl=TraceLogger())
    assert fp["totalPayloads"] == 2
