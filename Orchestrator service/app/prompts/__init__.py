"""Prompt strings for every Bedrock LLM call the orchestrator makes.

One file per prompt; this `__init__.py` re-exports the public names so
existing `from app.prompts import X` callers keep working.
"""
from app.prompts._shared import reference_date_today
from app.prompts.boarding_pass import BOARDING_PASS_PROMPT
from app.prompts.flight_options import FLIGHT_OPTIONS_PROMPT
from app.prompts.intent import INTENT_PROMPT
from app.prompts.out_of_scope import OUT_OF_SCOPE_PROMPT
from app.prompts.tagging import TAGGING_PROMPT
from app.prompts.ticket_issuance import TICKET_ISSUANCE_PROMPT

__all__ = [
    "BOARDING_PASS_PROMPT",
    "FLIGHT_OPTIONS_PROMPT",
    "INTENT_PROMPT",
    "OUT_OF_SCOPE_PROMPT",
    "TAGGING_PROMPT",
    "TICKET_ISSUANCE_PROMPT",
    "reference_date_today",
]
