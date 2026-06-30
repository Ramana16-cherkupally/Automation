"""Multi-city renderer (Email Template 3).

Triggered when more than one FLIGHT_OPTIONS payload was extracted (each one
becomes a leg). Successful legs share a single combined table with LEG-N
sector bands and codes like L1-A, L1-B, ..., L2-A, ... Failed legs render as
inline notices above the table so the agent can see which leg dropped.
"""
from __future__ import annotations

import html as html_lib
from typing import Any, Dict, List, Optional

from app.services.trexedia.renderer_common import (
    client_greeting,
    empty_results_row,
    footer_inclusions_and_rules,
    footer_signature_block,
    letter_code,
    render_leg_failure_notice,
    render_sector_rows,
    section_title_style,
    table_close,
    table_open,
)
from app.services.trexedia.formatting import format_city_display, pretty_date
from app.services.trexedia.styles import body_style


def _confirm_options_block() -> str:
    return (
        "<p style='margin:12px 0 2px 0;'><strong>To confirm:</strong></p>"
        "<p style='margin:2px 0;'>✉&nbsp; "
        "Reply with one option per leg, e.g. "
        "&ldquo;Confirm L1-A + L2-D + L3-A – SME&rdquo;.</p>"
        "<p style='margin:2px 0 12px 0;'>📞&nbsp; "
        "Call/WhatsApp: +91-XXXXX XXXXX</p>"
    )


def _route_chain(payloads: List[Dict[str, Any]]) -> str:
    """Build 'Hyderabad (HYD) → Mumbai (BOM) → Delhi (DEL) → Hyderabad (HYD)' from a sequence of payloads."""
    if not payloads:
        return ""
    cities: List[str] = []
    first_p = payloads[0]
    first_from = (first_p.get("fromCity") or "").strip()
    if first_from:
        cities.append(format_city_display(first_from, first_p.get("fromCityName")))
    for p in payloads:
        to = (p.get("toCity") or "").strip()
        if to:
            cities.append(format_city_display(to, p.get("toCityName")))
    return " → ".join(cities)


def render_multicity_html(
    *,
    rendered_items: List[Dict[str, Any]],
    customer_name: Optional[str],
) -> str:
    """`rendered_items` = list of dicts with `payload`, optional `processed`."""
    parts = [
        f"<html><body style='{body_style}'>",
        f"<p style='margin:6px 0;'>{client_greeting(customer_name)}</p>",
    ]

    payloads = [it.get("payload") or {} for it in rendered_items]
    route = _route_chain(payloads)
    parts.append(
        "<p style='margin:14px 0 6px 0;'>"
        f"Multi-city itinerary: <strong>{html_lib.escape(route)}</strong>. "
        "Each leg is time-zone segregated.</p>"
    )

    for leg_idx, item in enumerate(rendered_items):
        if item.get("processed") is None:
            parts.append(render_leg_failure_notice(item.get("payload") or {}, leg_idx + 1))

    leg_sectors: List[tuple[int, Dict[str, Any], Dict[str, Any]]] = []
    for leg_idx, item in enumerate(rendered_items):
        processed = item.get("processed")
        if processed is None:
            continue
        for sb in processed["sector_blocks"]:
            leg_sectors.append((leg_idx + 1, sb, item.get("payload") or {}))

    has_options = False
    for leg_num, sb, pl in leg_sectors:
        caption = (
            f"LEG {leg_num} — {pretty_date(sb['departure_date'])} "
            f"({format_city_display(sb['from_city'], pl.get('fromCityName'))} → {format_city_display(sb['to_city'], pl.get('toCityName'))})"
        )
        parts.append(
            f"<p style='{section_title_style}'>{html_lib.escape(caption)}</p>"
        )
        rows_html, n_rendered = render_sector_rows(
            sb, lambda n, _ln=leg_num: f"L{_ln}-{letter_code(n)}"
        )
        if n_rendered > 0:
            has_options = True
        parts.append(table_open())
        parts.append(rows_html)
        if n_rendered == 0:
            parts.append(empty_results_row(pl))
        parts.append(table_close())

    if has_options:
        parts.append(footer_inclusions_and_rules())
        parts.append(_confirm_options_block())
    parts.append(footer_signature_block())
    parts.append("</body></html>")
    return "".join(parts)
