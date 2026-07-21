"""Public entry point for rendering FLIGHT_OPTIONS HTML.

Picks the right per-trip-type renderer (one-way / round-trip / multi-city)
and returns the rendered HTML body.

Dispatch:
    >1 payload                                  → multi-city renderer
    1 payload, tripType == roundTrip            → round-trip renderer
    1 payload, search returned 2+ sectors       → round-trip renderer
    otherwise                                   → one-way renderer
"""
from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

from app.services.logging import TraceLogger
from app.services.trexedia.renderer_common import process_search_result
from app.services.trexedia.renderer_multicity import render_multicity_html
from app.services.trexedia.renderer_oneway import render_oneway_html
from app.services.trexedia.renderer_roundtrip import render_roundtrip_html
from app.services.trexedia.tiers import tier_mapping_from_settings

logger = logging.getLogger(__name__)


async def render_flight_options_html(
    *,
    items: List[Dict[str, Any]],
    tl: TraceLogger,
    customer_name: Optional[str] = None,
) -> str:
    """Build the agent-internal-comment HTML for one OR more FLIGHT_OPTIONS payloads.

    Each entry in `items` is a dict with:
        payload — the extracted Trexedia request payload (always present)
        search  — the Trexedia search response (only for successful calls)
        error   — the failure message (only for failed calls)

    Returns the rendered HTML body.
    """
    rendered_items: List[Dict[str, Any]] = []
    total_qualified = 0

    for item in items:
        payload: Dict[str, Any] = item.get("payload") or {}
        past_legs = item.get("past_legs") or frozenset()
        if item.get("invalid_date"):
            rendered_items.append(
                {"payload": payload, "processed": None, "invalid_date": True, "past_legs": past_legs}
            )
            continue
        search = item.get("search")
        if search is None:
            rendered_items.append({"payload": payload, "processed": None, "past_legs": past_legs})
            continue
        # For a round trip with one past leg the search covers only the valid leg
        # (a one-way), so process it against that leg's payload — its preferences,
        # route, and date — not the original round-trip payload.
        processed = process_search_result(item.get("search_payload") or payload, search)
        total_qualified += processed["qualified_count"]
        # The search ran but the API returned zero raw flights for this payload —
        # a genuine "no flights available" result (distinct from a search that
        # failed, which has search is None above, and from preference filters
        # narrowing to zero, where raw_option_count > 0).
        no_options = processed["raw_option_count"] == 0
        rendered_items.append(
            {"payload": payload, "processed": processed, "no_options": no_options, "past_legs": past_legs}
        )

    success_count = sum(1 for r in rendered_items if r["processed"] is not None)

    tl.info(
        step="TREXEDIA.RENDER",
        message="Built tier-price map for flight options",
        data={
            "total_items": len(items),
            "successful_items": success_count,
            "failed_items": len(items) - success_count,
            "options_qualified": total_qualified,
            "tier_mapping": tier_mapping_from_settings(),
        },
    )

    if not rendered_items:
        # Defensive — caller shouldn't pass empty items, but render an empty body
        # rather than crash.
        return "<html><body></body></html>"

    if len(rendered_items) > 1:
        return render_multicity_html(
            rendered_items=rendered_items,
            customer_name=customer_name,
        )

    only = rendered_items[0]
    payload = only["payload"]
    processed = only["processed"]
    past_legs = only.get("past_legs") or frozenset()
    no_options = bool(only.get("no_options"))
    is_round_trip = payload.get("tripType") == "roundTrip"
    if not is_round_trip and processed is not None:
        is_round_trip = len(processed["sector_blocks"]) > 1

    if is_round_trip:
        return render_roundtrip_html(
            payload=payload,
            processed=processed,
            customer_name=customer_name,
            past_legs=past_legs,
            no_options=no_options,
        )
    return render_oneway_html(
        payload=payload,
        processed=processed,
        customer_name=customer_name,
        invalid_date=bool(only.get("invalid_date")),
        no_options=no_options,
    )
