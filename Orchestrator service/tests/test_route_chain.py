"""Tests for the multi-city route-chain header.

Covers the bug where disjoint legs (a leg that does not start where the
previous one ended) were rendered as one continuous arrow chain, fabricating a
connection and dropping the real origin of the later leg.
"""
from __future__ import annotations

from typing import Any, Dict, List

from app.services.trexedia.renderer_multicity import _route_chain


def _leg(from_code: str, from_name: str, to_code: str, to_name: str) -> Dict[str, Any]:
    return {
        "fromCity": from_code,
        "fromCityName": from_name,
        "toCity": to_code,
        "toCityName": to_name,
    }


def test_connected_legs_collapse_into_one_chain():
    payloads: List[Dict[str, Any]] = [
        _leg("HYD", "Hyderabad", "BOM", "Mumbai"),
        _leg("BOM", "Mumbai", "DEL", "Delhi"),
    ]
    assert _route_chain(payloads) == "Hyderabad (HYD) → Mumbai (BOM) → Delhi (DEL)"


def test_disjoint_leg_breaks_the_chain():
    # The reported itinerary: MAA→DEL, then a fresh JAI start, then HYD→MAA.
    payloads: List[Dict[str, Any]] = [
        _leg("MAA", "Chennai", "DEL", "Delhi"),
        _leg("JAI", "Jaipur", "HYD", "Hyderabad"),
        _leg("HYD", "Hyderabad", "MAA", "Chennai"),
    ]
    assert _route_chain(payloads) == (
        "Chennai (MAA) → Delhi (DEL); "
        "Jaipur (JAI) → Hyderabad (HYD) → Chennai (MAA)"
    )


def test_single_leg():
    assert _route_chain([_leg("MAA", "Chennai", "DEL", "Delhi")]) == "Chennai (MAA) → Delhi (DEL)"


def test_empty_payloads():
    assert _route_chain([]) == ""


def test_chain_break_is_case_insensitive_on_codes():
    payloads: List[Dict[str, Any]] = [
        _leg("hyd", "Hyderabad", "bom", "Mumbai"),
        _leg("BOM", "Mumbai", "DEL", "Delhi"),
    ]
    # Lower/upper-case continuation still collapses into one chain
    # (format_city_display normalizes the code to upper-case for display).
    assert _route_chain(payloads) == "Hyderabad (HYD) → Mumbai (BOM) → Delhi (DEL)"
