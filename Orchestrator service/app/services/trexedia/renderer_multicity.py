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
    all_options_nonstop,
    client_greeting,
    empty_results_row,
    footer_inclusions_and_rules,
    footer_signature_block,
    letter_code,
    render_invalid_date_leg_notice,
    render_leg_failure_notice,
    render_no_options_leg_notice,
    render_sector_rows,
    section_title_style,
    table_close,
    table_open,
)
from app.services.airports.resolver import city_for_iata
from app.services.trexedia.formatting import format_city_display, pretty_date
from app.services.trexedia.styles import body_style


def _confirm_options_block() -> str:
    return (
        "<p style='margin:12px 0 2px 0;'><strong>To confirm:</strong></p>"
        "<p style='margin:2px 0;'>✉&nbsp; "
        "Reply with one option per leg, e.g. "
        "&ldquo;Confirm L1-A + L2-D + L3-A – SME&rdquo;.</p>"
        "<p style='margin:2px 0;'>✈&nbsp; Prefer connecting flights? "
        "Reply &ldquo;Show connecting options&rdquo; — only non-stop flights "
        "are shown by default.</p>"
        "<p style='margin:2px 0 12px 0;'>📞&nbsp; "
        "Call/WhatsApp: +91-XXXXX XXXXX</p>"
    )


def _past_leg_notice_payload(payload: Dict[str, Any], past_legs: frozenset) -> Dict[str, Any]:
    """Shape a notice payload pointing at the past leg of a round trip — the
    outbound leg keeps the payload's route/depDate; the return leg swaps the
    cities and uses arrDate as its date."""
    if "outbound" in past_legs:
        return payload
    return {
        **payload,
        "fromCity": payload.get("toCity"),
        "toCity": payload.get("fromCity"),
        "fromCityName": payload.get("toCityName"),
        "toCityName": payload.get("fromCityName"),
        "depDate": payload.get("arrDate"),
    }


def _route_chain(payloads: List[Dict[str, Any]]) -> str:
    """Render the itinerary as `From → To` legs.

    Connected legs collapse into one arrow chain
    ('Hyderabad (HYD) → Mumbai (BOM) → Delhi (DEL)'); when a leg does NOT start
    where the previous one ended (e.g. Delhi → then a fresh Jaipur start), the
    chain breaks with '; ' so we never fabricate a connection the customer did
    not request:
    'Chennai (MAA) → Delhi (DEL); Jaipur (JAI) → Hyderabad (HYD) → Chennai (MAA)'.
    """
    if not payloads:
        return ""

    segments: List[str] = []
    prev_to_code: Optional[str] = None
    for p in payloads:
        from_code = (p.get("fromCity") or "").strip()
        to_code = (p.get("toCity") or "").strip()
        from_disp = _sector_city_display(from_code, p)
        to_disp = _sector_city_display(to_code, p)

        if prev_to_code is not None and from_code and from_code.upper() == prev_to_code.upper():
            # Leg continues the previous one — extend the current chain.
            segments[-1] += f" → {to_disp}"
        else:
            # Disjoint leg (or the first leg) — start a new chain.
            segments.append(f"{from_disp} → {to_disp}" if from_disp else to_disp)

        prev_to_code = to_code or prev_to_code

    return "; ".join(segments)


def _sector_city_display(sb_code: Optional[str], payload: Dict[str, Any]) -> str:
    """Friendly 'City (CODE)' for one sector endpoint.

    The sector block carries the correct per-direction IATA code (a round trip's
    return sector starts where the outbound ended). Match that code back to the
    payload's origin/destination so we attach the RIGHT city name — never the
    outbound name to a return-sector code (the bug that rendered 'Chennai (VTZ)').
    Falls back to the bare code when neither endpoint matches.
    """
    code = (sb_code or "").strip()
    name = None
    if code:
        if code.upper() == (payload.get("fromCity") or "").strip().upper():
            name = payload.get("fromCityName")
        elif code.upper() == (payload.get("toCity") or "").strip().upper():
            name = payload.get("toCityName")
    # When the payload only carries the bare code (the IATA pass-through case, so
    # fromCityName == "MAA"), look up the city name so the caption reads
    # "Chennai (MAA)" instead of just "MAA".
    if code and (not name or name.strip().upper() == code.upper()):
        name = city_for_iata(code) or name
    return format_city_display(code, name)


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
    nonstop = all(all_options_nonstop(it.get("processed")) for it in rendered_items)
    nonstop_clause = " with non-stop flights only" if nonstop else ""
    parts.append(
        "<p style='margin:14px 0 6px 0;'>"
        f"Multi-city itinerary built for your trip: <strong>{html_lib.escape(route)}</strong>. "
        f"Each leg is time-zone segregated{nonstop_clause}, fares listed "
        "lowest to highest within each zone.</p>"
    )

    # Walk legs in itinerary order, assigning a sequential display number to each
    # rendered sector AND each failure/invalid notice. A round trip's outbound and
    # return each get their own LEG number (and distinct L{n}-* codes); the old
    # payload-index scheme gave both sectors the same number, colliding their codes.
    # The number is a display ordinal — always unique and ascending. Notices still
    # render above the combined table.
    leg_no = 0
    notices: List[str] = []
    table_legs: List[tuple[int, Dict[str, Any], Dict[str, Any]]] = []
    for item in rendered_items:
        payload = item.get("payload") or {}
        processed = item.get("processed")
        past = item.get("past_legs") or frozenset()
        if item.get("invalid_date"):
            leg_no += 1
            notices.append(render_invalid_date_leg_notice(payload, leg_no))
            continue
        if past:
            # Round trip with one past leg: revise-date notice for the past leg,
            # its valid leg still renders as a table below.
            leg_no += 1
            notices.append(
                render_invalid_date_leg_notice(_past_leg_notice_payload(payload, past), leg_no)
            )
            for sb in (processed or {}).get("sector_blocks", []):
                leg_no += 1
                table_legs.append((leg_no, sb, payload))
            continue
        if processed is None:
            leg_no += 1
            notices.append(render_leg_failure_notice(payload, leg_no))
            continue
        if item.get("no_options"):
            # Search ran but the API returned zero flights for this leg — a real
            # "no flights" result, rendered as a notice instead of an empty table.
            leg_no += 1
            notices.append(render_no_options_leg_notice(payload, leg_no))
            continue
        for sb in processed["sector_blocks"]:
            leg_no += 1
            table_legs.append((leg_no, sb, payload))

    parts.extend(notices)

    has_options = False
    for leg_num, sb, pl in table_legs:
        caption = (
            f"LEG {leg_num} — {pretty_date(sb['departure_date'])} "
            f"({_sector_city_display(sb.get('from_city'), pl)} → {_sector_city_display(sb.get('to_city'), pl)})"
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
            parts.append(empty_results_row(sb.get("preferences") or {}))
        parts.append(table_close())

    if has_options:
        parts.append(footer_inclusions_and_rules())
        parts.append(_confirm_options_block())
    parts.append(footer_signature_block())
    parts.append("</body></html>")
    return "".join(parts)
