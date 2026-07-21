"""Tests for FLIGHT_OPTIONS missing-field reconciliation.

Covers the bug where the extractor LLM over-reported a populated field as
missing (e.g. listing the travel date in a "please send X" reply even though
the email clearly stated it). Reconciliation drops any field that is actually
present and rebuilds the traveler message from the corrected list.
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from app.services.logging import TraceLogger
from app.services.pipeline.entity_extractor import (
    _consolidate_exact_mirror_roundtrip,
    _reconcile_flight_option_missing_fields,
)


def _payload(
    *,
    from_name: Optional[str],
    to_name: Optional[str],
    dep: Optional[str],
    arr: Optional[str] = None,
    trip: str = "roundTrip",
) -> Dict[str, Any]:
    return {
        "payloadIndex": 1,
        "tripType": trip,
        "fromCityName": from_name,
        "toCityName": to_name,
        "depDate": dep,
        "arrDate": arr,
    }


def _flight_payload(
    payloads: List[Dict[str, Any]],
    missing: List[Dict[str, Any]],
    *,
    result: str = "FAILED",
    user_message: Optional[str] = "Hi there, the cities and dates are missing.",
) -> Dict[str, Any]:
    return {
        "result": result,
        "payloads": payloads,
        "missingFields": missing,
        "userMessage": user_message,
        "message": "Missing required entities in 1 payload(s).",
    }


def test_present_dates_dropped_keeps_missing_cities():
    # The reported case: cities absent, both dates clearly stated, yet the model
    # listed all four as missing.
    fp = _flight_payload(
        [_payload(from_name=None, to_name=None, dep="2026-06-29", arr="2026-07-03")],
        [{"payloadIndex": 1, "fields": ["fromCityName", "toCityName", "depDate", "arrDate"]}],
        user_message="Hi there, I noticed the departure city, destination city, "
        "travel date, and return date are missing.",
    )
    _reconcile_flight_option_missing_fields(fp, tl=TraceLogger())

    assert fp["missingFields"] == [
        {"payloadIndex": 1, "fields": ["fromCityName", "toCityName"]}
    ]
    assert fp["result"] == "FAILED"
    # Rebuilt message names only the genuinely-missing fields.
    msg = fp["userMessage"]
    assert "departure city" in msg and "destination city" in msg
    assert "travel date" not in msg and "return date" not in msg


def test_overasking_message_rebuilt_even_when_missingfields_consistent():
    # The reported Vincent case: the structured missingFields correctly lists
    # only the two cities (nothing to drop), the dates were extracted, yet the
    # model's free-text userMessage ALSO asks for the travel/return date.
    # The message must be rebuilt from the structured list so the dates — which
    # the customer already supplied — are not asked for again.
    fp = _flight_payload(
        [_payload(from_name=None, to_name=None, dep="2026-06-29", arr="2026-07-03")],
        [{"payloadIndex": 1, "fields": ["fromCityName", "toCityName"]}],
        user_message="Hi Vincent, I need the departure city, destination city, "
        "travel date, and return date to proceed with your flight booking.",
    )
    _reconcile_flight_option_missing_fields(fp, tl=TraceLogger())

    assert fp["missingFields"] == [
        {"payloadIndex": 1, "fields": ["fromCityName", "toCityName"]}
    ]
    assert fp["result"] == "FAILED"
    msg = fp["userMessage"]
    assert msg.startswith("Hi Vincent,")
    assert "departure city" in msg and "destination city" in msg
    assert "travel date" not in msg and "return date" not in msg


def test_failed_with_empty_missing_fields_escalates():
    # The "none of the fields are missing" edge: result is FAILED but the
    # structured missingFields is empty. There is nothing coherent to ask the
    # customer for, so escalate to an agent rather than send an empty request.
    fp = _flight_payload(
        [_payload(from_name="Hyderabad", to_name="Bangalore", dep="2026-06-29")],
        [],
        user_message="Hi there, something is missing.",
    )
    fp["payloads"][0]["tripType"] = "oneWay"
    _reconcile_flight_option_missing_fields(fp, tl=TraceLogger())

    assert fp["result"] == "AGENT_ESCALATION"
    assert fp["userMessage"] is None
    assert fp["missingFields"] == []


def test_greeting_with_name_preserved_on_rebuild():
    fp = _flight_payload(
        [_payload(from_name="Mumbai", to_name=None, dep="2026-06-29")],
        [{"payloadIndex": 1, "fields": ["fromCityName", "toCityName"]}],
        user_message="Hi Vincent, the departure city and destination city are missing.",
        result="FAILED",
    )
    fp["payloads"][0]["tripType"] = "oneWay"
    _reconcile_flight_option_missing_fields(fp, tl=TraceLogger())

    # fromCityName ("Mumbai") was present and dropped; only destination remains.
    assert fp["missingFields"] == [{"payloadIndex": 1, "fields": ["toCityName"]}]
    msg = fp["userMessage"]
    assert msg.startswith("Hi Vincent,")
    assert "destination city" in msg
    assert "departure city" not in msg
    assert "this detail" in msg  # singular


def test_all_overreported_escalates():
    fp = _flight_payload(
        [_payload(from_name="Hyderabad", to_name="Bangalore", dep="2026-06-29")],
        [{"payloadIndex": 1, "fields": ["fromCityName", "toCityName", "depDate"]}],
        user_message="Hi there, the cities and date are missing.",
    )
    fp["payloads"][0]["tripType"] = "oneWay"
    _reconcile_flight_option_missing_fields(fp, tl=TraceLogger())

    assert fp["result"] == "AGENT_ESCALATION"
    assert fp["userMessage"] is None
    assert fp["missingFields"] == []


def test_non_failed_result_is_untouched():
    fp = _flight_payload(
        [_payload(from_name=None, to_name=None, dep="2026-06-29")],
        [{"payloadIndex": 1, "fields": ["depDate"]}],
        result="SUCCESS",
        user_message=None,
    )
    snapshot = dict(fp)
    _reconcile_flight_option_missing_fields(fp, tl=TraceLogger())
    assert fp == snapshot


def test_multi_payload_drops_only_present_fields():
    fp = _flight_payload(
        [
            _payload(from_name="Delhi", to_name=None, dep="2026-06-29", trip="oneWay"),
            {
                "payloadIndex": 2,
                "tripType": "oneWay",
                "fromCityName": None,
                "toCityName": "Goa",
                "depDate": None,
            },
        ],
        [
            {"payloadIndex": 1, "fields": ["fromCityName", "toCityName"]},
            {"payloadIndex": 2, "fields": ["fromCityName", "toCityName", "depDate"]},
        ],
    )
    _reconcile_flight_option_missing_fields(fp, tl=TraceLogger())

    assert fp["missingFields"] == [
        {"payloadIndex": 1, "fields": ["toCityName"]},
        {"payloadIndex": 2, "fields": ["fromCityName", "depDate"]},
    ]
    # Union of remaining customer-facing labels, in canonical order.
    msg = fp["userMessage"]
    assert "departure city" in msg and "destination city" in msg and "travel date" in msg


# ── exact-mirror → roundTrip consolidation ───────────────────────────────────


def _leg(
    *,
    from_iata: str,
    to_iata: str,
    dep: str,
    flight: str,
    adults: int = 1,
    children: int = 0,
    infant: int = 0,
    index: int = 1,
) -> Dict[str, Any]:
    return {
        "payloadIndex": index,
        "tripType": "oneWay",
        "fromCity": from_iata,
        "toCity": to_iata,
        "depDate": dep,
        "arrDate": None,
        "preferences": {"flightNumber": flight, "timeFrom": "00:00", "timeTill": "23:59"},
        "returnPreferences": None,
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


def test_sameday_mirror_consolidates_to_roundtrip():
    fp = _success(
        [
            _leg(from_iata="HYD", to_iata="BLR", dep="2026-07-11", flight="IX2934", index=1),
            _leg(from_iata="BLR", to_iata="HYD", dep="2026-07-11", flight="6E638", index=2),
        ]
    )
    _consolidate_exact_mirror_roundtrip(fp, tl=TraceLogger())

    assert fp["totalPayloads"] == 1
    p = fp["payloads"][0]
    assert p["tripType"] == "roundTrip"
    assert p["fromCity"] == "HYD" and p["toCity"] == "BLR"
    assert p["depDate"] == "2026-07-11" and p["arrDate"] == "2026-07-11"
    assert p["preferences"]["flightNumber"] == "IX2934"
    assert p["returnPreferences"]["flightNumber"] == "6E638"


def test_different_date_mirror_uses_return_date_as_arr():
    fp = _success(
        [
            _leg(from_iata="DEL", to_iata="BLR", dep="2026-06-28", flight="AI2819", index=1),
            _leg(from_iata="BLR", to_iata="DEL", dep="2026-07-04", flight="AI2486", index=2),
        ]
    )
    _consolidate_exact_mirror_roundtrip(fp, tl=TraceLogger())

    p = fp["payloads"][0]
    assert p["tripType"] == "roundTrip"
    assert p["depDate"] == "2026-06-28" and p["arrDate"] == "2026-07-04"


def test_identical_leg_prefs_leave_returnpreferences_null():
    legs = [
        _leg(from_iata="HYD", to_iata="BLR", dep="2026-07-11", flight="IX2934", index=1),
        _leg(from_iata="BLR", to_iata="HYD", dep="2026-07-11", flight="IX2934", index=2),
    ]
    legs[1]["preferences"] = dict(legs[0]["preferences"])  # identical filters both ways
    fp = _success(legs)
    _consolidate_exact_mirror_roundtrip(fp, tl=TraceLogger())

    p = fp["payloads"][0]
    assert p["tripType"] == "roundTrip"
    assert p["returnPreferences"] is None  # return reuses outbound preferences


def test_differing_pax_not_consolidated():
    fp = _success(
        [
            _leg(from_iata="HYD", to_iata="BLR", dep="2026-07-11", flight="IX2934", adults=2, index=1),
            _leg(from_iata="BLR", to_iata="HYD", dep="2026-07-11", flight="6E638", adults=1, index=2),
        ]
    )
    _consolidate_exact_mirror_roundtrip(fp, tl=TraceLogger())
    assert fp["totalPayloads"] == 2
    assert all(p["tripType"] == "oneWay" for p in fp["payloads"])


def test_non_mirror_third_city_not_consolidated():
    fp = _success(
        [
            _leg(from_iata="HYD", to_iata="BLR", dep="2026-07-11", flight="IX2934", index=1),
            _leg(from_iata="BLR", to_iata="MAA", dep="2026-07-12", flight="6E638", index=2),
        ]
    )
    _consolidate_exact_mirror_roundtrip(fp, tl=TraceLogger())
    assert fp["totalPayloads"] == 2


def test_return_before_outbound_not_consolidated():
    fp = _success(
        [
            _leg(from_iata="HYD", to_iata="BLR", dep="2026-07-11", flight="IX2934", index=1),
            _leg(from_iata="BLR", to_iata="HYD", dep="2026-07-09", flight="6E638", index=2),
        ]
    )
    _consolidate_exact_mirror_roundtrip(fp, tl=TraceLogger())
    assert fp["totalPayloads"] == 2


def test_failed_result_not_consolidated():
    fp = _success(
        [
            _leg(from_iata="HYD", to_iata="BLR", dep="2026-07-11", flight="IX2934", index=1),
            _leg(from_iata="BLR", to_iata="HYD", dep="2026-07-11", flight="6E638", index=2),
        ]
    )
    fp["result"] = "FAILED"
    _consolidate_exact_mirror_roundtrip(fp, tl=TraceLogger())
    assert fp["totalPayloads"] == 2
