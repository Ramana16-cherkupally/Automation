"""Tests that a search returning zero flights renders a clean "no flights
available" notice — not the "we couldn't fetch options / agent will follow up"
failure notice, which is reserved for searches that could not complete.
"""
from __future__ import annotations

from typing import Any, Dict, List

from app.services.logging import TraceLogger
from app.services.trexedia.renderer import render_flight_options_html
from app.services.trexedia.renderer_common import process_search_result


def _empty_search(from_city: str = "JLG", to_city: str = "HYD", sectors: int = 1) -> Dict[str, Any]:
    return {
        "status": "Failed",
        "searchResults": [
            {"fromCity": from_city, "toCity": to_city, "flightResBean": []}
            for _ in range(sectors)
        ],
    }


def _payload(src: str = "JLG", dst: str = "HYD", **extra: Any) -> Dict[str, Any]:
    base = {
        "tripType": "oneWay",
        "fromCity": src,
        "toCity": dst,
        "fromCityName": src,
        "toCityName": dst,
        "depDate": "2026-06-26",
        "preferences": {},
    }
    base.update(extra)
    return base


def test_process_search_result_reports_raw_option_count():
    # raw_option_count is pre-filter: it counts every flightResBean entry, even
    # ones that would not qualify, so zero means the API returned nothing.
    empty = process_search_result(_payload(), _empty_search())
    assert empty["raw_option_count"] == 0
    assert empty["sector_blocks"]  # the sector is still echoed

    populated = process_search_result(
        _payload(), {"searchResults": [{"flightResBean": [{"direction": []}, {"direction": []}]}]}
    )
    assert populated["raw_option_count"] == 2


async def _render(items: List[Dict[str, Any]]) -> str:
    return await render_flight_options_html(items=items, tl=TraceLogger(), customer_name="Sharath")


async def test_oneway_no_flights_renders_no_options_notice():
    html = await _render([
        {"payload": _payload(), "search": _empty_search(), "search_payload": _payload()}
    ])
    assert "There are no flights available" in html
    assert "share alternative dates" in html
    assert "couldn't fetch options" not in html
    assert "Below are" not in html


async def test_roundtrip_both_legs_empty_renders_no_options_notice():
    rt = _payload(tripType="roundTrip", arrDate="2026-06-30")
    html = await _render([
        {"payload": rt, "search": _empty_search(sectors=2), "search_payload": rt}
    ])
    assert "There are no flights available" in html
    assert "couldn't fetch options" not in html


async def test_multicity_empty_legs_render_per_leg_no_options_notices():
    html = await _render([
        {"payload": _payload("JLG", "HYD"), "search": _empty_search("JLG", "HYD"),
         "search_payload": _payload("JLG", "HYD")},
        {"payload": _payload("HYD", "BLR"), "search": _empty_search("HYD", "BLR"),
         "search_payload": _payload("HYD", "BLR")},
    ])
    assert html.count("There are no flights available") == 2
    assert "LEG 1" in html and "LEG 2" in html
    assert "couldn't fetch options" not in html
