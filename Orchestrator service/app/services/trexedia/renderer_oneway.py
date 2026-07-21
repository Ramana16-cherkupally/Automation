"""One-way trip renderer (Email Template 1).

Single payload, single sector. Codes are A1, A2, ... in zone order.
"""
from __future__ import annotations

import html as html_lib
from typing import Any, Dict, Optional

from app.services.trexedia.renderer_common import (
    all_options_nonstop,
    client_greeting,
    empty_results_row,
    footer_inclusions_and_rules,
    footer_signature_block,
    render_failure_notice,
    render_invalid_date_notice,
    render_no_options_notice,
    render_sector_rows,
    table_close,
    table_open,
)
from app.services.trexedia.formatting import format_city_display, pretty_date
from app.services.trexedia.styles import body_style


def _confirm_options_block() -> str:
    return (
        "<p style='margin:12px 0 2px 0;'><strong>Confirm options:</strong></p>"
        "<p style='margin:2px 0;'>✉&nbsp; Reply: &ldquo;Confirm A7 – Corporate&rdquo;</p>"
        "<p style='margin:2px 0;'>📞&nbsp; Call: +91-40-XXXX XXXX "
        "&nbsp;|&nbsp; 💬 WhatsApp: +91-XXXXX XXXXX</p>"
        "<p style='margin:2px 0;'>🔁&nbsp; Need different timing or routing? "
        "Reply with preference — agent will rebuild within 5 minutes.</p>"
        "<p style='margin:2px 0 12px 0;'>✈&nbsp; Prefer connecting flights? "
        "Reply &ldquo;Show connecting options&rdquo; — only non-stop flights "
        "are shown by default.</p>"
    )


def render_oneway_html(
    *,
    payload: Dict[str, Any],
    processed: Optional[Dict[str, Any]],
    customer_name: Optional[str],
    invalid_date: bool = False,
    no_options: bool = False,
) -> str:
    parts = [
        f"<html><body style='{body_style}'>",
        f"<p style='margin:6px 0;'>{client_greeting(customer_name)}</p>",
    ]

    has_options = False

    if invalid_date:
        parts.append(render_invalid_date_notice(payload))
    elif no_options:
        parts.append(render_no_options_notice(payload))
    elif processed is None or not processed["sector_blocks"]:
        parts.append(render_failure_notice(payload))
    else:
        from_city = html_lib.escape(format_city_display(payload.get("fromCity") or "", payload.get("fromCityName")))
        to_city = html_lib.escape(format_city_display(payload.get("toCity") or "", payload.get("toCityName")))
        dep_date_pretty = html_lib.escape(pretty_date(payload.get("depDate") or ""))
        nonstop = "non-stop " if all_options_nonstop(processed) else ""
        parts.append(
            "<p style='margin:14px 0 6px 0;'>"
            f"Below are {nonstop}flight options for <strong>{from_city}</strong> → "
            f"<strong>{to_city}</strong> on <strong>{dep_date_pretty}</strong>, "
            "segregated by time of day. Within each time zone, options are listed "
            "from lowest to highest fare. Each option is priced across our three "
            "fare classes for instant comparison.</p>"
        )

        # One-way has a single sector; if Trexedia ever returns more, fold them
        # into the same A1.. sequence.
        global_counter = {"n": 0}

        def code_fn(_: int) -> str:
            global_counter["n"] += 1
            return f"A{global_counter['n']}"

        sector_rows_html = []
        total_rendered = 0
        for sector_block in processed["sector_blocks"]:
            rows_html, n_rendered = render_sector_rows(sector_block, code_fn)
            sector_rows_html.append(rows_html)
            total_rendered += n_rendered
        has_options = total_rendered > 0

        if has_options:
            parts.append(
                "<p style='margin:6px 0 10px 0;'><strong>To confirm: "
                "Reply with the Option Code and Fare Class — e.g., "
                "&ldquo;Confirm A2 – Corporate&rdquo;. Prices are live and may change."
                "</strong></p>"
            )

        parts.append(table_open())
        for rows_html in sector_rows_html:
            parts.append(rows_html)
        if not has_options:
            parts.append(empty_results_row(payload.get("preferences") or {}))
        parts.append(table_close())

    if has_options:
        parts.append(footer_inclusions_and_rules())
        parts.append(_confirm_options_block())
    parts.append(footer_signature_block())
    parts.append("</body></html>")
    return "".join(parts)
