"""CC-list composition for outbound customer replies."""
from __future__ import annotations

import re
from typing import List, Optional

_EMAIL_REGEX = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def build_reply_cc(
    customer_email: Optional[str],
    sources: List[List[str]],
    self_addresses: List[Optional[str]],
) -> tuple[List[str], List[str]]:
    """Compose deduped, case-insensitive, order-preserving union of CCs.
    Returns (final_cc, filtered_out).
    """
    final_cc: List[str] = []
    filtered_out: List[str] = []
    seen: set[str] = set()

    exclusions: set[str] = set()
    if customer_email:
        exclusions.add(customer_email.lower().strip())
    for addr in self_addresses:
        if addr:
            exclusions.add(addr.lower().strip())

    for source in sources:
        for addr in source:
            if not isinstance(addr, str) or not addr.strip():
                continue
            addr_lower = addr.lower().strip()

            if addr_lower in seen:
                continue

            seen.add(addr_lower)

            if addr_lower in exclusions:
                filtered_out.append(addr.strip())
                continue

            if addr_lower.endswith("@zohodesk.in") or addr_lower.endswith("@zohodesk.com"):
                filtered_out.append(addr.strip())
                continue

            if not _EMAIL_REGEX.match(addr_lower):
                filtered_out.append(addr.strip())
                continue

            final_cc.append(addr.strip())

    return final_cc, filtered_out
