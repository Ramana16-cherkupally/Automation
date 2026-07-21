"""Tests for dropping already-departed flights from same-day searches.

A flight whose departure date+time (reported by Trexedia in local IST) is in the
past is unbookable, so it must not appear in the customer's options. Future-dated
flights are always ahead of "now" and are left untouched.
"""
from __future__ import annotations

from datetime import timedelta
from typing import Any, Dict

from app.services.trexedia.renderer_common import (
    _now_ist,
    _option_has_departed,
    process_search_result,
)


def _option(dep_date: str, dep_time: str) -> Dict[str, Any]:
    return {
        "direction": [
            {
                "stops": 0,
                "duration": "1h 15m",
                "leg": [
                    {
                        "flight_code": "6E",
                        "flight_number": "1",
                        "departure_time": dep_time,
                        "arrival_time": "23:59",
                        "departure_date": dep_date,
                        "arrival_date": dep_date,
                    }
                ],
            }
        ],
        "fareList": [],
    }


def test_option_has_departed_today_before_now():
    now = _now_ist()
    earlier = now - timedelta(hours=2)
    opt = _option(earlier.strftime("%d/%m/%Y"), earlier.strftime("%H:%M"))
    assert _option_has_departed(opt, now) is True


def test_option_not_departed_today_after_now():
    now = _now_ist()
    later = now + timedelta(hours=2)
    opt = _option(later.strftime("%d/%m/%Y"), later.strftime("%H:%M"))
    assert _option_has_departed(opt, now) is False


def test_future_date_never_departed():
    now = _now_ist()
    tomorrow = (now + timedelta(days=1)).strftime("%d/%m/%Y")
    # An early-morning departure tomorrow is still in the future.
    opt = _option(tomorrow, "06:00")
    assert _option_has_departed(opt, now) is False


def test_missing_time_is_kept():
    now = _now_ist()
    opt = _option(now.strftime("%d/%m/%Y"), "")
    assert _option_has_departed(opt, now) is False


def test_process_search_result_drops_departed_same_day_option():
    now = _now_ist()
    today = now.strftime("%d/%m/%Y")
    earlier = now - timedelta(hours=2)
    later = now + timedelta(hours=2)
    search = {
        "searchResults": [
            {
                "fromCity": "HYD",
                "toCity": "BLR",
                "departureDate": today,
                "airlineMap": {"6E": "Indigo"},
                "flightResBean": [
                    _option(earlier.strftime("%d/%m/%Y"), earlier.strftime("%H:%M")),
                    _option(later.strftime("%d/%m/%Y"), later.strftime("%H:%M")),
                ],
            }
        ]
    }
    payload = {"fromCity": "HYD", "toCity": "BLR", "tripType": "oneWay", "preferences": {}}
    result = process_search_result(payload, search)
    assert result["qualified_count"] == 1
