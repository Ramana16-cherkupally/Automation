"""Shared building blocks for the per-trip-type flight-option renderers.

The one-way / round-trip / multi-city renderers all delegate cell, band, and
footer rendering here so the look stays in one place.
"""
from __future__ import annotations

import html as html_lib
import re
from collections import defaultdict
from datetime import date, datetime, time as dt_time, timedelta, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

from app.config import settings
from app.services.trexedia.formatting import (
    airline_label,
    dep_arr,
    duration_label,
    first_leg_departure_time,
    fmt_inr,
    pretty_date,
    stops_label,
)
from app.services.trexedia.styles import (
    COLORS,
    style_disclaimer,
    style_fare_rules_link,
    style_gstin_line,
    style_hr,
    style_row_alt,
    style_table,
    style_td,
    style_td_center,
    style_td_code,
    style_td_corp,
    style_td_price,
    style_th,
    style_zone_row,
)
from app.services.trexedia.tiers import extract_tier_prices
from app.services.trexedia.time_zones import TIME_ZONES, classify_zone

# Placeholder until the agency provides a real fare-rules URL.
FARE_RULES_URL = "https://www.zuna.ai/fare-rules"


def client_greeting(customer_name: Optional[str]) -> str:
    name = (customer_name or "").strip() or "{{Client_Name}}"
    return f"Dear {html_lib.escape(name)},"


section_title_style = (
    "font-weight:700;font-size:14pt;margin:18px 0 6px 0;"
    f"color:{COLORS['zone_bg']};"
)


def table_open() -> str:
    return (
        f"<table style='{style_table}'>"
        "<thead><tr>"
        f"<th style='{style_th}'>Code</th>"
        f"<th style='{style_th}'>Airline / Flight</th>"
        f"<th style='{style_th}'>Dep → Arr</th>"
        f"<th style='{style_th}'>Duration</th>"
        f"<th style='{style_th}'>Stops</th>"
        f"<th style='{style_th}'>Saver (₹)</th>"
        f"<th style='{style_th}'>SME (₹)</th>"
        f"<th style='{style_th}'>Corporate (₹)</th>"
        "</tr></thead><tbody>"
    )


def table_close() -> str:
    return "</tbody></table>"


def zone_band(label: str, emoji: str = "") -> str:
    icon = f"{html_lib.escape(emoji)} " if emoji else ""
    return (
        f"<tr><td colspan='8' style='{style_zone_row}'>"
        f"{icon}{html_lib.escape(label)}</td></tr>"
    )


def sector_band(label: str) -> str:
    return (
        f"<tr><td colspan='8' style='{style_zone_row}'>"
        f"{html_lib.escape(label)}</td></tr>"
    )


def flight_row(
    option: Dict[str, Any],
    tiers: Dict[str, Optional[float]],
    code: str,
    airline_map: Dict[str, str],
    zone_local_idx: int,
) -> str:
    label = airline_label(option, airline_map)
    row_bg = style_row_alt(zone_local_idx)
    return (
        f"<tr style='{row_bg}'>"
        f"<td style='{style_td_code}'>{html_lib.escape(code)}</td>"
        f"<td style='{style_td}'>{html_lib.escape(label)}</td>"
        f"<td style='{style_td_center}'>{html_lib.escape(dep_arr(option))}</td>"
        f"<td style='{style_td_center}'>{html_lib.escape(duration_label(option))}</td>"
        f"<td style='{style_td_center}'>{html_lib.escape(stops_label(option))}</td>"
        f"<td style='{style_td_price}'>{html_lib.escape(fmt_inr(tiers['Saver']))}</td>"
        f"<td style='{style_td_price}'>{html_lib.escape(fmt_inr(tiers['SME']))}</td>"
        f"<td style='{style_td_corp}'>{html_lib.escape(fmt_inr(tiers['Corporate']))}</td>"
        "</tr>"
    )


_DEFAULT_TIME_FROM = "00:00"
_DEFAULT_TIME_TILL = "23:59"
_VALID_PRICE_TIERS = ("Corporate", "Saver", "SME")


def _resolve_price_tier(value: Any) -> str:
    """Normalize priceTier to one of the valid tier labels; fall back to Corporate."""
    if not isinstance(value, str):
        return "Corporate"
    cleaned = value.strip()
    for tier in _VALID_PRICE_TIERS:
        if cleaned.lower() == tier.lower():
            return tier
    return "Corporate"


def _arrival_time(option: Dict[str, Any]) -> str:
    directions = option.get("direction") or []
    if not directions:
        return "00:00"
    legs = directions[0].get("leg") or []
    if not legs:
        return "00:00"
    return legs[-1].get("arrival_time") or "00:00"


_DURATION_HOURS_RE = re.compile(r"(\d+)\s*h", re.IGNORECASE)
_DURATION_MINUTES_RE = re.compile(r"(\d+)\s*m(?!s)", re.IGNORECASE)


def _total_duration_minutes(option: Dict[str, Any]) -> Optional[int]:
    """Total flight duration in minutes.

    Trexedia's response field can be either an integer count of minutes OR a
    pre-formatted string like "1h 35m" / "2h" / "45m" (see formatting.py:75
    where `duration_label` returns it verbatim when already a string). Handle
    both.
    """
    directions = option.get("direction") or []
    if not directions:
        return None
    raw = directions[0].get("duration")
    if raw is None:
        return None
    if isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        return int(raw)
    if isinstance(raw, str):
        s = raw.strip()
        if not s:
            return None
        try:
            return int(s)
        except ValueError:
            pass
        hours_match = _DURATION_HOURS_RE.search(s)
        mins_match = _DURATION_MINUTES_RE.search(s)
        hours = int(hours_match.group(1)) if hours_match else 0
        mins = int(mins_match.group(1)) if mins_match else 0
        if hours == 0 and mins == 0:
            return None
        return hours * 60 + mins
    return None


def _leg_date(leg: Dict[str, Any], key: str) -> Optional[date]:
    """Parse a leg's `DD/MM/YYYY` date field, or None if absent/unparseable."""
    raw = leg.get(key)
    if not isinstance(raw, str):
        return None
    try:
        return datetime.strptime(raw.strip(), "%d/%m/%Y").date()
    except ValueError:
        return None


# India Standard Time is a fixed UTC+5:30 (no DST), so we derive "now in IST"
# from UTC directly — no tzdata dependency, correct regardless of server TZ.
_IST_OFFSET = timedelta(hours=5, minutes=30)


def _now_ist() -> datetime:
    """Current wall-clock time in India (naive), for comparing flight departure
    times that Trexedia reports in local IST."""
    return (datetime.now(timezone.utc) + _IST_OFFSET).replace(tzinfo=None)


def _option_has_departed(option: Dict[str, Any], now: datetime) -> bool:
    """True when the flight's departure date+time is already in the past.

    Lets a same-day search drop flights that have already left, so the customer
    never sees an unbookable option. A future date always sits ahead of ``now``,
    so this is a no-op for anything but today. A missing/unparseable departure
    date or time is left in (we don't guess it away)."""
    directions = option.get("direction") or []
    if not directions:
        return False
    legs = directions[0].get("leg") or []
    if not legs:
        return False
    dep_date = _leg_date(legs[0], "departure_date")
    if dep_date is None:
        return False
    raw_time = legs[0].get("departure_time")
    if not isinstance(raw_time, str):
        return False
    try:
        hh, mm = (int(part) for part in raw_time.strip().split(":")[:2])
        dep_dt = datetime.combine(dep_date, dt_time(hh, mm))
    except (ValueError, TypeError):
        return False
    return dep_dt < now


def _arrival_day_offset(option: Dict[str, Any]) -> int:
    """How many calendar days after departure the flight lands (0 = same day).

    Trexedia legs carry explicit `departure_date` / `arrival_date` fields
    (`DD/MM/YYYY`), so a red-eye that crosses midnight is detected directly from
    the dates — comparing the last leg's arrival date to the first leg's
    departure date. When those dates are missing we fall back to the `HH:MM`
    comparison (arrival earlier than departure ⇒ next day), assuming a sub-24h
    flight.
    """
    directions = option.get("direction") or []
    if not directions:
        return 0
    legs = directions[0].get("leg") or []
    if not legs:
        return 0

    dep_date = _leg_date(legs[0], "departure_date")
    arr_date = _leg_date(legs[-1], "arrival_date")
    if dep_date is not None and arr_date is not None:
        return max((arr_date - dep_date).days, 0)

    # Fallback when the legs carry no dates: a zero-padded HH:MM arrival that
    # sorts before the departure means the flight crossed midnight. String
    # comparison is what the rest of this module already uses for HH:MM.
    return 1 if _arrival_time(option) < first_leg_departure_time(option) else 0


def _in_time_window(time_str: str, time_from: Optional[str], time_till: Optional[str]) -> bool:
    """True if `time_str` falls inside [time_from, time_till].

    Both bounds at their defaults (00:00–23:59) means "no filter" — returns True.
    Single-bound windows treat the missing bound as unbounded. Windows where
    time_from > time_till (e.g. "21:00" → "05:59") wrap around midnight.
    """
    if time_from == _DEFAULT_TIME_FROM and time_till == _DEFAULT_TIME_TILL:
        return True
    if not time_from and not time_till:
        return True
    if time_from and time_till:
        if time_from <= time_till:
            return time_from <= time_str <= time_till
        return time_str >= time_from or time_str <= time_till
    if time_from:
        return time_str >= time_from
    return time_str <= time_till


def _normalize_airline_list(value: Any) -> List[str]:
    """Accept str OR list[str] (for back-compat with old DDB entries) and
    return a clean list of non-empty trimmed names."""
    if value is None:
        return []
    if isinstance(value, str):
        return [value.strip()] if value.strip() else []
    if isinstance(value, list):
        return [str(item).strip() for item in value if isinstance(item, (str, int, float)) and str(item).strip()]
    return []


# Generic carrier words that carry no identifying signal, so the model's
# "Akasa Air" still matches the provider's "Akasa".
_AIRLINE_STOPWORDS = {"air", "airline", "airlines", "airways", "aviation", "ltd", "limited"}


def _airline_tokens(text: str) -> set[str]:
    """Lowercased alphanumeric tokens with generic carrier words removed.

    Falls back to the raw tokens if stripping stopwords would empty the set
    (e.g. a name that is only "Air")."""
    tokens = re.findall(r"[a-z0-9]+", text.lower())
    core = {t for t in tokens if t not in _AIRLINE_STOPWORDS}
    return core or set(tokens)


def sort_zone_options(
    options_in_zone: List[Tuple[Dict[str, Any], Dict[str, Optional[float]]]],
    preferences: Optional[Dict[str, Any]] = None,
) -> List[Tuple[Dict[str, Any], Dict[str, Optional[float]]]]:
    preferences = preferences or {}
    sort_by = (preferences.get("sortBy") or "price").strip().lower()
    price_tier = _resolve_price_tier(preferences.get("priceTier"))

    def key(pair):
        option, tiers = pair
        dep = first_leg_departure_time(option)
        tier_price = tiers.get(price_tier)
        tier_price = tier_price if tier_price is not None else float("inf")
        corp = tiers.get("Corporate")
        corp = corp if corp is not None else float("inf")
        if sort_by == "duration":
            duration = _total_duration_minutes(option)
            duration = duration if duration is not None else float("inf")
            return (duration, tier_price, dep)
        return (tier_price, corp, dep)

    options_in_zone.sort(key=key)
    return options_in_zone[: settings.trexedia_max_options_per_zone]


def _matches_preferences(
    option: Dict[str, Any],
    airline_map: Dict[str, str],
    preferences: Dict[str, Any],
    tier_prices: Dict[str, Optional[float]],
) -> bool:
    if not preferences:
        return True

    directions = option.get("direction") or []
    if not directions:
        return False
    legs = directions[0].get("leg") or []
    if not legs:
        return False

    # Departure time window
    if not _in_time_window(
        first_leg_departure_time(option),
        preferences.get("timeFrom"),
        preferences.get("timeTill"),
    ):
        return False

    # Arrival time window (independent of departure). A constrained upper bound
    # ("arrive by 16:00") means by that time ON THE TRAVEL DATE, so a flight that
    # lands the next day never satisfies it — the HH:MM comparison alone can't
    # see the midnight rollover, so reject next-day arrivals up front.
    arr_till = preferences.get("arrTimeTill")
    if (
        arr_till
        and arr_till != _DEFAULT_TIME_TILL
        and _arrival_day_offset(option) >= 1
    ):
        return False
    if not _in_time_window(
        _arrival_time(option),
        preferences.get("arrTimeFrom"),
        arr_till,
    ):
        return False

    # Duration range
    duration_min = preferences.get("durationMin")
    duration_max = preferences.get("durationMax")
    if duration_min is not None or duration_max is not None:
        d = _total_duration_minutes(option)
        if d is None:
            return False
        try:
            if duration_min is not None and d < int(duration_min):
                return False
            if duration_max is not None and d > int(duration_max):
                return False
        except (ValueError, TypeError):
            return False

    # Stops — exact match
    pref_stops = preferences.get("stops")
    if pref_stops is not None:
        try:
            if int(directions[0].get("stops", 0)) != int(pref_stops):
                return False
        except (ValueError, TypeError):
            pass

    # Stops — ceiling
    stops_max = preferences.get("stopsMax")
    if stops_max is not None:
        try:
            if int(directions[0].get("stops", 0)) > int(stops_max):
                return False
        except (ValueError, TypeError):
            pass

    # Airline — list with any-match. Match on code or name tokens so the
    # model's "Akasa Air" still matches the provider's "Akasa"/"QP".
    airlines = _normalize_airline_list(preferences.get("preferredAirline"))
    if airlines:
        code = legs[0].get("flight_code", "")
        name = legs[0].get("flight_name") or airline_map.get(code, "")
        opt_tokens = _airline_tokens(f"{code} {name}")
        if not any(_airline_tokens(a) & opt_tokens for a in airlines):
            return False

    # Flight number
    pref_flight = preferences.get("flightNumber")
    if pref_flight:
        code = legs[0].get("flight_code", "")
        number = legs[0].get("flight_number", "")
        full_flight = f"{code}{number}".replace(" ", "").replace("-", "").lower()
        pref_flight_norm = str(pref_flight).replace(" ", "").replace("-", "").lower()
        if pref_flight_norm not in full_flight and full_flight not in pref_flight_norm:
            return False

    # Price range against the chosen tier
    price_min = preferences.get("priceMin")
    price_max = preferences.get("priceMax")
    if price_min is not None or price_max is not None:
        tier = _resolve_price_tier(preferences.get("priceTier"))
        price = tier_prices.get(tier)
        if price is None:
            return False
        try:
            if price_min is not None and price < float(price_min):
                return False
            if price_max is not None and price > float(price_max):
                return False
        except (ValueError, TypeError):
            return False

    return True


def render_sector_rows(
    sector_block: Dict[str, Any],
    code_fn: Callable[[int], str],
) -> Tuple[str, int]:
    """Render zone bands + flight rows for one sector. Returns (html, n_rows).

    `code_fn(per_sector_counter)` is called with a 1-based counter and returns
    the option code string to display.
    """
    parts: List[str] = []
    code_counter = 0
    rendered = 0
    for spec in TIME_ZONES:
        options_in_zone = sector_block["by_zone"].get(spec.label)
        if not options_in_zone:
            continue
        options_in_zone = sort_zone_options(options_in_zone, sector_block.get("preferences"))
        parts.append(zone_band(spec.label, spec.emoji))
        for zone_local_idx, (option, tiers) in enumerate(options_in_zone):
            code_counter += 1
            rendered += 1
            parts.append(
                flight_row(
                    option,
                    tiers,
                    code_fn(code_counter),
                    sector_block["airline_map"],
                    zone_local_idx,
                )
            )
    return "".join(parts), rendered


def _option_is_nonstop(option: Dict[str, Any]) -> bool:
    directions = option.get("direction") or []
    if not directions:
        return False
    try:
        return int(directions[0].get("stops", 0)) == 0
    except (ValueError, TypeError):
        return False


def all_options_nonstop(processed: Optional[Dict[str, Any]]) -> bool:
    """True when every rendered option is non-stop (or nothing is shown).

    Lets the intro line claim "non-stop" only when accurate — connecting
    flights surface only on the no-non-stop fallback or an explicit client
    override, in which case this returns False.
    """
    if not processed:
        return True
    for sector_block in processed.get("sector_blocks", []):
        for items in sector_block.get("by_zone", {}).values():
            for option, _tiers in items:
                if not _option_is_nonstop(option):
                    return False
    return True


def process_search_result(
    payload: Dict[str, Any], search: Dict[str, Any]
) -> Dict[str, Any]:
    """Process one Trexedia search response into renderable form.

    Returns a dict with:
        sector_blocks   — per-sector grouped options by time zone
        qualified_count — number of flights rendered into the table

    Flights with one or more missing tier prices are kept; the missing cells
    render as an em-dash via `fmt_inr(None)`.

    Non-stop is the default: when the user has not constrained stops (neither
    `stops` nor `stopsMax`), the sector is narrowed to non-stop flights only.
    Connecting flights are kept only as a fallback — if that narrowing would
    leave zero flights (no non-stop service operates on the sector), the
    original list is kept. A client who explicitly asks for connecting options
    sets `stops`/`stopsMax`, which skips this narrowing entirely.
    """
    sectors = search.get("searchResults") or []
    qualified_count = 0
    raw_option_count = 0
    sector_blocks: List[Dict[str, Any]] = []

    # Outbound (sector 0) uses `preferences`; the return leg (sector 1+) uses
    # `returnPreferences` when the client gave the legs distinct filters,
    # falling back to `preferences` otherwise. One-way / multi-city payloads
    # have a single sector and no returnPreferences, so they always use
    # `preferences` — behavior unchanged.
    preferences = payload.get("preferences") or {}
    return_preferences = payload.get("returnPreferences") or preferences

    now_ist = _now_ist()

    for sector_idx, sector in enumerate(sectors):
        active_prefs = preferences if sector_idx == 0 else return_preferences
        stops_unconstrained = (
            active_prefs.get("stops") is None and active_prefs.get("stopsMax") is None
        )

        airline_map = sector.get("airlineMap") or {}
        by_zone: Dict[str, List[Tuple[Dict[str, Any], Dict[str, Optional[float]]]]] = defaultdict(list)

        raw_option_count += len(sector.get("flightResBean") or [])
        sector_qualified = 0
        for option in sector.get("flightResBean") or []:
            directions = option.get("direction") or []
            if not directions:
                continue
            legs = directions[0].get("leg") or []
            if not legs:
                continue

            # Drop flights that have already departed (same-day searches only —
            # future dates are always ahead of now).
            if _option_has_departed(option, now_ist):
                continue

            tier_prices = extract_tier_prices(option)

            if not _matches_preferences(option, airline_map, active_prefs, tier_prices):
                continue

            sector_qualified += 1
            dep_time = first_leg_departure_time(option)
            by_zone[classify_zone(dep_time)].append((option, tier_prices))

        if stops_unconstrained:
            nonstop_by_zone: Dict[str, List[Tuple[Dict[str, Any], Dict[str, Optional[float]]]]] = defaultdict(list)
            nonstop_count = 0
            for zone_label, items in by_zone.items():
                for option, tiers in items:
                    if _option_is_nonstop(option):
                        nonstop_by_zone[zone_label].append((option, tiers))
                        nonstop_count += 1
            if nonstop_count > 0:
                by_zone = nonstop_by_zone
                sector_qualified = nonstop_count

        qualified_count += sector_qualified

        sector_blocks.append({
            "from_city": sector.get("fromCity") or payload.get("fromCity") or "",
            "to_city": sector.get("toCity") or payload.get("toCity") or "",
            "departure_date": sector.get("departureDate") or payload.get("depDate") or "",
            "airline_map": airline_map,
            "by_zone": by_zone,
            "preferences": active_prefs,
        })

    return {
        "sector_blocks": sector_blocks,
        "qualified_count": qualified_count,
        "raw_option_count": raw_option_count,
    }


def _format_stops_qualifier(stops: Any) -> str:
    """'non-stop ', '1-stop ', '2-stop ', ... — empty string if unset/invalid."""
    if stops is None:
        return ""
    try:
        n = int(stops)
    except (ValueError, TypeError):
        return ""
    if n < 0:
        return ""
    if n == 0:
        return "non-stop "
    return f"{n}-stop "


def _format_time_window(time_from: Optional[str], time_till: Optional[str], label: str = "departure") -> str:
    # Treat each bound at its documented default as "not specified" so we only
    # echo what the user actually constrained.
    if time_from == _DEFAULT_TIME_FROM:
        time_from = None
    if time_till == _DEFAULT_TIME_TILL:
        time_till = None

    if time_from and time_till:
        return f" with {label} between {time_from} – {time_till}"
    if time_from:
        return f" with {label} from {time_from} onwards"
    if time_till:
        return f" with {label} until {time_till}"
    return ""


def _format_minutes(minutes: int) -> str:
    h, m = divmod(int(minutes), 60)
    if h and m:
        return f"{h}h {m}m"
    if h:
        return f"{h}h"
    return f"{m}m"


def _format_duration_qualifier(duration_min: Any, duration_max: Any) -> str:
    try:
        d_min = int(duration_min) if duration_min is not None else None
        d_max = int(duration_max) if duration_max is not None else None
    except (ValueError, TypeError):
        return ""
    if d_min is not None and d_max is not None:
        return f" lasting {_format_minutes(d_min)}–{_format_minutes(d_max)}"
    if d_max is not None:
        return f" under {_format_minutes(d_max)}"
    if d_min is not None:
        return f" longer than {_format_minutes(d_min)}"
    return ""


def _format_stops_ceiling_qualifier(stops_max: Any) -> str:
    if stops_max is None:
        return ""
    try:
        n = int(stops_max)
    except (ValueError, TypeError):
        return ""
    if n < 0:
        return ""
    if n == 0:
        return "non-stop "
    return f"up to {n}-stop "


def _format_price_qualifier(preferences: Dict[str, Any]) -> str:
    price_min = preferences.get("priceMin")
    price_max = preferences.get("priceMax")
    if price_min is None and price_max is None:
        return ""
    tier = _resolve_price_tier(preferences.get("priceTier"))
    try:
        lo = float(price_min) if price_min is not None else None
        hi = float(price_max) if price_max is not None else None
    except (ValueError, TypeError):
        return ""
    if lo is not None and hi is not None:
        return f" with {tier} price between ₹{int(round(lo)):,} and ₹{int(round(hi)):,}"
    if hi is not None:
        return f" with {tier} price under ₹{int(round(hi)):,}"
    if lo is not None:
        return f" with {tier} price above ₹{int(round(lo)):,}"
    return ""


def _format_airline_qualifier(value: Any) -> str:
    names = _normalize_airline_list(value)
    if not names:
        return ""
    if len(names) == 1:
        return f" on {names[0]}"
    if len(names) == 2:
        return f" on {names[0]} or {names[1]}"
    return f" on {', '.join(names[:-1])}, or {names[-1]}"


def _no_flights_message(preferences: Dict[str, Any]) -> str:
    if not preferences:
        return "No flights available."

    # Stops descriptor — prefer exact match, fall back to ceiling.
    stops_q = _format_stops_qualifier(preferences.get("stops"))
    if not stops_q:
        stops_q = _format_stops_ceiling_qualifier(preferences.get("stopsMax"))

    dep_q = _format_time_window(
        preferences.get("timeFrom"), preferences.get("timeTill"), "departure"
    )
    arr_q = _format_time_window(
        preferences.get("arrTimeFrom"), preferences.get("arrTimeTill"), "arrival"
    )
    duration_q = _format_duration_qualifier(
        preferences.get("durationMin"), preferences.get("durationMax")
    )
    airline_q = _format_airline_qualifier(preferences.get("preferredAirline"))
    flight = (preferences.get("flightNumber") or "")
    flight_q = f" matching flight {str(flight).strip()}" if str(flight).strip() else ""
    price_q = _format_price_qualifier(preferences)

    return (
        f"No {stops_q}flights available{dep_q}{arr_q}{duration_q}"
        f"{airline_q}{flight_q}{price_q}."
    ).replace("  ", " ")


def empty_results_row(preferences: Dict[str, Any]) -> str:
    """A full-width row used inside the table body when zero flights matched.

    Takes the active preferences dict (not the whole payload) so a round-trip
    return sector can echo its own returnPreferences window rather than the
    outbound's.
    """
    message = _no_flights_message(preferences or {})
    style = (
        f"border:1px solid {COLORS['grid']};padding:14px 10px;text-align:center;"
        f"font-style:italic;color:{COLORS['muted']};background:{COLORS['row_a']};"
    )
    return (
        f"<tr><td colspan='8' style='{style}'>"
        f"{html_lib.escape(message)}</td></tr>"
    )


def render_failure_notice(payload: Dict[str, Any]) -> str:
    """Inline failure block when a Trexedia call fails for one payload."""
    from_city = html_lib.escape(payload.get("fromCity") or "")
    to_city = html_lib.escape(payload.get("toCity") or "")
    dep_date_pretty = html_lib.escape(pretty_date(payload.get("depDate") or ""))
    is_round_trip = payload.get("tripType") == "roundTrip"
    return_note = (
        f", returning on <strong>{html_lib.escape(pretty_date(payload.get('arrDate') or ''))}</strong>"
        if is_round_trip and payload.get("arrDate")
        else ""
    )
    return (
        "<p style='margin:14px 0 6px 0;'>"
        f"We couldn't fetch options for <strong>{from_city}</strong> → "
        f"<strong>{to_city}</strong> on <strong>{dep_date_pretty}</strong>"
        f"{return_note} just now. An agent will follow up shortly.</p>"
    )


def render_no_options_notice(payload: Dict[str, Any]) -> str:
    """Inline block when Trexedia ran the search but returned zero flights for
    this payload — a real "no flights on this sector" result, NOT a system
    failure. Distinct from `render_failure_notice` (which is for searches that
    could not complete) so the customer is not told it was our fault."""
    from_city = html_lib.escape(payload.get("fromCity") or "")
    to_city = html_lib.escape(payload.get("toCity") or "")
    dep_date_pretty = html_lib.escape(pretty_date(payload.get("depDate") or ""))
    is_round_trip = payload.get("tripType") == "roundTrip"
    return_note = (
        f", returning on <strong>{html_lib.escape(pretty_date(payload.get('arrDate') or ''))}</strong>"
        if is_round_trip and payload.get("arrDate")
        else ""
    )
    return (
        "<p style='margin:14px 0 6px 0;'>"
        f"There are no flights available for <strong>{from_city}</strong> → "
        f"<strong>{to_city}</strong> on <strong>{dep_date_pretty}</strong>"
        f"{return_note}. If your dates are flexible, please share alternative "
        "dates and we'll be glad to check other options for you.</p>"
    )


def render_no_options_leg_notice(payload: Dict[str, Any], leg_num: int) -> str:
    """Multi-city variant of :func:`render_no_options_notice`, tagged with the
    leg number so the customer/agent knows which leg had no flights."""
    from_city = html_lib.escape(payload.get("fromCity") or "")
    to_city = html_lib.escape(payload.get("toCity") or "")
    dep_date_pretty = html_lib.escape(pretty_date(payload.get("depDate") or ""))
    return (
        "<p style='margin:8px 0;'>"
        f"<strong>LEG {leg_num}</strong>: There are no flights available for "
        f"<strong>{from_city}</strong> → <strong>{to_city}</strong> on "
        f"<strong>{dep_date_pretty}</strong>. If your dates are flexible, please "
        "share alternative dates and we'll be glad to check other options.</p>"
    )


def render_invalid_date_notice(payload: Dict[str, Any]) -> str:
    """Inline notice when a leg's travel date has already passed."""
    from_city = html_lib.escape(payload.get("fromCity") or payload.get("fromCityName") or "")
    to_city = html_lib.escape(payload.get("toCity") or payload.get("toCityName") or "")
    dep_date_pretty = html_lib.escape(pretty_date(payload.get("depDate") or ""))
    return (
        "<p style='margin:14px 0 6px 0;'>"
        f"The travel date <strong>{dep_date_pretty}</strong> for "
        f"<strong>{from_city}</strong> → <strong>{to_city}</strong> is invalid as it "
        "has already passed. Kindly share the revised travel dates so we can fetch "
        "your options.</p>"
    )


def render_invalid_date_section_message(dep_date_pretty: str) -> str:
    """Message shown in place of an options table for a round-trip section whose
    travel date has already passed (the heading above it names the leg/date)."""
    return (
        "<p style='margin:6px 0 12px 0;'>"
        f"The travel date <strong>{html_lib.escape(dep_date_pretty)}</strong> is "
        "invalid as it has already passed. Kindly share the revised travel date so "
        "we can fetch options for this leg.</p>"
    )


def render_invalid_date_leg_notice(payload: Dict[str, Any], leg_num: int) -> str:
    """Multi-city variant of :func:`render_invalid_date_notice`, tagged with the
    leg number so the customer/agent knows which leg needs a revised date."""
    from_city = html_lib.escape(payload.get("fromCity") or payload.get("fromCityName") or "")
    to_city = html_lib.escape(payload.get("toCity") or payload.get("toCityName") or "")
    dep_date_pretty = html_lib.escape(pretty_date(payload.get("depDate") or ""))
    return (
        "<p style='margin:8px 0;'>"
        f"<strong>LEG {leg_num}</strong>: The travel date "
        f"<strong>{dep_date_pretty}</strong> for <strong>{from_city}</strong> → "
        f"<strong>{to_city}</strong> is invalid as it has already passed. Kindly "
        "share the revised travel dates so we can fetch your options.</p>"
    )


def render_leg_failure_notice(payload: Dict[str, Any], leg_num: int) -> str:
    """Multi-city variant — same content as `render_failure_notice` but
    prefixed with a LEG N tag so the agent knows which leg dropped."""
    from_city = html_lib.escape(payload.get("fromCity") or "")
    to_city = html_lib.escape(payload.get("toCity") or "")
    dep_date_pretty = html_lib.escape(pretty_date(payload.get("depDate") or ""))
    return (
        "<p style='margin:8px 0;'>"
        f"<strong>LEG {leg_num}</strong>: We couldn't fetch options for "
        f"<strong>{from_city}</strong> → <strong>{to_city}</strong> on "
        f"<strong>{dep_date_pretty}</strong> just now. "
        "An agent will follow up shortly.</p>"
    )


def footer_inclusions_and_rules() -> str:
    return (
        "<p style='margin:14px 0 2px 0;'><strong>Inclusions:</strong></p>"
        "<p style='margin:2px 0 4px 0;'><strong>Above Fare includes Service Fee + GST</strong></p>"
        "<p style='margin:2px 0 12px 0;'>"
        "• <strong>Saver</strong>: Base fare + taxes + 15kg check-in + 7kg cabin<br>"
        "• <strong>SME</strong>: Saver + GST invoice + 1 free seat selection (non-front rows)<br>"
        "• <strong>Corporate</strong>: SME + free 1× date change + priority check-in + 0% convenience fee"
        "</p>"
        f"<p style='margin:8px 0;'>"
        f"<a href='{FARE_RULES_URL}' style='{style_fare_rules_link}'>Fare Rules Hyper Link</a>"
        "</p>"
    )


def footer_signature_block() -> str:
    return (
        "<p style='margin:14px 0 0 0;'>Best regards,</p>"
        "<p style='margin:0 0 4px 0;'><strong>SSIT HELPDESK</strong></p>"
        f"<p style='{style_gstin_line}'>"
        "GSTIN: 36AABCS1234X1Z5 &nbsp;|&nbsp; IATA: 14-3 XXXXX &nbsp;|&nbsp; "
        f"<a href='https://www.zuna.ai' style='color:{COLORS['muted']};'>www.zuna.ai</a>"
        "</p>"
        f"<hr style='{style_hr}'>"
        f"<p style='{style_disclaimer}'>"
        "• Fares are live and subject to change at the time of ticketing.<br>"
        "• Only non-stop flights are displayed by default. Connecting options "
        "available on request or when no non-stop service operates on the sector.<br>"
        "• GST invoice issued under SSIT GSTIN 36AABCS1234X1Z5. "
        "ITC eligible per client GST registration.<br>"
        "• Cancellation/change penalties as per airline rules + SSIT service fee "
        "per contracted SLA.<br>"
        "• Powered by Zuna™ — agentic AI travel platform. "
        "SSIT — A Uniglobe Partner."
        "</p>"
    )


def letter_code(n: int) -> str:
    """1 → A, 2 → B, ..., 26 → Z, 27 → AA, ... — Excel-style column labels.

    Used for multi-city per-leg option codes (L1-A, L1-B, ..., L1-AA).
    """
    if n < 1:
        return ""
    s = ""
    while n > 0:
        n, r = divmod(n - 1, 26)
        s = chr(ord("A") + r) + s
    return s
