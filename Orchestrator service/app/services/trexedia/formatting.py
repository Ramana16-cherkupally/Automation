"""Small pure formatters reused across the renderer.

All functions are HTML-naïve — they return raw strings that the renderer
escapes via `html.escape` before embedding in cells.
"""
from __future__ import annotations

from datetime import datetime
def format_city_display(iata_code: str, city_name: Optional[str] = None) -> str:
    iata = iata_code.strip().upper() if iata_code else ""
    name = city_name.strip() if city_name else ""
    
    if name and iata and name.upper() != iata:
        return f"{name} ({iata})"
    if iata:
        return iata
    return name

def format_city_display(iata_code: str, city_name: Optional[str] = None) -> str:
    iata = iata_code.strip().upper() if iata_code else ""
    name = city_name.strip() if city_name else ""
    
    if name and iata and name.upper() != iata:
        return f"{name} ({iata})"
    if iata:
        return iata
    return name


def airline_label(option: Dict[str, Any], airline_map: Dict[str, str]) -> str:
    directions = option.get("direction") or []
    if not directions:
        return "Unknown Flight"
    legs = directions[0].get("leg") or []
    if not legs:
        return "Unknown Flight"
    first = legs[0]
    code = first.get("flight_code", "")
    number = first.get("flight_number", "")
    name = first.get("flight_name") or airline_map.get(code, code)
    return f"{name} {code}-{number}".strip()


def dep_arr(option: Dict[str, Any]) -> str:
    directions = option.get("direction") or []
    if not directions:
        return "—"
    legs = directions[0].get("leg") or []
    if not legs:
        return "—"
    dep = legs[0].get("departure_time", "--:--")
    arr = legs[-1].get("arrival_time", "--:--")
    return f"{dep} → {arr}"


def stops_label(option: Dict[str, Any]) -> str:
    directions = option.get("direction") or []
    if not directions:
        return ""
    stops = directions[0].get("stops", 0)
    if stops == 0:
        return "Non-stop"
    if stops == 1:
        return "1 stop"
    return f"{stops} stops"


def duration_label(option: Dict[str, Any]) -> str:
    directions = option.get("direction") or []
    if not directions:
        return ""
    duration = directions[0].get("duration")
    if duration is None:
        return ""
    if isinstance(duration, str):
        return duration
    try:
        mins = int(duration)
    except (TypeError, ValueError):
        return str(duration)
    return f"{mins // 60}h {mins % 60}m"


def fmt_inr(amount: Optional[float]) -> str:
    """Indian-rupee thousands-separated formatter. Returns an em-dash when
    `amount is None`, which is how the main table renders a fare tier whose
    family is absent from a given Trexedia option."""
    if amount is None:
        return "—"
    return f"₹{int(round(amount)):,}"


def pretty_date(yyyy_mm_dd: str) -> str:
    try:
        return datetime.strptime(yyyy_mm_dd, "%Y-%m-%d").strftime("%a, %d %b %Y")
    except ValueError:
        return yyyy_mm_dd


def first_leg_departure_time(option: Dict[str, Any]) -> str:
    directions = option.get("direction") or []
    if not directions:
        return "00:00"
    legs = directions[0].get("leg") or []
    if not legs:
        return "00:00"
    return legs[0].get("departure_time") or "00:00"


def route_label(option: Dict[str, Any]) -> str:
    """`FROM → TO` based on the first/last leg's city codes."""
    directions = option.get("direction") or []
    if not directions:
        return ""
    legs = directions[0].get("leg") or []
    if not legs:
        return ""
    src = legs[0].get("source_city_code", "?")
    dst = legs[-1].get("destination_city_code", "?")
    return f"{src} → {dst}"
