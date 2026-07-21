"""Async HTTP client for Trexedia's Flight Search API."""
from __future__ import annotations

import logging
from typing import Any, Dict

import httpx

from app.config import settings
from app.services.logging import TraceLogger

logger = logging.getLogger(__name__)

_FLIGHT_SEARCH_PATH = "/rest/obt/external/flight/search"

# Trexedia-accepted fareClass values. Anything outside this set silently
# becomes "Economy" with a warning trace — guards against LLM hallucination
# of values like "Premium" or "premium economy".
_ALLOWED_FARE_CLASSES = frozenset({"Economy", "PremiumEconomy", "Business", "First"})


def _coerce_fare_class(raw: Any) -> str:
    """Return a Trexedia-valid fareClass, falling back to 'Economy'."""
    if isinstance(raw, str) and raw in _ALLOWED_FARE_CLASSES:
        return raw
    if raw not in (None, "", "Economy"):
        logger.warning(
            "fareClass=%r is not in the allowed set %s; coercing to 'Economy'",
            raw,
            sorted(_ALLOWED_FARE_CLASSES),
        )
    return "Economy"

def _build_search_body(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Adapt the FLIGHT_OPTIONS extraction payload to the Trexedia request shape.

    The extractor emits the right field names already (see prompts.py Section 6
    OUTPUT FORMAT); we just drop fields the API doesn't take and coerce nulls.
    Raises ValueError when tripType == "roundTrip" but arrDate is missing —
    the caller in `_send_flight_options_outputs` turns this into an inline
    failure notice rather than silently degrading the trip to a one-way.
    """
    trip_type = payload.get("tripType") or "oneWay"
    arr_date = payload.get("arrDate")
    if trip_type == "roundTrip" and not arr_date:
        raise ValueError(
            "Round-trip payload is missing arrDate; cannot build Trexedia request"
        )

    body: Dict[str, Any] = {
        "tripType": trip_type,
        "isInternational": bool(payload.get("isInternational"))
        if payload.get("isInternational") is not None
        else False,
        "fareClass": _coerce_fare_class(payload.get("fareClass")),
        "fromCity": payload.get("fromCity"),
        "toCity": payload.get("toCity"),
        "depDate": payload.get("depDate"),
        "noOfAdults": int(payload.get("noOfAdults") or 1),
        "noOfChildren": int(payload.get("noOfChildren") or 0),
        "noOfInfant": int(payload.get("noOfInfant") or 0),
    }
    if trip_type == "roundTrip":
        body["arrDate"] = arr_date
    return body


async def search_flights(*, payload: Dict[str, Any], tl: TraceLogger) -> Dict[str, Any]:
    """Call Trexedia Flight Search.

    Raises RuntimeError if `trexedia_api_key` is not configured — there is no
    fixture fallback; the orchestrator must run against a real key.
    """
    if not settings.trexedia_api_key:
        raise RuntimeError("TREXEDIA_API_KEY is not configured")

    body = _build_search_body(payload)
    url = f"{settings.trexedia_base_url.rstrip('/')}{_FLIGHT_SEARCH_PATH}"
    headers = {
        "X-TREX-API-KEY": settings.trexedia_api_key,
        "Content-Type": "application/json",
    }
    tl.info(
        step="TREXEDIA.SEARCH.START",
        message="Calling Trexedia Flight Search",
        data={"url": url, "request_body": body},
    )
    async with httpx.AsyncClient(timeout=settings.trexedia_request_timeout_seconds) as client:
        resp = await client.post(url, json=body, headers=headers)
    if resp.is_error:
        raise RuntimeError(
            f"Trexedia flight search failed: status={resp.status_code} body={resp.text!r}"
        )
    data = resp.json()
    # Trexedia echoes `status: "Failed"` not only on real errors but also when a
    # search ran fine yet a sector has no flights — including a round trip where
    # only ONE sector is empty. The HTTP status code (handled above) is the sole
    # failure signal; any 2xx response carrying a valid searchResults list is
    # usable, even with some/all sectors empty. The renderer then shows the
    # normal "no flights — share alternative dates" output for the empty sectors.
    sectors = data.get("searchResults")
    if not isinstance(sectors, list) or not sectors:
        raise RuntimeError(f"Trexedia flight search invalid response: {data!r}")
    tl.info(
        step="TREXEDIA.SEARCH.DONE",
        message="Trexedia Flight Search returned",
        data={
            "uuid": data.get("uuid"),
            "sectors": len(data.get("searchResults", [])),
            # Full response goes to the S3 trace (not CloudWatch) so wrong-results
            # issues can be debugged from the trace alone.
            "response": data,
        },
    )
    return data
