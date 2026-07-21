"""Tests for day-aware arrival-time filtering.

Covers the bug where a red-eye flight that crosses midnight (e.g. dep 21:50,
arr 00:35 next day) wrongly satisfied an "arrive by 16:00" constraint because
the old filter compared HH:MM strings only, with no notion of the next-day
arrival.
"""
from __future__ import annotations

from typing import Any, Dict, Optional

from app.services.trexedia.renderer_common import (
    _arrival_day_offset,
    _matches_preferences,
)


def _option(
    *,
    dep_time: str,
    arr_time: str,
    dep_date: Optional[str] = None,
    arr_date: Optional[str] = None,
    stops: int = 0,
    duration: str = "2h 55m",
) -> Dict[str, Any]:
    """Build a minimal Trexedia option matching the real response shape."""
    leg: Dict[str, Any] = {
        "departure_time": dep_time,
        "arrival_time": arr_time,
        "flight_code": "6E",
        "flight_number": "951",
        "source_city_code": "MAA",
        "destination_city_code": "DEL",
    }
    if dep_date is not None:
        leg["departure_date"] = dep_date
    if arr_date is not None:
        leg["arrival_date"] = arr_date
    return {"direction": [{"stops": stops, "duration": duration, "leg": [leg]}]}


# Arrival-by constraint: land by 16:00 on the travel date.
_ARRIVE_BY_1600 = {"arrTimeFrom": "00:00", "arrTimeTill": "16:00"}
_NO_CONSTRAINT = {"arrTimeFrom": "00:00", "arrTimeTill": "23:59"}
_TIERS = {"Saver": 8436.0, "SME": 8546.0, "Corporate": 8189.0}


# ---- _arrival_day_offset ---------------------------------------------------


def test_offset_zero_same_day_via_dates():
    opt = _option(dep_time="13:00", arr_time="15:55", dep_date="16/06/2026", arr_date="16/06/2026")
    assert _arrival_day_offset(opt) == 0


def test_offset_one_next_day_via_dates():
    # The reported red-eye: dep 21:50, arr 00:35 the next morning.
    opt = _option(dep_time="21:50", arr_time="00:35", dep_date="16/06/2026", arr_date="17/06/2026")
    assert _arrival_day_offset(opt) == 1


def test_offset_falls_back_to_time_compare_when_dates_missing():
    # No date fields → arr < dep implies a midnight crossing.
    opt = _option(dep_time="23:45", arr_time="02:40")
    assert _arrival_day_offset(opt) == 1
    opt_same = _option(dep_time="10:20", arr_time="13:20")
    assert _arrival_day_offset(opt_same) == 0


def test_offset_zero_when_everything_missing():
    assert _arrival_day_offset({"direction": []}) == 0


# ---- _matches_preferences (arrival filter) ---------------------------------


def test_red_eye_excluded_by_arrive_by_cutoff():
    # L1-J: dep 21:50 → arr 00:35 (next day). Must NOT satisfy "arrive by 16:00".
    opt = _option(dep_time="21:50", arr_time="00:35", dep_date="16/06/2026", arr_date="17/06/2026")
    assert _matches_preferences(opt, {}, _ARRIVE_BY_1600, _TIERS) is False


def test_same_day_before_cutoff_kept():
    # L1-I: dep 13:00 → arr 15:55, same day. Within "arrive by 16:00".
    opt = _option(dep_time="13:00", arr_time="15:55", dep_date="16/06/2026", arr_date="16/06/2026")
    assert _matches_preferences(opt, {}, _ARRIVE_BY_1600, _TIERS) is True


def test_arrival_exactly_at_cutoff_kept():
    opt = _option(dep_time="13:05", arr_time="16:00", dep_date="16/06/2026", arr_date="16/06/2026")
    assert _matches_preferences(opt, {}, _ARRIVE_BY_1600, _TIERS) is True


def test_same_day_after_cutoff_excluded():
    opt = _option(dep_time="14:00", arr_time="17:00", dep_date="16/06/2026", arr_date="16/06/2026")
    assert _matches_preferences(opt, {}, _ARRIVE_BY_1600, _TIERS) is False


def test_red_eye_kept_when_no_arrival_constraint():
    # Default arrTimeTill (23:59) means no arrival filter — red-eyes allowed.
    opt = _option(dep_time="21:50", arr_time="00:35", dep_date="16/06/2026", arr_date="17/06/2026")
    assert _matches_preferences(opt, {}, _NO_CONSTRAINT, _TIERS) is True


def test_red_eye_excluded_via_fallback_when_dates_missing():
    # Same outcome without date fields, exercising the HH:MM fallback path.
    opt = _option(dep_time="21:50", arr_time="00:35")
    assert _matches_preferences(opt, {}, _ARRIVE_BY_1600, _TIERS) is False
