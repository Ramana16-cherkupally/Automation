"""Tests for the multi-city renderer's leg captions and option codes.

Locks down two fixes for itineraries that mix round trips with one-ways:

  - Return-sector captions resolve the RIGHT city name per direction (a round
    trip's return sector no longer renders the outbound's name against the
    return code, i.e. the old "Chennai (VTZ)" garble is gone).
  - Every rendered sector gets its own sequential LEG number + unique L{n}-*
    codes, so a round trip's outbound and return never collide on the same code.

Also pins the no-change guarantee for pure multi-one-way itineraries: their
LEG numbering and codes stay exactly as before.
"""
from __future__ import annotations

from typing import Any, Dict, List

from app.services.trexedia.renderer_multicity import render_multicity_html
from app.services.trexedia.time_zones import classify_zone


def _sector_block(
    *, from_city: str, to_city: str, dep_date: str, dep_time: str = "08:00", flight: str = "100"
) -> Dict[str, Any]:
    """One renderable sector with a single non-stop option in its time zone."""
    option = {
        "direction": [
            {
                "stops": 0,
                "duration": "1h 0m",
                "leg": [
                    {
                        "flight_code": "6E",
                        "flight_number": flight,
                        "departure_time": dep_time,
                        "arrival_time": "09:00",
                        "departure_date": dep_date,
                        "arrival_date": dep_date,
                        "source_city_code": from_city,
                        "destination_city_code": to_city,
                    }
                ],
            }
        ]
    }
    tiers = {"Saver": 1000.0, "SME": 1100.0, "Corporate": 1050.0}
    return {
        "from_city": from_city,
        "to_city": to_city,
        "departure_date": dep_date,
        "airline_map": {"6E": "IndiGo"},
        "by_zone": {classify_zone(dep_time): [(option, tiers)]},
        "preferences": {},
    }


def _payload(*, trip: str, from_city: str, from_name: str, to_city: str, to_name: str) -> Dict[str, Any]:
    return {
        "tripType": trip,
        "fromCity": from_city,
        "fromCityName": from_name,
        "toCity": to_city,
        "toCityName": to_name,
    }


def test_open_jaw_mix_roundtrip_oneway_captions_and_codes():
    # The reported itinerary: RT MAA<->VTZ, open-jaw oneWays MAA->TRZ and
    # IXM->MAA, RT MAA<->CJB.
    rt1 = _payload(trip="roundTrip", from_city="MAA", from_name="Chennai", to_city="VTZ", to_name="Vizag")
    ow1 = _payload(trip="oneWay", from_city="MAA", from_name="Chennai", to_city="TRZ", to_name="Trichy")
    ow2 = _payload(trip="oneWay", from_city="IXM", from_name="Madurai", to_city="MAA", to_name="Chennai")
    rt2 = _payload(trip="roundTrip", from_city="MAA", from_name="Chennai", to_city="CJB", to_name="Coimbatore")

    items: List[Dict[str, Any]] = [
        {
            "payload": rt1,
            "processed": {
                "sector_blocks": [
                    _sector_block(from_city="MAA", to_city="VTZ", dep_date="2026-07-14", dep_time="16:30", flight="2698"),
                    _sector_block(from_city="VTZ", to_city="MAA", dep_date="2026-07-17", dep_time="18:35", flight="6089"),
                ]
            },
        },
        {"payload": ow1, "processed": {"sector_blocks": [
            _sector_block(from_city="MAA", to_city="TRZ", dep_date="2026-07-22", dep_time="07:10", flight="7298")]}},
        {"payload": ow2, "processed": {"sector_blocks": [
            _sector_block(from_city="IXM", to_city="MAA", dep_date="2026-07-23", dep_time="16:10", flight="7684")]}},
        {
            "payload": rt2,
            "processed": {
                "sector_blocks": [
                    _sector_block(from_city="MAA", to_city="CJB", dep_date="2026-07-28", dep_time="09:55", flight="479"),
                    _sector_block(from_city="CJB", to_city="MAA", dep_date="2026-07-30", dep_time="19:55", flight="659"),
                ]
            },
        },
    ]

    html = render_multicity_html(rendered_items=items, customer_name="Rekha M")

    # Six sequential legs, each with its own number.
    for n in range(1, 7):
        assert f"LEG {n} —" in html
    assert "LEG 7" not in html

    # Return-sector captions name the RIGHT city per direction — no outbound name
    # bleeding onto the return code (the old garble).
    assert "Chennai (MAA) → Visakhapatnam (VTZ)" not in html  # name is "Vizag" here, not Visakhapatnam
    assert "Chennai (MAA) → Vizag (VTZ)" in html               # LEG 1 outbound
    assert "Vizag (VTZ) → Chennai (MAA)" in html               # LEG 2 return — correct, not "Chennai (VTZ)"
    assert "Chennai (VTZ)" not in html                         # the exact garble must be gone
    assert "Madurai (IXM) → Chennai (MAA)" in html             # LEG 4 — open-jaw return, now its own leg
    assert "Coimbatore (CJB) → Chennai (MAA)" in html          # LEG 6 return

    # Option codes are unique and sequential — outbound/return of a round trip no
    # longer share a code. Count the table cell (">code<") so the literal codes in
    # the confirm-example sentence don't inflate the count.
    for code in ("L1-A", "L2-A", "L3-A", "L4-A", "L5-A", "L6-A"):
        assert html.count(f">{code}<") == 1


def test_pure_multi_oneway_numbering_unchanged():
    # Three independent one-ways → LEG 1/2/3 with L1-A/L2-A/L3-A, exactly as the
    # pre-fix renderer produced (each one-way is one sector = one leg).
    items: List[Dict[str, Any]] = [
        {"payload": _payload(trip="oneWay", from_city="HYD", from_name="Hyderabad", to_city="BLR", to_name="Bangalore"),
         "processed": {"sector_blocks": [_sector_block(from_city="HYD", to_city="BLR", dep_date="2026-07-02")]}},
        {"payload": _payload(trip="oneWay", from_city="BLR", from_name="Bangalore", to_city="DEL", to_name="Delhi"),
         "processed": {"sector_blocks": [_sector_block(from_city="BLR", to_city="DEL", dep_date="2026-07-04")]}},
        {"payload": _payload(trip="oneWay", from_city="DEL", from_name="Delhi", to_city="MAA", to_name="Chennai"),
         "processed": {"sector_blocks": [_sector_block(from_city="DEL", to_city="MAA", dep_date="2026-07-06")]}},
    ]

    html = render_multicity_html(rendered_items=items, customer_name=None)

    assert "Hyderabad (HYD) → Bangalore (BLR)" in html
    assert "Bangalore (BLR) → Delhi (DEL)" in html
    assert "Delhi (DEL) → Chennai (MAA)" in html
    for n, code in ((1, "L1-A"), (2, "L2-A"), (3, "L3-A")):
        assert f"LEG {n} —" in html
        assert html.count(f">{code}<") == 1
    assert "LEG 4" not in html


def test_code_only_payload_caption_enriched_with_city_name():
    # IATA pass-through emails carry the bare code as the city name (fromCityName
    # == "MAA"). The caption should still show the friendly city via reverse lookup.
    items: List[Dict[str, Any]] = [
        {"payload": _payload(trip="oneWay", from_city="MAA", from_name="MAA", to_city="TRZ", to_name="TRZ"),
         "processed": {"sector_blocks": [_sector_block(from_city="MAA", to_city="TRZ", dep_date="2026-07-22")]}},
        {"payload": _payload(trip="oneWay", from_city="IXM", from_name="IXM", to_city="MAA", to_name="MAA"),
         "processed": {"sector_blocks": [_sector_block(from_city="IXM", to_city="MAA", dep_date="2026-07-23")]}},
    ]

    html = render_multicity_html(rendered_items=items, customer_name=None)

    assert "Chennai (MAA) → Tiruchirappally (TRZ)" in html
    assert "Madurai (IXM) → Chennai (MAA)" in html
    assert ">MAA<" not in html  # bare code never shown alone in a caption


def test_failed_leg_consumes_a_sequential_number():
    # A failed leg (no search result) renders a notice and consumes its number;
    # the following successful leg is numbered after it.
    items: List[Dict[str, Any]] = [
        {"payload": _payload(trip="oneWay", from_city="HYD", from_name="Hyderabad", to_city="BLR", to_name="Bangalore"),
         "processed": {"sector_blocks": [_sector_block(from_city="HYD", to_city="BLR", dep_date="2026-07-02")]}},
        {"payload": _payload(trip="oneWay", from_city="BLR", from_name="Bangalore", to_city="DEL", to_name="Delhi"),
         "processed": None},  # search failed
        {"payload": _payload(trip="oneWay", from_city="DEL", from_name="Delhi", to_city="MAA", to_name="Chennai"),
         "processed": {"sector_blocks": [_sector_block(from_city="DEL", to_city="MAA", dep_date="2026-07-06")]}},
    ]

    html = render_multicity_html(rendered_items=items, customer_name=None)

    assert "LEG 1 —" in html                      # HYD→BLR table
    assert "LEG 2</strong>:" in html               # failure notice for BLR→DEL
    assert "LEG 3 —" in html                       # DEL→MAA table, numbered after the failure
