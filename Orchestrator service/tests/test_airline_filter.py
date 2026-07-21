"""Tests for airline-preference matching in `_matches_preferences`.

Covers the bug where a flight was dropped because the model normalized the
airline to its full name ("Akasa Air") while the provider returns the short
name ("Akasa") plus a code ("QP"). The old one-directional substring check
("Akasa Air" in "Akasa QP-1517") failed, hiding every matching flight.
"""
from __future__ import annotations

from typing import Any, Dict

from app.services.trexedia.renderer_common import _matches_preferences

_TIERS = {"Saver": 6229.0, "SME": None, "Corporate": 6156.0}
_OPEN_WINDOW = {
    "timeFrom": "00:00",
    "timeTill": "23:59",
    "arrTimeFrom": "00:00",
    "arrTimeTill": "23:59",
}


def _option(*, code: str, name: str, number: str = "1517") -> Dict[str, Any]:
    leg: Dict[str, Any] = {
        "departure_time": "07:40",
        "arrival_time": "09:20",
        "flight_code": code,
        "flight_name": name,
        "flight_number": number,
    }
    return {"direction": [{"stops": 0, "duration": "1h 40m", "leg": [leg]}]}


def _prefs(airline: Any) -> Dict[str, Any]:
    return {**_OPEN_WINDOW, "preferredAirline": airline}


def test_full_name_matches_short_provider_name():
    opt = _option(code="QP", name="Akasa")
    assert _matches_preferences(opt, {"QP": "Akasa"}, _prefs(["Akasa Air"]), _TIERS) is True


def test_short_name_matches_short_provider_name():
    opt = _option(code="QP", name="Akasa")
    assert _matches_preferences(opt, {"QP": "Akasa"}, _prefs(["Akasa"]), _TIERS) is True


def test_code_matches():
    opt = _option(code="QP", name="Akasa")
    assert _matches_preferences(opt, {"QP": "Akasa"}, _prefs(["QP"]), _TIERS) is True


def test_name_from_airline_map_when_flight_name_missing():
    opt = _option(code="QP", name="")
    assert _matches_preferences(opt, {"QP": "Akasa"}, _prefs(["Akasa Air"]), _TIERS) is True


def test_different_airline_rejected():
    opt = _option(code="QP", name="Akasa")
    assert _matches_preferences(opt, {"QP": "Akasa"}, _prefs(["IndiGo"]), _TIERS) is False


def test_no_preference_keeps_flight():
    opt = _option(code="QP", name="Akasa")
    assert _matches_preferences(opt, {"QP": "Akasa"}, _prefs(None), _TIERS) is True
