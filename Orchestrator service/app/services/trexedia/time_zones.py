"""Time-zone bucketing for flight departure times.

Half-open intervals `[start, end)` spanning a clean 00:00–23:59 day (no
midnight wrap). The Late Evening bucket ends at midnight (`end = time(0, 0)`),
so the existing wrap branch in `classify_zone` keeps 18:00–23:59 in that zone.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, time
from typing import List


@dataclass(frozen=True)
class ZoneSpec:
    label: str
    start: time
    end: time  # exclusive
    emoji: str = ""


TIME_ZONES: List[ZoneSpec] = [
    ZoneSpec("EARLY MORNING (Before 06:00)", time(0, 0), time(6, 0), "🌅"),
    ZoneSpec("MORNING (06:00 – 11:59)", time(6, 0), time(12, 0), "🌞"),
    ZoneSpec("AFTERNOON (12:00 – 17:59)", time(12, 0), time(18, 0), "☀️"),
    ZoneSpec("LATE EVENING (18:00 – 23:59)", time(18, 0), time(0, 0), "🌙"),
]


def classify_zone(hhmm: str) -> str:
    """Bucket a `HH:MM` departure-time string into one of the TIME_ZONES labels.

    Unparseable input falls through to EARLY MORNING (the first zone).
    """
    try:
        t = datetime.strptime(hhmm, "%H:%M").time()
    except ValueError:
        return TIME_ZONES[0].label

    for spec in TIME_ZONES:
        if spec.start < spec.end:
            if spec.start <= t < spec.end:
                return spec.label
        else:
            # Wraps midnight (Late Evening, end = 00:00)
            if t >= spec.start or t < spec.end:
                return spec.label

    return TIME_ZONES[0].label
