"""Allowed intents and tags for the classifier, plus the priority order
used to sort multi-intent responses."""
from __future__ import annotations

from typing import Set

CLASSIFICATION_FAILURE = "CLASSIFICATION_FAILURE"

VALID_INTENTS: Set[str] = {
    "FLIGHT_OPTIONS",
    "TICKET_ISSUANCE",
    "BOARDING_PASS",
    "OUT_OF_SCOPE",
    CLASSIFICATION_FAILURE,
}

VALID_PRIMARY_TAGS: Set[str] = {
    "DOM-OPTIONS", "INT-OPTIONS",
    "DOM-ISSUANCE", "INT-ISSUANCE",
    "DOM-BOARDING", "INT-BOARDING",
    "DOM-FLIGHT-FARE", "INT-FLIGHT-FARE",
}

VALID_ANCILLARY_TAGS: Set[str] = {
    "DOM-ANC-SEAT", "DOM-ANC-MEAL", "DOM-ANC-BAGGAGE",
    "DOM-REISSUE", "DOM-CANCEL", "DOM-MISC", "DOM-ESCALATION",
    "INT-ANC-SEAT", "INT-ANC-MEAL", "INT-ANC-BAGGAGE",
    "INT-REISSUE", "INT-CANCEL", "INT-MISC", "INT-ESCALATION",
}

PRIORITY_ORDER = {
    "FLIGHT_OPTIONS": 0,
    "TICKET_ISSUANCE": 1,
    "BOARDING_PASS": 2,
    "OUT_OF_SCOPE": 3,
    CLASSIFICATION_FAILURE: 4,
}
