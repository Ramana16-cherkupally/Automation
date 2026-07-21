"""Round-trip renderer (Email Template 2).

Single payload, two sectors rendered as TWO separate tables — OUTBOUND first,
RETURN second — each with its own heading. Codes are O1, O2, ... for outbound
and R1, R2, ... for return.
"""
from __future__ import annotations

import html as html_lib
from typing import Any, Dict, FrozenSet, Optional

from app.services.trexedia.renderer_common import (
    all_options_nonstop,
    client_greeting,
    empty_results_row,
    footer_inclusions_and_rules,
    footer_signature_block,
    render_failure_notice,
    render_invalid_date_section_message,
    render_no_options_notice,
    render_sector_rows,
    section_title_style,
    table_close,
    table_open,
)
from app.services.trexedia.formatting import format_city_display, pretty_date
from app.services.trexedia.styles import body_style


def _confirm_options_block() -> str:
    return (
        "<p style='margin:12px 0 2px 0;'><strong>Confirm options:</strong></p>"
        "<p style='margin:2px 0;'>✉&nbsp; "
        "Reply with one option per leg, e.g. &ldquo;Confirm O5 + R6 – SME&rdquo;.</p>"
        "<p style='margin:2px 0;'>✈&nbsp; Prefer connecting flights? "
        "Reply &ldquo;Show connecting options&rdquo; — only non-stop flights "
        "are shown by default.</p>"
        "<p style='margin:2px 0 12px 0;'>📞&nbsp; "
        "Call/WhatsApp: +91-XXXXX XXXXX</p>"
    )


def render_roundtrip_html(
    *,
    payload: Dict[str, Any],
    processed: Optional[Dict[str, Any]],
    customer_name: Optional[str],
    past_legs: FrozenSet[str] = frozenset(),
    no_options: bool = False,
) -> str:
    """Render a round trip as OUTBOUND + RETURN sections.

    ``past_legs`` names the legs ("outbound" / "return") whose travel date has
    already passed; those sections show a revise-date notice instead of a table.
    When exactly one leg is past, ``processed`` holds the single sector for the
    OTHER (valid) leg's one-way search; with no past legs it holds both sectors
    of the coupled round-trip search.
    """
    parts = [
        f"<html><body style='{body_style}'>",
        f"<p style='margin:6px 0;'>{client_greeting(customer_name)}</p>",
    ]

    has_options = False

    # A round trip with no past legs whose search returned zero flights across
    # both legs: a single "no flights available" notice for the whole trip.
    if not past_legs and no_options:
        parts.append(render_no_options_notice(payload))
        parts.append(footer_signature_block())
        parts.append("</body></html>")
        return "".join(parts)

    # A round trip with no past legs still needs a real search result.
    if not past_legs and (processed is None or not processed["sector_blocks"]):
        parts.append(render_failure_notice(payload))
        parts.append(footer_signature_block())
        parts.append("</body></html>")
        return "".join(parts)

    sector_blocks = (processed or {}).get("sector_blocks") or []
    outbound_invalid = "outbound" in past_legs
    return_invalid = "return" in past_legs

    if past_legs:
        # Exactly one leg is valid (or none); its single searched sector — if any
        # — belongs to whichever leg is NOT past.
        valid_sb = sector_blocks[0] if sector_blocks else None
        outbound_sb = None if outbound_invalid else valid_sb
        return_sb = None if return_invalid else valid_sb
    else:
        outbound_sb = sector_blocks[0] if len(sector_blocks) > 0 else None
        return_sb = sector_blocks[1] if len(sector_blocks) > 1 else None

    from_city = html_lib.escape(format_city_display(payload.get("fromCity") or "", payload.get("fromCityName")))
    to_city = html_lib.escape(format_city_display(payload.get("toCity") or "", payload.get("toCityName")))
    dep_date_pretty = html_lib.escape(pretty_date(payload.get("depDate") or ""))
    arr_date_pretty = html_lib.escape(pretty_date(payload.get("arrDate") or ""))

    if past_legs:
        parts.append(
            "<p style='margin:14px 0 6px 0;'>"
            f"Round trip request for <strong>{from_city}</strong> ⇌ "
            f"<strong>{to_city}</strong>. "
            f"Outbound on <strong>{dep_date_pretty}</strong>, "
            f"Return on <strong>{arr_date_pretty}</strong>.</p>"
        )
    else:
        nonstop = "non-stop " if all_options_nonstop(processed) else ""
        parts.append(
            "<p style='margin:14px 0 6px 0;'>"
            f"Round trip {nonstop}options for <strong>{from_city}</strong> ⇌ "
            f"<strong>{to_city}</strong>. "
            f"Outbound on <strong>{dep_date_pretty}</strong>, "
            f"Return on <strong>{arr_date_pretty}</strong>. "
            "Both legs are time-zone segregated with fares listed lowest to highest "
            "within each zone — pick any combination.</p>"
        )

    sections = [
        ("OUTBOUND", "O", outbound_invalid, outbound_sb,
         payload.get("fromCity"), payload.get("fromCityName"),
         payload.get("toCity"), payload.get("toCityName"),
         payload.get("depDate")),
        ("RETURN", "R", return_invalid, return_sb,
         payload.get("toCity"), payload.get("toCityName"),
         payload.get("fromCity"), payload.get("fromCityName"),
         payload.get("arrDate")),
    ]

    for label, prefix, invalid, sb, from_code, from_name, to_code, to_name, leg_date in sections:
        leg_date_pretty = pretty_date(leg_date or "")
        caption = (
            f"{label} — {leg_date_pretty} "
            f"({format_city_display(from_code or '', from_name)} → {format_city_display(to_code or '', to_name)})"
        )
        parts.append(f"<p style='{section_title_style}'>{html_lib.escape(caption)}</p>")

        if invalid:
            parts.append(render_invalid_date_section_message(leg_date_pretty))
            continue

        rows_html, n_rendered = render_sector_rows(sb, lambda n, _p=prefix: f"{_p}{n}") if sb else ("", 0)
        if n_rendered > 0:
            has_options = True
        parts.append(table_open())
        parts.append(rows_html)
        if n_rendered == 0:
            parts.append(empty_results_row((sb or {}).get("preferences") or {}))
        parts.append(table_close())

    if has_options:
        parts.append(footer_inclusions_and_rules())
        parts.append(_confirm_options_block())
    parts.append(footer_signature_block())
    parts.append("</body></html>")
    return "".join(parts)
