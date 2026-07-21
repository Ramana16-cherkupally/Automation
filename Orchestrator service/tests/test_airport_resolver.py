"""Offline unit tests for the city/airport → IATA resolver.

Covers the layered lookup added to fix production failures where valid Indian
cities were rejected as "could not be resolved to any airport":
  - name-index match when the dataset's `city` field is a district (Jharsuguda)
    or empty (Surat);
  - conservative fuzzy fallback for spelling variants (Bhubaneshwar);
  - regressions for the exact-city / alias / IATA-passthrough paths;
  - safety guards so unknown or short inputs are never mis-resolved.
"""
from __future__ import annotations

import airportsdata

from app.services.airports.resolver import _clean_name, resolve_city


def test_name_index_district_city() -> None:
    # Dataset stores city='Veer Surendra Sai'; name is 'Jharsuguda Airport'.
    res = resolve_city("Jharsuguda")
    assert res.iata == "JRG"
    assert res.confidence == "high"


def test_name_index_empty_city() -> None:
    # Dataset stores city='' for Surat; resolves via 'Surat Airport'.
    res = resolve_city("Surat")
    assert res.iata == "STV"
    assert res.confidence == "high"


def test_fuzzy_spelling_variant() -> None:
    # User spelling 'Bhubaneshwar' vs dataset 'Bhubaneswar'.
    res = resolve_city("Bhubaneshwar")
    assert res.iata == "BBI"


def test_exact_city() -> None:
    assert resolve_city("Bhubaneswar").iata == "BBI"


def test_regression_known_cities() -> None:
    assert resolve_city("Hyderabad").iata == "HYD"
    assert resolve_city("Delhi").iata == "DEL"
    assert resolve_city("Nagpur").iata == "NAG"  # dataset typo alias
    assert resolve_city("Bengaluru").iata == "BLR"


def test_southern_cities() -> None:
    assert resolve_city("Rajahmundry").iata == "RJA"
    assert resolve_city("Kochi").iata == "COK"  # dataset stores old name "Cochin"
    assert resolve_city("Vijayawada").iata == "VGA"  # dataset has empty city
    assert resolve_city("Mangalore").iata == "IXE"


def test_iata_passthrough() -> None:
    res = resolve_city("GAU")
    assert res.iata == "GAU"
    assert res.confidence == "high"


def test_country_hint_rejects_other_country() -> None:
    # Hyderabad exists in IN and PK; a US hint must not silently match.
    res = resolve_city("Hyderabad", country_hint="US")
    assert res.confidence == "unknown"
    assert res.iata is None


def test_gibberish_stays_unknown() -> None:
    res = resolve_city("Xyzzyville")
    assert res.confidence == "unknown"
    assert res.iata is None


def test_short_input_not_fuzzed() -> None:
    # Below the fuzzy length guard: no silent correction.
    res = resolve_city("Xyz")
    assert res.confidence == "unknown"


def test_foreign_city_collision_falls_through() -> None:
    # "Salem" matches US cities in the city index; the IN hint must fall through
    # to the name index (Salem Airport, SXV) instead of returning unknown.
    res = resolve_city("Salem", country_hint="IN")
    assert res.iata == "SXV"


def test_all_india_airports_resolve() -> None:
    # Guard: every Indian airport must resolve by its natural traveler-typed
    # name (the dataset city, or the place token in its name when city is blank).
    data = airportsdata.load("IATA")
    unresolved = []
    for iata, rec in data.items():
        if rec.get("country") != "IN":
            continue
        probe = (rec.get("city") or "").strip() or _clean_name(rec.get("name") or "")
        if not probe:
            continue
        if resolve_city(probe, country_hint="IN").confidence == "unknown":
            unresolved.append((iata, probe))
    assert not unresolved, f"Indian airports not resolving: {unresolved}"


def test_tirupati_transliteration_variants() -> None:
    # "Th-" transliterations of Tirupati are common; the 0.85 fuzzy cutoff
    # catches "thirupathi" (ratio 0.888) which the old 0.90 cutoff dropped.
    for spelling in ("thirupathi", "tirupathi", "thirupati"):
        assert resolve_city(spelling, country_hint="IN").iata == "TIR", spelling


def test_tirupati_exact_spelling() -> None:
    # Regression: the exact dataset spelling still resolves high-confidence.
    res = resolve_city("tirupati", country_hint="IN")
    assert res.iata == "TIR"
    assert res.confidence == "high"


def test_tirupati_not_confused_with_tiruchirapalli() -> None:
    # Over-match guard for the looser cutoff: Tiruchirapalli (TRZ) shares the
    # "tiru" prefix with Tirupati (TIR) but must NOT be pulled in by either the
    # exact or the fuzzy Tirupati spellings.
    assert resolve_city("tirupati", country_hint="IN").iata == "TIR"
    assert resolve_city("thirupathi", country_hint="IN").iata == "TIR"
    assert resolve_city("Tiruchirapalli", country_hint="IN").iata == "TRZ"


def test_trichy_short_name_resolves() -> None:
    # "Trichy" is the common short name for Tiruchirappalli; too short/different
    # for the fuzzy fallback, so it needs the explicit alias to reach TRZ. The
    # intent-prompt geography list maps it the same way.
    assert resolve_city("Trichy", country_hint="IN").iata == "TRZ"


def test_indian_place_name_beats_foreign_iata_collision() -> None:
    # "NCR" (National Capital Region -> Delhi) and "GOA" (-> Goa) are valid
    # foreign IATA codes (San Carlos NI, Genova IT). With the India hint the
    # place reading must win instead of resolving to the foreign airport.
    assert resolve_city("NCR", country_hint="IN").iata == "DEL"
    assert resolve_city("GOA", country_hint="IN").iata == "GOI"


def test_genuine_foreign_iata_still_resolves_with_in_hint() -> None:
    # A foreign code that is NOT an Indian place name has no India match to
    # prefer, so it falls back to the code reading rather than failing.
    res = resolve_city("JFK", country_hint="IN")
    assert res.iata == "JFK"
    assert res.confidence == "high"


def test_supplemental_airports_resolve() -> None:
    # Shirdi (SAG) and Jalgaon (JLG) are served airports the airportsdata
    # dataset lacks an IATA-coded record for; the supplement makes them resolve
    # by city name under the India hint (production failure, trace 8e1fa86b).
    shirdi = resolve_city("Shirdi", country_hint="IN")
    assert shirdi.iata == "SAG"
    assert shirdi.confidence == "high"
    jalgaon = resolve_city("Jalgaon", country_hint="IN")
    assert jalgaon.iata == "JLG"
    assert jalgaon.confidence == "high"


def test_supplemental_airport_code_passthrough() -> None:
    # The supplement also satisfies direct-code input and reverse city lookup.
    from app.services.airports.resolver import city_for_iata

    assert resolve_city("SAG").iata == "SAG"
    assert city_for_iata("SAG") == "Shirdi"
    assert city_for_iata("JLG") == "Jalgaon"


def test_airports_py_fills_served_gap() -> None:
    # Served airports airportsdata lacks but airports-py supplies resolve by
    # their "<City> Airport" name via the name index (no curated entry needed).
    for city, code in (("Navi Mumbai", "NMI"), ("Gondia", "GDB"), ("Rewa", "REW")):
        res = resolve_city(city, country_hint="IN")
        assert res.iata == code, f"{city} -> {res.iata}"


def test_name_mismatch_airports_need_curated_city() -> None:
    # airports-py names these after a person/place, not the city, so they only
    # resolve through the curated city in _SUPPLEMENTAL_AIRPORTS.
    assert resolve_city("Durgapur", country_hint="IN").iata == "RDP"
    assert resolve_city("Ambikapur", country_hint="IN").iata == "AHA"
    assert resolve_city("Bhawanipatna", country_hint="IN").iata == "UKE"


def test_blank_input() -> None:
    assert resolve_city("").confidence == "unknown"
    assert resolve_city(None).confidence == "unknown"
