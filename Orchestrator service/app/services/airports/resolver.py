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

import re
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Dict, List, Tuple

import airportsdata

_IATA_RE = re.compile(r"^[A-Za-z]{3}$")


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
    "cochin": "kochi",
    "trivandrum": "thiruvananthapuram",
    "calicut": "kozhikode",
    # International common aliases
    "new york": "new york",
    "nyc": "new york",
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
def _city_index() -> Dict[str, List[Tuple[str, dict]]]:
    """Build a normalized-city → list of (iata, record) index, one-shot."""
    data = airportsdata.load("IATA")
    idx: Dict[str, List[Tuple[str, dict]]] = {}
    for iata, rec in data.items():
        city = rec.get("city") or ""
        if not city:
            continue
        key = _normalize(city)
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
    if _IATA_RE.match(stripped):
        rec = airportsdata.load("IATA").get(stripped.upper())
        if rec:
            return AirportResolution(
                iata=stripped.upper(),
                city=rec.get("city") or stripped.upper(),
                country=rec.get("country"),
                confidence="high",
            )

    idx = _city_index()
    hits: List[Tuple[str, dict]] = []
    for key in _lookup_keys(name):
        hits = idx.get(key, [])
        if hits:
            break

    if not hits:
        return AirportResolution(
            iata=None, city=name.strip(), country=None, confidence="unknown"
        )

    if country_hint:
        ch = country_hint.upper()
        narrowed = [h for h in hits if h[1].get("country", "").upper() == ch]
        # Strict: when a hint is supplied, only airports in that country count.
        # If none match, treat as unknown so the caller can escalate rather
        # than silently picking a same-named airport in another country.
        if not narrowed:
            return AirportResolution(
                iata=None, city=name.strip(), country=None, confidence="unknown"
            )
        hits = narrowed

    if len(hits) == 1:
        iata, rec = hits[0]
        return AirportResolution(
            iata=iata,
            city=rec.get("city") or name.strip(),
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
        city=picked.city or name.strip(),
        country=picked.country or shared_country,
        confidence="ambiguous",
        candidates=candidates,
    )
