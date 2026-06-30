"""Round-trip renderer (Email Template 2).

Single payload, two sectors rendered as TWO separate tables — OUTBOUND first,
RETURN second — each with its own heading. Codes are O1, O2, ... for outbound
and R1, R2, ... for return.
"""
from __future__ import annotations

import html as html_lib
from typing import Any, Dict, Optional

from app.services.trexedia.renderer_common import (
    client_greeting,
    empty_results_row,
    footer_inclusions_and_rules,
    footer_signature_block,
    render_failure_notice,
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
        "<p style='margin:2px 0 12px 0;'>📞&nbsp; "
        "Call/WhatsApp: +91-XXXXX XXXXX</p>"
    )


def render_roundtrip_html(
    *,
    payload: Dict[str, Any],
    processed: Optional[Dict[str, Any]],
    customer_name: Optional[str],
) -> str:
    parts = [
        f"<html><body style='{body_style}'>",
        f"<p style='margin:6px 0;'>{client_greeting(customer_name)}</p>",
    ]

    has_options = False

    if processed is None or not processed["sector_blocks"]:
        parts.append(render_failure_notice(payload))
    else:
        from_city = html_lib.escape(format_city_display(payload.get("fromCity") or "", payload.get("fromCityName")))
        to_city = html_lib.escape(format_city_display(payload.get("toCity") or "", payload.get("toCityName")))
        dep_date_pretty = html_lib.escape(pretty_date(payload.get("depDate") or ""))
        arr_date_pretty = html_lib.escape(pretty_date(payload.get("arrDate") or ""))
        parts.append(
            "<p style='margin:14px 0 6px 0;'>"
            f"Round trip options for <strong>{from_city}</strong> ⇌ "
            f"<strong>{to_city}</strong>. "
            f"Outbound on <strong>{dep_date_pretty}</strong>, "
            f"Return on <strong>{arr_date_pretty}</strong>. "
            "Both legs are time-zone segregated — pick any combination.</p>"
        )

        for sector_idx, sector_block in enumerate(processed["sector_blocks"]):
            label = "OUTBOUND" if sector_idx == 0 else "RETURN"
            sc_from = payload.get("fromCityName") if sector_idx == 0 else payload.get("toCityName")
            sc_to = payload.get("toCityName") if sector_idx == 0 else payload.get("fromCityName")
            caption = (
                f"{label} — {pretty_date(sector_block['departure_date'])} "
                f"({format_city_display(sector_block['from_city'], sc_from)} → {format_city_display(sector_block['to_city'], sc_to)})"
            )
            parts.append(
                f"<p style='{section_title_style}'>"
                f"{html_lib.escape(caption)}</p>"
            )
            prefix = "O" if sector_idx == 0 else "R"
            rows_html, n_rendered = render_sector_rows(
                sector_block, lambda n, _p=prefix: f"{_p}{n}"
            )
            if n_rendered > 0:
                has_options = True
            parts.append(table_open())
            parts.append(rows_html)
            if n_rendered == 0:
                parts.append(empty_results_row(payload))
            parts.append(table_close())

    if has_options:
        parts.append(footer_inclusions_and_rules())
        parts.append(_confirm_options_block())
    parts.append(footer_signature_block())
    parts.append("</body></html>")
    return "".join(parts)
