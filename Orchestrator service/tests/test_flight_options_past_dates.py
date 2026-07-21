"""Tests for the post-extraction past-date annotation.

The LLM only extracts dates; `_flag_past_date_errors` compares them to today and
records (a) per-payload ``pastDateLegs`` for the sender/renderer and (b) a
top-level ``dateErrors`` array that is persisted so a follow-up reply has the
context to map a revised date to the right leg.
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Dict, List

from app.services.logging import TraceLogger
from app.services.pipeline.entity_extractor import _flag_past_date_errors

_FUTURE = (date.today() + timedelta(days=30)).isoformat()
_PAST = (date.today() - timedelta(days=5)).isoformat()


def _wrap(payloads: List[Dict[str, Any]]) -> Dict[str, Any]:
    return {"result": "SUCCESS", "payloads": payloads}


def _oneway(dep: str) -> Dict[str, Any]:
    return {
        "payloadIndex": 1,
        "tripType": "oneWay",
        "fromCityName": "Hyderabad", "toCityName": "Bangalore",
        "depDate": dep,
    }


def test_future_oneway_has_no_errors():
    payload = _wrap([_oneway(_FUTURE)])
    _flag_past_date_errors(payload, tl=TraceLogger())
    assert payload["payloads"][0]["pastDateLegs"] == []
    assert payload["dateErrors"] == []


def test_past_oneway_flags_outbound_and_records_error():
    payload = _wrap([_oneway(_PAST)])
    _flag_past_date_errors(payload, tl=TraceLogger())
    assert payload["payloads"][0]["pastDateLegs"] == ["outbound"]
    errs = payload["dateErrors"]
    assert len(errs) == 1
    assert errs[0]["leg"] == "outbound"
    assert errs[0]["rejectedDate"] == _PAST
    assert errs[0]["route"] == "Hyderabad → Bangalore"


def test_roundtrip_past_outbound_only():
    rt = {
        "payloadIndex": 1, "tripType": "roundTrip",
        "fromCityName": "Chennai", "toCityName": "Hyderabad",
        "depDate": _PAST, "arrDate": _FUTURE,
    }
    payload = _wrap([rt])
    _flag_past_date_errors(payload, tl=TraceLogger())
    assert payload["payloads"][0]["pastDateLegs"] == ["outbound"]
    assert [e["leg"] for e in payload["dateErrors"]] == ["outbound"]


def test_roundtrip_both_legs_past_records_both_with_reversed_return_route():
    rt = {
        "payloadIndex": 1, "tripType": "roundTrip",
        "fromCityName": "Chennai", "toCityName": "Hyderabad",
        "depDate": _PAST, "arrDate": _PAST,
    }
    payload = _wrap([rt])
    _flag_past_date_errors(payload, tl=TraceLogger())
    assert payload["payloads"][0]["pastDateLegs"] == ["outbound", "return"]
    by_leg = {e["leg"]: e for e in payload["dateErrors"]}
    assert by_leg["outbound"]["route"] == "Chennai → Hyderabad"
    assert by_leg["return"]["route"] == "Hyderabad → Chennai"


def test_stale_fields_are_overwritten():
    # A value echoed from a prior turn must not survive when the date is now valid.
    p = _oneway(_FUTURE)
    p["pastDateLegs"] = ["outbound"]
    payload = _wrap([p])
    payload["dateErrors"] = [{"leg": "outbound", "stale": True}]
    _flag_past_date_errors(payload, tl=TraceLogger())
    assert payload["payloads"][0]["pastDateLegs"] == []
    assert payload["dateErrors"] == []
