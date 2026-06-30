"""Color palette + reusable CSS-string builders for the flight-options email.

Single source of truth for the look. The renderer never hard-codes colors or
font stacks; it always references these symbols.
"""
from __future__ import annotations

COLORS: dict[str, str] = {
    "header_bg":   "#1F2937",  # rgb(31, 41, 55)   table header band
    "header_text": "#FFFFFF",
    "zone_bg":     "#C9892F",  # rgb(201, 137, 47) time-zone band
    "zone_text":   "#FFFFFF",
    "row_a":       "#FFFFFF",  # rgb(255, 255, 255) alternating row A
    "row_b":       "#F7F1E3",  # rgb(247, 241, 227) alternating row B (cream)
    "corp_text":   "#8B6508",  # rgb(139, 101, 8)  Corporate column emphasis
    "fare_rules":  "#C00000",  # red link for Fare Rules
    "grid":        "#D0D7DE",  # neutral light grey grid lines
    "muted":       "#57606A",  # muted gray for disclaimers/footer
    "body_text":   "#1F2328",
}

FONT_STACK = "Calibri, 'Segoe UI', Arial, sans-serif"

# Body / outer wrapper
body_style = (
    f"font-family:{FONT_STACK};font-size:11pt;color:{COLORS['body_text']};"
    "line-height:1.45;padding:24px;"
)

# Table-level
style_table = (
    "border-collapse:collapse;width:100%;"
    f"font-family:{FONT_STACK};font-size:10.5pt;margin:8px 0 14px 0;"
)

style_th = (
    f"border:1px solid {COLORS['grid']};background:{COLORS['header_bg']};"
    f"color:{COLORS['header_text']};padding:6px 8px;text-align:center;font-weight:700;"
)

# Time-zone band row (full-width single cell)
style_zone_row = (
    f"border:1px solid {COLORS['grid']};background:{COLORS['zone_bg']};"
    f"color:{COLORS['zone_text']};padding:6px 10px;font-weight:700;font-size:10.5pt;"
)

# Generic body cells (no row-background, that comes via style_row_alt)
_cell_base = f"border:1px solid {COLORS['grid']};padding:5px 8px;vertical-align:top;"
style_td = _cell_base
style_td_center = _cell_base + "text-align:center;"
style_td_code = _cell_base + "font-weight:700;text-align:center;"
style_td_price = (
    f"border:1px solid {COLORS['grid']};padding:5px 8px;text-align:center;"
    "font-variant-numeric:tabular-nums;vertical-align:top;"
)
style_td_corp = (
    f"border:1px solid {COLORS['grid']};padding:5px 8px;text-align:center;"
    f"font-variant-numeric:tabular-nums;color:{COLORS['corp_text']};font-weight:700;"
    "vertical-align:top;"
)


def style_row_alt(zone_local_index: int) -> str:
    """Return a `background:` snippet for a flight row, alternating per zone.

    `zone_local_index` is 0-based within the current zone (NOT the global row
    counter), so banding restarts at the top of each time-zone band.
    Index 0 → white (`row_a`), 1 → cream (`row_b`), 2 → white, etc.
    """
    bg = COLORS["row_a"] if zone_local_index % 2 == 0 else COLORS["row_b"]
    return f"background:{bg};"


# Inline anchors / footer typography
style_fare_rules_link = (
    f"color:{COLORS['fare_rules']};font-weight:700;text-decoration:none;"
)
style_gstin_line = (
    f"font-style:italic;color:{COLORS['muted']};font-size:10pt;margin:0 0 14px 0;"
)
style_disclaimer = (
    f"font-size:9.5pt;color:{COLORS['muted']};line-height:1.55;margin:0;"
)
style_hr = (
    f"border:none;border-top:1px solid {COLORS['grid']};margin:16px 0 8px 0;"
)
