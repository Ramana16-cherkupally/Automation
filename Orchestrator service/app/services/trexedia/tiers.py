"""Tier-to-fare-family lookup for Trexedia flight options."""
from __future__ import annotations

from typing import Any, Dict, Optional

from app.config import settings


def tier_mapping_from_settings() -> Dict[str, str]:
    """Return the {tier_label -> fare_family_name} mapping from settings.

    Names are normalised to upper-case here so the renderer can do
    case-insensitive lookups against the response's `faredetails` keys.
    """
    return {
        "Saver": settings.trexedia_tier_saver_family.strip().upper(),
        "SME": settings.trexedia_tier_sme_family.strip().upper(),
        "Corporate": settings.trexedia_tier_corporate_family.strip().upper(),
    }


def _to_float(value: Any) -> Optional[float]:
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _fare_price(fare: Dict[str, Any]) -> Optional[float]:
    return _to_float(fare.get("tot")) or _to_float(fare.get("calculatedTot"))


def _normalise_families(faredetails: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    return {
        key.strip().upper(): value
        for key, value in (faredetails or {}).items()
        if isinstance(value, dict)
    }


def extract_tier_prices(option: Dict[str, Any]) -> Dict[str, Optional[float]]:
    """Pull (Saver, SME, Corporate) prices from one Flight Search option.

    Returns a dict with each tier mapped to its `tot` price (or None when the
    configured fare family isn't present on this flight). Missing tiers render
    as an em-dash in the email; the flight itself is still shown.
    """
    families = _normalise_families(option.get("faredetails") or {})
    mapping = tier_mapping_from_settings()
    prices: Dict[str, Optional[float]] = {}
    for tier, family_name in mapping.items():
        fare = families.get(family_name)
        prices[tier] = _fare_price(fare) if isinstance(fare, dict) else None
    return prices
