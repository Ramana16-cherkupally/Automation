"""Time-zone bucketing for flight departure times.

Half-open intervals `[start, end)`. The Night bucket wraps midnight, so a
departure time of 23:30 or 02:15 both fall into "NIGHT".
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
    ZoneSpec("EARLY MORNING (04:00 – 07:59)", time(4, 0), time(8, 0), "🌅"),
    ZoneSpec("MORNING (08:00 – 11:59)", time(8, 0), time(12, 0), "🌞"),
    ZoneSpec("AFTERNOON (12:00 – 16:59)", time(12, 0), time(17, 0), "☀️"),
    ZoneSpec("EVENING (17:00 – 20:59)", time(17, 0), time(21, 0), "🌇"),
    ZoneSpec("NIGHT (21:00 – 03:59)", time(21, 0), time(4, 0), "🌙"),
]


def classify_zone(hhmm: str) -> str:
    """Bucket a `HH:MM` departure-time string into one of the TIME_ZONES labels.

    Unparseable input falls through to NIGHT (matches demo behaviour).
    """
    try:
        t = datetime.strptime(hhmm, "%H:%M").time()
    except ValueError:
        return TIME_ZONES[-1].label

    for spec in TIME_ZONES:
        if spec.start < spec.end:
            if spec.start <= t < spec.end:
                return spec.label
        else:
            # Wraps midnight (Night)
            if t >= spec.start or t < spec.end:
                return spec.label

    return TIME_ZONES[-1].label
