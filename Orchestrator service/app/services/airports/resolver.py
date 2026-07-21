"""Resolve plain city names to IATA codes using the `airportsdata` dataset.

The orchestrator's LLM step emits city names (e.g. "Nagpur", "London"). This
module performs the deterministic name → IATA mapping so the prompt never has
to enumerate codes or hallucinate them.

Confidence outcomes:
  - "high"      : exactly one airport matched
  - "ambiguous" : multiple airports matched; `iata` holds the heuristic pick
                  (candidate whose airport name contains "International",
                  else the lexicographically-first IATA)
  - "unknown"   : no airport matched

Country hints (ISO-2, e.g. "IN", "GB") narrow the candidate set when present.
"""
from __future__ import annotations

import difflib
import re
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Dict, List, Tuple

import airportsdata
import airports.airport_data as _airports_py  # secondary coverage source (airports-py)

_IATA_RE = re.compile(r"^[A-Za-z]{3}$")

# Generic words stripped from airport names so the place token remains, e.g.
# "Jharsuguda Airport" -> "jharsuguda", "Surat Airport" -> "surat". Lets the
# resolver match on the airport name when the dataset's `city` field is wrong
# (district name) or empty.
_NAME_STOPWORDS = {
    "airport",
    "international",
    "domestic",
    "civil",
    "aerodrome",
    "airfield",
    "intl",
    "regional",
}

# Minimum input length before the fuzzy fallback is allowed to run, so short
# names are never silently mis-corrected to a wrong airport.
_FUZZY_MIN_LEN = 5
_FUZZY_CUTOFF = 0.85


# Common variants and known dataset typos. Map normalized input → canonical city.
# Keep this list short: it is only for cases the dataset itself fails on or
# very-common aliases travelers actually type.
_CITY_ALIASES: Dict[str, str] = {
    # Dataset typos
    "nagpur": "naqpur",
    # Dataset stores the capital under "New Delhi"
    "delhi": "new delhi",
    # Indian renames
    "bombay": "mumbai",
    "calcutta": "kolkata",
    "madras": "chennai",
    "bangalore": "bengaluru",  # dataset uses "Bangalore"; bidirectional handled below
    "bengaluru": "bangalore",
    "kochi": "cochin",  # dataset stores the old name "Cochin"
    "trivandrum": "thiruvananthapuram",
    "calicut": "kozhikode",
    "ncr": "new delhi",  # National Capital Region -> Delhi (DEL); code NCR = San Carlos, NI
    "goa": "dabolim",  # Goa -> Dabolim (GOI); code GOA = Genova, IT
    "trichy": "tiruchirappally",  # common short name for Tiruchirappalli (TRZ)
}

# Airports the `airportsdata` dataset lacks an IATA-coded record for, so the
# resolver cannot reach them by city name. Merged into the IATA dataset at
# index-build time (see `_iata_data`) so all lookup paths — city/name index,
# country-hint narrowing, reverse city lookup, direct-code passthrough — treat
# them identically to native records. Keyed by IATA. Add an entry only after
# confirming the airport is genuinely served and the dataset omits it.
_SUPPLEMENTAL_AIRPORTS: Dict[str, dict] = {
    # Shirdi (Sai Baba) Airport — absent from the dataset entirely.
    "SAG": {
        "iata": "SAG",
        "icao": "VASD",
        "name": "Shirdi Airport",
        "city": "Shirdi",
        "subd": "Maharashtra",
        "country": "IN",
    },
    # Jalgaon Airport — present in the dataset under ICAO only, with no IATA code.
    "JLG": {
        "iata": "JLG",
        "icao": "VAJL",
        "name": "Jalgaon Airport",
        "city": "Jalgaon",
        "subd": "Maharashtra",
        "country": "IN",
    },
    # Below: served airports the airports-py source supplies, but whose airport
    # name does not contain the traveler-typed city, so the city must be stated
    # explicitly for name-index resolution to reach them.
    "RDP": {
        "iata": "RDP",
        "icao": "VEDG",
        "name": "Kazi Nazrul Islam Airport",
        "city": "Durgapur",
        "subd": "West Bengal",
        "country": "IN",
    },
    "AHA": {
        "iata": "AHA",
        "icao": "VEAP",
        "name": "Maa Mahamaya Ambikapur Airport",
        "city": "Ambikapur",
        "subd": "Chhattisgarh",
        "country": "IN",
    },
    "UKE": {
        "iata": "UKE",
        "icao": "VEUK",
        "name": "Utkela Airport",
        "city": "Bhawanipatna",
        "subd": "Odisha",
        "country": "IN",
    },
    "HDO": {
        "iata": "HDO",
        "icao": "VIDX",
        "name": "Hindon Airport",
        "city": "Ghaziabad",
        "subd": "Uttar Pradesh",
        "country": "IN",
    },
}

_WS = re.compile(r"\s+")


def _normalize(name: str) -> str:
    return _WS.sub(" ", name.strip().lower())


@dataclass(frozen=True)
class AirportCandidate:
    iata: str
    name: str
    city: str
    country: str


@dataclass
class AirportResolution:
    iata: str | None
    city: str
    country: str | None
    confidence: str  # "high" | "ambiguous" | "unknown"
    candidates: List[AirportCandidate] = field(default_factory=list)


@lru_cache(maxsize=1)
def _airports_py_served() -> Dict[str, dict]:
    """Served airports from `airports-py`, mapped to the `airportsdata` shape.

    `airports-py` carries many regional commercial airports `airportsdata` lacks
    (Shirdi, Jalgaon, Navi Mumbai, ...). It has no `city` field, only an airport
    name, so these resolve via the name index — adequate for "<City> Airport"
    names, while name-mismatch cases (e.g. RDP "Kazi Nazrul Islam Airport" ->
    Durgapur) are corrected in `_SUPPLEMENTAL_AIRPORTS`. Limited to scheduled-
    service airports so tiny airfields never turn a clean lookup ambiguous.
    """
    out: Dict[str, dict] = {}
    for rec in _airports_py.airports:
        iata = (rec.get("iata") or "").strip().upper()
        if not _IATA_RE.match(iata) or rec.get("scheduled_service") != "TRUE":
            continue
        out[iata] = {
            "iata": iata,
            "icao": rec.get("icao") or "",
            "name": rec.get("airport") or "",
            "city": "",
            "country": rec.get("country_code") or "",
        }
    return out


@lru_cache(maxsize=1)
def _iata_data() -> Dict[str, dict]:
    """IATA dataset merged with curated supplements and the airports-py source.

    Precedence (earliest wins, via `setdefault`): airportsdata (curated `city`) >
    `_SUPPLEMENTAL_AIRPORTS` (hand-fixed cities) > airports-py (bulk coverage).
    """
    data = dict(airportsdata.load("IATA"))
    for code, rec in _SUPPLEMENTAL_AIRPORTS.items():
        data.setdefault(code, rec)
    for code, rec in _airports_py_served().items():
        data.setdefault(code, rec)
    return data


@lru_cache(maxsize=1)
def _city_index() -> Dict[str, List[Tuple[str, dict]]]:
    """Build a normalized-city → list of (iata, record) index, one-shot."""
    data = _iata_data()
    idx: Dict[str, List[Tuple[str, dict]]] = {}
    for iata, rec in data.items():
        city = rec.get("city") or ""
        if not city:
            continue
        key = _normalize(city)
        idx.setdefault(key, []).append((iata, rec))
    return idx


@lru_cache(maxsize=1)
def _iata_city_index() -> Dict[str, str]:
    """Build an IATA-code → city-name index for reverse display lookups."""
    data = _iata_data()
    return {iata: (rec.get("city") or "") for iata, rec in data.items()}


def city_for_iata(code: str | None) -> str | None:
    """Reverse lookup: IATA code → city name (e.g. "MAA" → "Chennai").

    Returns None when the code is empty/unknown so callers can fall back to the
    bare code. Used by the renderer to show a friendly city name alongside a
    code-only route.
    """
    if not code or not _IATA_RE.match(code.strip()):
        return None
    return _iata_city_index().get(code.strip().upper()) or None


def _clean_name(name: str) -> str:
    """Reduce an airport name to its place token by dropping generic words."""
    tokens = [t for t in _normalize(name).split(" ") if t and t not in _NAME_STOPWORDS]
    return " ".join(tokens)


@lru_cache(maxsize=1)
def _name_index() -> Dict[str, List[Tuple[str, dict]]]:
    """Build a cleaned-name → list of (iata, record) index, one-shot."""
    data = _iata_data()
    idx: Dict[str, List[Tuple[str, dict]]] = {}
    for iata, rec in data.items():
        key = _clean_name(rec.get("name") or "")
        if not key:
            continue
        idx.setdefault(key, []).append((iata, rec))
    return idx


def _lookup_keys(name: str) -> List[str]:
    """Generate normalized keys to try for a given input name."""
    n = _normalize(name)
    keys = [n]
    alias = _CITY_ALIASES.get(n)
    if alias and alias != n:
        keys.append(alias)
    return keys


def resolve_city(
    name: str | None,
    *,
    country_hint: str | None = None,
) -> AirportResolution:
    """Resolve a plain city name to an IATA code.

    `country_hint` is an ISO-2 country code (case-insensitive) used only to
    narrow candidates when more than one airport matches the city name.
    """
    if not name or not name.strip():
        return AirportResolution(iata=None, city="", country=None, confidence="unknown")

    stripped = name.strip()
    iata_match: AirportResolution | None = None
    if _IATA_RE.match(stripped):
        rec = _iata_data().get(stripped.upper())
        if rec:
            resolution = AirportResolution(
                iata=stripped.upper(),
                city=rec.get("city") or stripped.upper(),
                country=rec.get("country"),
                confidence="high",
            )
            # A 3-letter token is normally an explicit IATA code. But several
            # Indian place names a traveler types (e.g. "GOA", "NCR") happen to
            # be valid foreign IATA codes (Genova IT, San Carlos NI). When the
            # caller hints a different country, prefer the place reading: defer
            # the code to a fallback and try name resolution (narrowed to the
            # hint) first, dropping back to the code only if nothing matches.
            if not country_hint or (resolution.country or "").upper() == country_hint.upper():
                return resolution
            iata_match = resolution

    fallback = name.strip()
    city_idx = _city_index()
    name_idx = _name_index()

    # Try each source in priority order. A source that has hits but none in the
    # hinted country does NOT short-circuit to unknown — we fall through to the
    # next source. Otherwise an Indian city sharing a name with a foreign one
    # (e.g. "Salem" -> US in city_idx, SXV in name_idx) would never resolve.
    #   1) exact city key (+ alias keys)
    #   2) cleaned-name key
    #   3) conservative fuzzy fallback for near-identical spellings
    sources: List[List[Tuple[str, dict]]] = []
    for key in _lookup_keys(name):
        sources.append(city_idx.get(key, []))
    sources.append(name_idx.get(_clean_name(name), []))
    sources.append(_fuzzy_hits(_normalize(name), city_idx, name_idx, country_hint))

    for hits in sources:
        narrowed = _narrow(hits, country_hint)
        if narrowed:
            return _pick_hits(narrowed, fallback)

    # No name-based match in the hinted country. Fall back to the deferred
    # foreign IATA code if the input was one, so a genuine code (e.g. "JFK")
    # still resolves rather than failing.
    if iata_match is not None:
        return iata_match

    return AirportResolution(
        iata=None, city=fallback, country=None, confidence="unknown"
    )


def _fuzzy_hits(
    norm: str,
    city_idx: Dict[str, List[Tuple[str, dict]]],
    name_idx: Dict[str, List[Tuple[str, dict]]],
    country_hint: str | None,
) -> List[Tuple[str, dict]]:
    """Best near-identical key match, constrained to the hinted country."""
    if len(norm) < _FUZZY_MIN_LEN:
        return []

    combined: Dict[str, List[Tuple[str, dict]]] = {}
    for src in (city_idx, name_idx):
        for key, hits in src.items():
            combined.setdefault(key, []).extend(hits)

    if country_hint:
        ch = country_hint.upper()
        keys = [
            k
            for k, hits in combined.items()
            if any(h[1].get("country", "").upper() == ch for h in hits)
        ]
    else:
        keys = list(combined.keys())

    match = difflib.get_close_matches(norm, keys, n=1, cutoff=_FUZZY_CUTOFF)
    return combined.get(match[0], []) if match else []


def _narrow(
    hits: List[Tuple[str, dict]],
    country_hint: str | None,
) -> List[Tuple[str, dict]]:
    """Keep only hits in the hinted country (all hits when no hint given).

    Strict: when a hint is supplied, only airports in that country count, so a
    same-named airport abroad is never silently picked.
    """
    if not country_hint:
        return hits
    ch = country_hint.upper()
    return [h for h in hits if h[1].get("country", "").upper() == ch]


def _pick_hits(
    hits: List[Tuple[str, dict]],
    fallback: str,
) -> AirportResolution:
    """Pick a single IATA from already-narrowed hits (or flag ambiguous)."""
    if len(hits) == 1:
        iata, rec = hits[0]
        return AirportResolution(
            iata=iata,
            city=rec.get("city") or fallback,
            country=rec.get("country"),
            confidence="high",
        )

    candidates = sorted(
        (
            AirportCandidate(
                iata=iata,
                name=rec.get("name") or "",
                city=rec.get("city") or "",
                country=rec.get("country") or "",
            )
            for iata, rec in hits
        ),
        key=lambda c: c.iata,
    )
    # Heuristic: prefer the candidate whose airport name contains "International";
    # if none (or many) match, fall back to the lexicographically-first IATA.
    international = [c for c in candidates if "international" in c.name.lower()]
    picked = international[0] if len(international) == 1 else candidates[0]
    countries = {c.country for c in candidates if c.country}
    shared_country = next(iter(countries)) if len(countries) == 1 else None
    return AirportResolution(
        iata=picked.iata,
        city=picked.city or fallback,
        country=picked.country or shared_country,
        confidence="ambiguous",
        candidates=candidates,
    )
