"""Step 2 of the orchestration pipeline: per-intent entity extraction.

Given a validated `IntentClassification`, dispatch each intent to its
corresponding extraction prompt, parse the model response, and return one
`EntityExtractionResult` per intent.
"""
from __future__ import annotations

import json
import logging
import re
from datetime import date, datetime
from typing import Any, Callable, Dict, List, Optional

from pydantic import BaseModel, Field

from app.config import settings
from app.prompts import (
    BOARDING_PASS_PROMPT,
    FLIGHT_OPTIONS_PROMPT,
    OUT_OF_SCOPE_PROMPT,
    TICKET_ISSUANCE_PROMPT,
    reference_date_today,
)
from app.services.airports import AirportCandidate, AirportResolution, resolve_city
from app.services.llm import Conversation
from app.services.logging import TraceLogger
from app.services.pipeline.intent import IntentClassification, IntentResult

logger = logging.getLogger(__name__)


_PROMPT_BUILDERS: Dict[str, Callable[[], str]] = {
    "FLIGHT_OPTIONS": lambda: FLIGHT_OPTIONS_PROMPT.format(
        reference_date=reference_date_today()
    ),
    "TICKET_ISSUANCE": lambda: TICKET_ISSUANCE_PROMPT.format(
        reference_date=reference_date_today()
    ),
    "BOARDING_PASS": lambda: BOARDING_PASS_PROMPT.format(),
    "OUT_OF_SCOPE": lambda: OUT_OF_SCOPE_PROMPT.format(),
}

_CONVO_NAMES = {
    "FLIGHT_OPTIONS": "flight_options",
    "TICKET_ISSUANCE": "ticket_issuance",
    "BOARDING_PASS": "boarding_pass",
    "OUT_OF_SCOPE": "out_of_scope",
}


class EntityExtractionResult(BaseModel):
    intent: str
    payload: Dict[str, Any]
    usage: Dict[str, int] = Field(default_factory=dict)


class EntityExtraction(BaseModel):
    results: List[EntityExtractionResult]

    @property
    def by_intent(self) -> Dict[str, EntityExtractionResult]:
        return {r.intent: r for r in self.results}

    @property
    def usage_total(self) -> Dict[str, int]:
        total: Dict[str, int] = {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0}
        for r in self.results:
            for k, v in r.usage.items():
                total[k] = total.get(k, 0) + v
        return total


async def extract_entities(
    *,
    classification: IntentClassification,
    messages: List[Dict[str, Any]],
    tl: TraceLogger,
) -> EntityExtraction:
    """Run entity extraction for every intent in the classification.

    `messages` is the same Bedrock Converse-shaped list passed to
    `classify_intent` — alternating user/assistant turns ending with the
    latest customer ``user`` turn.
    """
    results: List[EntityExtractionResult] = []
    for r in classification.results:
        if r.intent not in _PROMPT_BUILDERS:
            tl.warning(
                step="ENTITY.SKIP",
                message=f"No extractor wired for intent {r.intent}; skipping",
                data={"intent": r.intent},
            )
            continue
        results.append(await _extract_for_intent(r, messages=messages, tl=tl))
    return EntityExtraction(results=results)


async def _extract_for_intent(
    r: IntentResult, *, messages: List[Dict[str, Any]], tl: TraceLogger
) -> EntityExtractionResult:
    intent = r.intent
    system_prompt = _PROMPT_BUILDERS[intent]()
    convo_name = _CONVO_NAMES[intent]

    intent_messages = _project_assistant_for_intent(messages, intent)

    # Resolve ambiguous numeric dates (DD/MM vs MM/DD) deterministically in the
    # email text before extraction, so the model copies an unambiguous date
    # instead of guessing the ordering (see _normalize_numeric_dates).
    if intent in ("FLIGHT_OPTIONS", "TICKET_ISSUANCE"):
        intent_messages, normalized = _normalize_numeric_dates_in_messages(
            intent_messages, _reference_today().year
        )
        if normalized:
            tl.info(
                step=f"ENTITY.{intent}.NUMERIC_DATE_NORMALIZED",
                message="Rewrote ambiguous numeric date(s) to day-first spelled-out form",
                data={"intent": intent},
            )

    tl.info(
        step=f"ENTITY.{intent}.START",
        message=f"Starting entity extraction for {intent}",
        data={"intent": intent, "tags": r.tags, "message_count": len(intent_messages)},
    )

    convo = Conversation(
        name=f"entity.{convo_name}",
        system=system_prompt,
        tl=tl,
        # Multi-payload extractions (one payload per flight) overflow the
        # default maxTokens and truncate the JSON; give the extractor headroom.
        inference_config={
            "maxTokens": settings.bedrock_entity_max_tokens,
            "temperature": settings.bedrock_temperature,
        },
    )
    raw = await convo.send_with_history(intent_messages)
    payload = _parse_json_object(raw, tl=tl, intent=intent)
    # Defensive: if the model regressed and produced our storage wrapper as
    # its response, drill past it to recover the flat schema. With the
    # per-intent assistant projection this path should be unreachable, but
    # it's cheap insurance against future prompt/model regressions that
    # would otherwise escalate every result to FLIGHT_OPTIONS_UNKNOWN triage.
    payload = _unwrap_intent_payload(payload, intent)
    if not isinstance(payload, dict):
        tl.error(
            step=f"ENTITY.{intent}.PARSE",
            message="Extractor returned a non-object payload after unwrap",
            data={"intent": intent, "type": type(payload).__name__},
        )
        raise ValueError(f"{intent} extraction produced non-object payload")

    if intent == "FLIGHT_OPTIONS":
        prior = _latest_prior_payload(messages, intent)
        if prior is not None:
            _carry_forward_from_prior(
                payload, prior, _latest_user_text(messages), tl=tl
            )
        _reconcile_flight_option_missing_fields(payload, tl=tl)
        _clear_time_windows_when_flight_pinned(payload, tl=tl)
        _reconcile_airline_when_flight_pinned(payload, tl=tl)
        _resolve_flight_option_iatas(payload, tl=tl)
        _consolidate_forward_chain(payload, tl=tl)
        _consolidate_exact_mirror_roundtrip(payload, tl=tl)
        _flag_past_date_errors(payload, tl=tl)

    tl.info(
        step=f"ENTITY.{intent}.DONE",
        message=f"Entity extraction complete for {intent}",
        data={"intent": intent, "payload": payload, "usage": convo.usage_total},
    )

    return EntityExtractionResult(
        intent=intent,
        payload=payload,
        usage=convo.usage_total,
    )


# Customer-facing required fields the FLIGHT_OPTIONS extractor may legitimately
# report as missing, mapped to the plain-English label used in the traveler
# message. Mirrors the "FIELD NAME → PLAIN ENGLISH" table in the prompt. Listed
# in the order they should appear in a rebuilt message.
_FLIGHT_OPTIONS_USER_FIELD_LABELS: Dict[str, str] = {
    "fromCityName": "departure city",
    "toCityName": "destination city",
    "depDate": "travel date",
    "arrDate": "return date",
}

_GREETING_RE = re.compile(r"^\s*((?:hi|hello|hey|dear)\b[^,]*),", re.IGNORECASE)


def _field_is_present(value: Any) -> bool:
    """A required field counts as supplied when it is non-null and, for strings,
    not blank."""
    if value is None:
        return False
    if isinstance(value, str):
        return bool(value.strip())
    return True


def _join_english(items: List[str]) -> str:
    """Join labels into a natural English list ("a", "a and b", "a, b, and c")."""
    if len(items) == 1:
        return items[0]
    if len(items) == 2:
        return f"{items[0]} and {items[1]}"
    return ", ".join(items[:-1]) + f", and {items[-1]}"


def _rebuild_failed_user_message(original: Optional[str], missing_labels: List[str]) -> str:
    """Compose a FAILED traveler message naming only the still-missing fields,
    preserving the model's greeting (incl. the traveler's name) when present."""
    greeting = "Hi there"
    if isinstance(original, str):
        m = _GREETING_RE.match(original)
        if m:
            greeting = m.group(1).strip()
    detail_word = "this detail" if len(missing_labels) == 1 else "these details"
    return (
        f"{greeting}, to proceed with your booking I still need the "
        f"{_join_english(missing_labels)}. Could you please reply with "
        f"{detail_word} so I can go ahead?"
    )


# ── Cross-turn carry-forward backstop ────────────────────────────────────────
# The extractor is stateless: prior-turn fields survive only if the LLM re-emits
# them. nova-2-lite is unreliable here — a short follow-up that supplies one
# missing detail (e.g. "hyd to thirupathi") makes it re-extract from scratch and
# DROP everything else it had already captured (dates, trip type, preferences).
# Section 6 of FLIGHT_OPTIONS_PROMPT tells the model to carry forward, but it
# ignores those rules on terse follow-ups. This deterministic backstop restores
# the dropped fields from the most recent prior payload. It is bounded to the
# single-payload follow-up case; multi-payload alignment is ambiguous and left
# to the model.

# Documented preference defaults (mirrors Section 7 of FLIGHT_OPTIONS_PROMPT).
# Used to tell a follow-up that DROPPED prior filters (all keys back at default)
# apart from one the model deliberately left at default.
_PREFERENCES_DEFAULTS: Dict[str, Any] = {
    "timeFrom": "00:00",
    "timeTill": "23:59",
    "arrTimeFrom": "00:00",
    "arrTimeTill": "23:59",
    "durationMin": None,
    "durationMax": None,
    "stops": None,
    "stopsMax": None,
    "preferredAirline": None,
    "flightNumber": None,
    "priceMin": None,
    "priceMax": None,
    "priceTier": "Corporate",
    "sortBy": "price",
}

# Latest-turn phrases signalling the customer DELIBERATELY relaxed/cleared the
# preference block — so a follow-up whose preferences came back at defaults did
# so on purpose and must NOT be re-populated from the prior turn. SET-style
# changes ("only Indigo", "morning flights") need no entry: they leave the
# current preferences NON-default, which already blocks restore.
_PREF_CLEAR_PHRASES = (
    "all flight", "all the flight", "all option", "all the option",
    "everything", "send me everything", "anything you have",
    "any airline", "any carrier", "all airlines", "no airline preference",
    "any time", "anytime", "all timings", "all-day", "any departure",
    "any arrival", "land anytime", "no time preference",
    "any stop", "any number of stops", "with stops", "with layover",
    "include connection", "any duration", "any price", "no price limit",
    "no preference", "regardless of", "reset", "clear the", "clear filter",
    "start fresh", "without any filter", "no filter", "remove the filter",
    "remove all",
)

# Phrases that drop the return leg (roundTrip → oneWay). Distinguish a deliberate
# downgrade from the model simply forgetting the return on a terse follow-up.
_RETURN_DROP_PHRASES = (
    "one way", "one-way", "oneway", "drop the return", "without the return",
    "without return", "remove the return", "no return", "skip the return",
    "cancel the return", "just the outbound", "only the outbound",
)

# Mentions that mean the customer addressed passengers / cabin this turn, so the
# prior count / fare class must NOT be restored over their (possibly default-
# valued) intent, e.g. "make it just 1 adult", "back to economy".
_PAX_PHRASES = (
    "adult", "child", "infant", "passenger", "pax", "traveller", "traveler",
    "person", "people", "guest",
)
_FARE_PHRASES = ("economy", "business", "first class", "premium")


def _latest_user_text(messages: List[Dict[str, Any]]) -> str:
    """Concatenated text of the most recent ``user`` turn."""
    for m in reversed(messages):
        if m.get("role") == "user":
            return "".join(
                b.get("text", "")
                for b in (m.get("content") or [])
                if isinstance(b, dict) and "text" in b
            )
    return ""


def _latest_prior_payload(
    messages: List[Dict[str, Any]], intent: str
) -> Optional[Dict[str, Any]]:
    """Recover the most recent prior payload for ``intent`` from history.

    Reuses the same parsing helpers as the assistant-turn projection so both the
    persisted storage wrapper and the bare-entities shape are accepted. Returns
    None on the first turn (no assistant history) → backstop is a no-op."""
    for m in reversed(messages):
        if m.get("role") != "assistant":
            continue
        text = "".join(
            b.get("text", "")
            for b in (m.get("content") or [])
            if isinstance(b, dict) and "text" in b
        )
        if not text.strip():
            continue
        try:
            data = json.loads(text)
        except (json.JSONDecodeError, TypeError):
            continue
        entities = _entities_from_agent_content(data)
        if entities and intent in entities:
            recovered = _unwrap_intent_payload(entities[intent], intent)
            if isinstance(recovered, dict):
                return recovered
    return None


def _single_payload(payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """The one leg of a single-payload extraction, else None."""
    legs = payload.get("payloads")
    if isinstance(legs, list) and len(legs) == 1 and isinstance(legs[0], dict):
        return legs[0]
    return None


def _prefs_are_default(prefs: Any) -> bool:
    """True when a preferences block holds only documented defaults (an absent
    block counts as default)."""
    if not isinstance(prefs, dict):
        return True
    return all(
        prefs.get(k, default) == default for k, default in _PREFERENCES_DEFAULTS.items()
    )


def _required_missing_fields(leg: Dict[str, Any]) -> List[str]:
    """Customer-suppliable required fields still null on a leg (mirrors Section
    4). SYSTEM-FILLED IATA fields are excluded — the resolver fills those."""
    missing = [
        f for f in ("fromCityName", "toCityName", "depDate") if not _field_is_present(leg.get(f))
    ]
    if leg.get("tripType") == "roundTrip" and not _field_is_present(leg.get("arrDate")):
        missing.append("arrDate")
    return missing


def _carry_forward_from_prior(
    payload: Dict[str, Any],
    prior: Dict[str, Any],
    latest_user_text: str,
    *,
    tl: TraceLogger,
) -> None:
    """Restore fields the model dropped on a follow-up from the prior payload.

    Bounded to the single-payload-on-both-sides case. Cities and dates are
    restored unconditionally (a follow-up never nulls them — it only changes
    them to a new value, which is non-null and therefore kept). Trip type,
    preferences, passenger counts, and fare class are restored only during a
    clarification loop (the prior turn FAILED asking for missing fields) and only
    when no trigger says the customer changed/relaxed them — so a deliberate
    clear/downgrade is never reverted, even when phrased in a way the trigger
    lists miss. After any restore the required set is re-validated and
    ``result``/``missingFields`` recomputed."""
    cur = _single_payload(payload)
    pri = _single_payload(prior)
    if cur is None or pri is None:
        return
    text = (latest_user_text or "").lower()
    restored: List[str] = []

    # Cities — never legitimately nulled on a follow-up.
    for name_field, country_field in (
        ("fromCityName", "fromCountry"),
        ("toCityName", "toCountry"),
    ):
        if not _field_is_present(cur.get(name_field)) and _field_is_present(pri.get(name_field)):
            cur[name_field] = pri.get(name_field)
            cur[country_field] = pri.get(country_field)
            restored.append(name_field)
    if "fromCityName" in restored or "toCityName" in restored:
        # Null SYSTEM-FILLED fields so _resolve_flight_option_iatas re-runs.
        for f in ("fromCity", "toCity", "isInternational", "iataConfidence"):
            cur[f] = None

    # depDate — never nulled on a follow-up.
    if not _field_is_present(cur.get("depDate")) and _field_is_present(pri.get("depDate")):
        cur["depDate"] = pri.get("depDate")
        restored.append("depDate")

    # arrDate is safe to restore unconditionally: a null arrDate on a roundTrip
    # is always amnesia — an intentional return-drop also flips tripType to
    # oneWay (handled below), so it never co-occurs with a roundTrip leg.
    if (
        cur.get("tripType") == "roundTrip"
        and not _field_is_present(cur.get("arrDate"))
        and _field_is_present(pri.get("arrDate"))
    ):
        cur["arrDate"] = pri.get("arrDate")
        restored.append("arrDate")

    # Optional / structural state (trip-type upgrade, preferences, passenger
    # counts, fare class) is restored ONLY during a clarification loop — i.e. the
    # prior turn FAILED asking the customer for missing fields and this reply is
    # answering. Once a booking has SUCCEEDED, a follow-up is an edit, so we trust
    # the model: an intentional clear like "send me all available flight options"
    # is never reverted — even when phrased in a way the trigger lists below miss
    # (the lists are a secondary guard, not the primary one). For these fields a
    # dropped-to-default value is ambiguous (deliberate clear vs. amnesia), and
    # this prior-FAILED gate is the only reliable way to tell the two apart.
    if (prior.get("result") or "").upper() == "FAILED":
        drops_return = any(p in text for p in _RETURN_DROP_PHRASES)
        if (
            cur.get("tripType") == "oneWay"
            and pri.get("tripType") == "roundTrip"
            and not drops_return
        ):
            cur["tripType"] = "roundTrip"
            restored.append("tripType")
            if not _field_is_present(cur.get("arrDate")) and _field_is_present(
                pri.get("arrDate")
            ):
                cur["arrDate"] = pri.get("arrDate")
                restored.append("arrDate")

        # Preferences block — restore dropped filters unless the reply relaxed them.
        if not any(p in text for p in _PREF_CLEAR_PHRASES):
            if _prefs_are_default(cur.get("preferences")) and not _prefs_are_default(
                pri.get("preferences")
            ):
                cur["preferences"] = pri.get("preferences")
                restored.append("preferences")
            if (
                cur.get("tripType") == "roundTrip"
                and cur.get("returnPreferences") is None
                and pri.get("returnPreferences") is not None
            ):
                cur["returnPreferences"] = pri.get("returnPreferences")
                restored.append("returnPreferences")

        # Passenger counts — restore unless the reply addressed passengers.
        if not any(p in text for p in _PAX_PHRASES):
            for field, default in (("noOfAdults", 1), ("noOfChildren", 0), ("noOfInfant", 0)):
                if cur.get(field, default) == default and pri.get(field, default) != default:
                    cur[field] = pri.get(field)
                    restored.append(field)

        # Fare class — restore unless the reply named a cabin.
        if not any(p in text for p in _FARE_PHRASES):
            if cur.get("fareClass", "Economy") == "Economy" and pri.get("fareClass", "Economy") != "Economy":
                cur["fareClass"] = pri.get("fareClass")
                restored.append("fareClass")

    if not restored:
        return

    # Re-validate required fields and reset result/missingFields. Without this a
    # now-complete payload would stay FAILED, and _reconcile_flight_option_missing_fields
    # would then see every listed field present and wrongly escalate to AGENT_ESCALATION.
    missing = _required_missing_fields(cur)
    if missing:
        payload["missingFields"] = [{"payloadIndex": cur.get("payloadIndex"), "fields": missing}]
        payload["result"] = "FAILED"
        payload["message"] = (
            "Missing required entities in 1 payload(s). Cannot call Flight Search API."
        )
    else:
        payload["missingFields"] = []
        payload["result"] = "SUCCESS"
        payload["message"] = "All required entities extracted. Ready to call Flight Search API."
        payload["userMessage"] = None
        payload["agentNotes"] = None

    tl.info(
        step="ENTITY.FLIGHT_OPTIONS.CARRY_FORWARD",
        message=f"Restored {len(restored)} field(s) the model dropped from the prior turn",
        data={"restored": restored, "result": payload["result"]},
    )


def _reconcile_flight_option_missing_fields(
    payload: Dict[str, Any], *, tl: TraceLogger
) -> None:
    """Drop any field the model flagged as missing but that is actually populated,
    then rebuild the traveler message from the corrected list.

    The extractor LLM authors ``missingFields`` and ``userMessage`` itself and
    occasionally over-reports — e.g. listing a present travel date alongside a
    genuinely missing city. Nothing downstream re-derives the missing set, so the
    bad claim reaches the customer verbatim. Reconciling here makes it impossible
    for a populated field to be reported missing to the traveler.

    Only runs on FAILED extractions (the customer-message branch). Resolver
    (IATA) fields are left untouched — they are filled afterwards by
    :func:`_resolve_flight_option_iatas`.
    """
    if (payload.get("result") or "").upper() != "FAILED":
        return
    raw_missing = payload.get("missingFields")
    if not isinstance(raw_missing, list):
        return

    payloads_by_index: Dict[Any, Dict[str, Any]] = {
        p.get("payloadIndex"): p
        for p in (payload.get("payloads") or [])
        if isinstance(p, dict)
    }

    dropped: List[Dict[str, Any]] = []
    reconciled: List[Dict[str, Any]] = []
    for entry in raw_missing:
        if not isinstance(entry, dict):
            reconciled.append(entry)
            continue
        leg = payloads_by_index.get(entry.get("payloadIndex")) or {}
        fields = entry.get("fields") if isinstance(entry.get("fields"), list) else []
        kept, removed = [], []
        for f in fields:
            if f in _FLIGHT_OPTIONS_USER_FIELD_LABELS and _field_is_present(leg.get(f)):
                removed.append(f)
            else:
                kept.append(f)
        if removed:
            dropped.append({"payloadIndex": entry.get("payloadIndex"), "fields": removed})
        entry["fields"] = kept
        if kept:
            reconciled.append(entry)

    # Log only when we actually corrected the model's structured list; an
    # unchanged list is the common case and not worth a warning.
    if dropped:
        tl.warning(
            step="ENTITY.FLIGHT_OPTIONS.MISSING_FIELDS_RECONCILED",
            message="Model reported populated field(s) as missing; dropped them from the customer message",
            data={"dropped": dropped, "reconciled": reconciled},
        )
    payload["missingFields"] = reconciled

    missing_labels = [
        label
        for field_name, label in _FLIGHT_OPTIONS_USER_FIELD_LABELS.items()
        if any(field_name in (e.get("fields") or []) for e in reconciled if isinstance(e, dict))
    ]
    if not missing_labels:
        # FAILED but no customer-facing field is actually missing — either the
        # model over-reported every field it listed, or it returned FAILED with
        # nothing the customer can supply (e.g. an empty missingFields list). We
        # can't compose a coherent "please send X" reply, so escalate for human
        # review instead of emailing the traveler.
        payload["result"] = "AGENT_ESCALATION"
        payload["userMessage"] = None
        payload["message"] = "Uncertainty detected in 1 payload(s). Escalating to agent for review."
        payload["agentNotes"] = (
            "Extractor returned FAILED but no customer-facing field is actually "
            "missing. Review the request manually."
        )
        return

    # Always derive the traveler message from the reconciled missing set, even
    # when nothing was dropped: the model's free-text userMessage often asks for
    # fields it did NOT list as missing (e.g. a travel date that was provided).
    # Rebuilding from the structured list guarantees the prose names exactly the
    # missing fields and nothing the customer already supplied.
    payload["userMessage"] = _rebuild_failed_user_message(
        payload.get("userMessage"), missing_labels
    )


# Time-window keys reset to their documented defaults when a flight number pins
# the leg. Mirrors the "FLIGHT NUMBER" rule in FLIGHT_OPTIONS_PROMPT (Section 3).
_TIME_WINDOW_DEFAULTS: Dict[str, str] = {
    "timeFrom": "00:00",
    "timeTill": "23:59",
    "arrTimeFrom": "00:00",
    "arrTimeTill": "23:59",
}


def _clear_time_windows_when_flight_pinned(
    payload: Dict[str, Any], *, tl: TraceLogger
) -> None:
    """Reset a leg's departure/arrival time windows to default when its
    ``flightNumber`` is set.

    A pinned flight number ALONE identifies the flight, so a time window adds a
    redundant and fragile filter that drops the very flight when the stored
    departure time differs by even a minute from the pasted one. The prompt says
    to leave the windows at default in this case, but the model still lifts the
    departure time out of a vertically-laid-out pasted option — so enforce the
    invariant here. Applies independently to ``preferences`` (outbound) and
    ``returnPreferences`` (return) of every payload.
    """
    cleared: List[Dict[str, Any]] = []
    for leg in payload.get("payloads") or []:
        if not isinstance(leg, dict):
            continue
        for slot in ("preferences", "returnPreferences"):
            prefs = leg.get(slot)
            if not isinstance(prefs, dict) or not prefs.get("flightNumber"):
                continue
            changed = {
                k: prefs[k]
                for k, default in _TIME_WINDOW_DEFAULTS.items()
                if prefs.get(k) not in (None, default)
            }
            if not changed:
                continue
            prefs.update(_TIME_WINDOW_DEFAULTS)
            cleared.append(
                {"payloadIndex": leg.get("payloadIndex"), "slot": slot, "was": changed}
            )

    if cleared:
        tl.warning(
            step="ENTITY.FLIGHT_OPTIONS.TIME_WINDOW_CLEARED",
            message="Reset time window(s) to default on flight-number-pinned leg(s)",
            data={"cleared": cleared},
        )


# IATA airline codes the extractor can map back to a canonical carrier name, so
# a pinned flight number can correct a mislabelled preferredAirline. Mirrors the
# code list documented in FLIGHT_OPTIONS_PROMPT.
_CARRIER_CODE_TO_NAME: Dict[str, str] = {
    "6E": "IndiGo",
    "QP": "Akasa Air",
    "AI": "Air India",
    "IX": "Air India Express",
    "SG": "SpiceJet",
    "UK": "Vistara",
}

# An airline code (2 alphanumerics) followed by 1-4 digits, e.g. "AI427", "6E411".
_FLIGHT_NUMBER_RE = re.compile(r"^([A-Z0-9]{2})\d{1,4}$")


def _carrier_from_flight_number(flight_number: Any) -> Optional[str]:
    """Canonical airline name for a flight number's leading IATA code, or None
    when the value isn't a recognisable ``<code><digits>`` string with a known
    code."""
    if not isinstance(flight_number, str):
        return None
    norm = flight_number.upper().replace(" ", "").replace("-", "")
    m = _FLIGHT_NUMBER_RE.match(norm)
    if not m:
        return None
    return _CARRIER_CODE_TO_NAME.get(m.group(1))


def _reconcile_airline_when_flight_pinned(
    payload: Dict[str, Any], *, tl: TraceLogger
) -> None:
    """Overwrite a leg's ``preferredAirline`` with the carrier implied by its
    pinned ``flightNumber``.

    A flight number's IATA prefix uniquely identifies the operating carrier, so
    when it disagrees with the model-extracted airline the number wins — a
    customer who pastes "Air India Express AI427" means flight AI427, which is an
    Air India (AI) service, not Air India Express (IX). Left unreconciled, the
    airline filter vetoes the very flight the customer named. Mirrors the
    flight-number-is-authoritative reasoning in
    _clear_time_windows_when_flight_pinned. Applies to ``preferences`` and
    ``returnPreferences`` of every payload.
    """
    reconciled: List[Dict[str, Any]] = []
    for leg in payload.get("payloads") or []:
        if not isinstance(leg, dict):
            continue
        for slot in ("preferences", "returnPreferences"):
            prefs = leg.get(slot)
            if not isinstance(prefs, dict) or not prefs.get("flightNumber"):
                continue
            carrier = _carrier_from_flight_number(prefs.get("flightNumber"))
            if carrier is None or prefs.get("preferredAirline") == [carrier]:
                continue
            was = prefs.get("preferredAirline")
            prefs["preferredAirline"] = [carrier]
            reconciled.append(
                {
                    "payloadIndex": leg.get("payloadIndex"),
                    "slot": slot,
                    "flightNumber": prefs.get("flightNumber"),
                    "was": was,
                    "now": [carrier],
                }
            )

    if reconciled:
        tl.info(
            step="ENTITY.FLIGHT_OPTIONS.AIRLINE_RECONCILED",
            message="Reset airline to flight-number carrier on pinned leg(s)",
            data={"reconciled": reconciled},
        )


def _resolve_flight_option_iatas(payload: Dict[str, Any], *, tl: TraceLogger) -> None:
    """Fill fromCity/toCity/isInternational/iataConfidence from city names.

    Mutates `payload` in place. The resolver always returns a single IATA for
    matched cities — for multi-airport cities (e.g. "Hyderabad" → HYD) the
    heuristic pick lives inside `resolve_city`. When a city matches no
    airport, the response is marked FAILED so an agent reviews it; no
    message is sent to the traveler.
    """
    payloads = payload.get("payloads") or []
    if not isinstance(payloads, list):
        return

    resolver_failures: List[Dict[str, Any]] = []

    for p in payloads:
        if not isinstance(p, dict):
            continue
        idx = p.get("payloadIndex")
        # Default to India when the LLM didn't extract an explicit country —
        # the agency is India-focused for now, so resolver should not silently
        # match same-named airports abroad (e.g. Hyderabad, PK).
        from_res = resolve_city(p.get("fromCityName"), country_hint=p.get("fromCountry") or "IN")
        to_res = resolve_city(p.get("toCityName"), country_hint=p.get("toCountry") or "IN")

        p["fromCity"] = from_res.iata
        p["toCity"] = to_res.iata
        if from_res.country and to_res.country:
            p["isInternational"] = from_res.country != to_res.country
        p["iataConfidence"] = (
            "high" if from_res.confidence == "high" and to_res.confidence == "high" else "low"
        )

        unresolved_fields: List[str] = []
        notes: List[str] = []
        for endpoint, res in (("fromCity", from_res), ("toCity", to_res)):
            if res.confidence == "unknown":
                unresolved_fields.append(endpoint)
                notes.append(f"{endpoint}={res.city!r} could not be resolved to any airport")
            elif res.confidence == "ambiguous":
                tl.info(
                    step="ENTITY.FLIGHT_OPTIONS.IATA_HEURISTIC_PICK",
                    message="Multiple airports matched; resolver picked one via heuristic",
                    data={
                        "payloadIndex": idx,
                        "endpoint": endpoint,
                        "city": res.city,
                        "picked": res.iata,
                        "alternates": [c.iata for c in res.candidates if c.iata != res.iata],
                    },
                )

        if unresolved_fields:
            resolver_failures.append(
                {
                    "payloadIndex": idx,
                    "fields": unresolved_fields,
                    "notes": notes,
                    "fromCityName": p.get("fromCityName"),
                    "toCityName": p.get("toCityName"),
                }
            )

    if not resolver_failures:
        return

    tl.info(
        step="ENTITY.FLIGHT_OPTIONS.IATA_UNRESOLVED",
        message=f"IATA resolution failed for {len(resolver_failures)} payload(s)",
        data={
            "failures": [
                {
                    "payloadIndex": f["payloadIndex"],
                    "fields": f["fields"],
                    "notes": f["notes"],
                }
                for f in resolver_failures
            ]
        },
    )

    existing_missing = payload.get("missingFields") or []
    if not isinstance(existing_missing, list):
        existing_missing = []
    by_index: Dict[Any, Dict[str, Any]] = {
        m.get("payloadIndex"): m for m in existing_missing if isinstance(m, dict)
    }
    for f in resolver_failures:
        entry = by_index.setdefault(f["payloadIndex"], {"payloadIndex": f["payloadIndex"], "fields": []})
        for field_name in f["fields"]:
            if field_name not in entry["fields"]:
                entry["fields"].append(field_name)
    payload["missingFields"] = list(by_index.values())

    payload["result"] = "FAILED"
    payload["message"] = (
        f"Missing required entities in {len(payload['missingFields'])} payload(s). "
        "Cannot call Flight Search API."
    )
    payload["agentNotes"] = _build_resolver_agent_notes(resolver_failures)
    # Escalate to agent directly, so no userMessage is sent
    # payload["userMessage"] is intentionally left unset


def _consolidate_exact_mirror_roundtrip(
    payload: Dict[str, Any], *, tl: TraceLogger
) -> None:
    """Fold an exact two-leg mirror (A→B then B→A) into one roundTrip payload.

    The small extractor model is unreliable at recognising an *unframed* same-route
    round trip — e.g. a rates table that lists "Hyd-Blr" then "Blr-Hyd" with no
    "return"/"round trip" wording — and tends to emit two separate oneWay legs.
    When the two legs resolve to an exact city mirror with matching passenger
    counts and a non-descending date pair, consolidate them deterministically:
    the outbound stays in ``preferences``; the return leg's filters move into
    ``returnPreferences`` (only when they differ). Runs after IATA resolution so
    the mirror is compared on resolved codes, not free-text city names.
    """
    if (payload.get("result") or "").upper() != "SUCCESS":
        return
    if payload.get("missingFields"):
        return
    payloads = payload.get("payloads")
    if not isinstance(payloads, list) or len(payloads) != 2:
        return

    out, ret = payloads[0], payloads[1]
    if not (isinstance(out, dict) and isinstance(ret, dict)):
        return
    if out.get("tripType") != "oneWay" or ret.get("tripType") != "oneWay":
        return

    # Exact city mirror on resolved IATA codes (set by _resolve_flight_option_iatas).
    o_from, o_to = out.get("fromCity"), out.get("toCity")
    r_from, r_to = ret.get("fromCity"), ret.get("toCity")
    if not (o_from and o_to and r_from and r_to):
        return
    if not (o_from == r_to and o_to == r_from):
        return

    # Same passenger count on both legs — differing counts stay separate oneWays.
    if any(out.get(f) != ret.get(f) for f in ("noOfAdults", "noOfChildren", "noOfInfant")):
        return

    # Dates must form a valid outbound→return order (ISO strings sort lexically).
    dep, arr = out.get("depDate"), ret.get("depDate")
    if not dep or not arr or arr < dep:
        return

    out["tripType"] = "roundTrip"
    out["arrDate"] = arr
    ret_prefs = ret.get("preferences")
    if ret_prefs and ret_prefs != out.get("preferences"):
        out["returnPreferences"] = ret_prefs
    out["payloadIndex"] = 1
    payload["payloads"] = [out]
    payload["totalPayloads"] = 1

    tl.info(
        step="ENTITY.FLIGHT_OPTIONS.MIRROR_CONSOLIDATED",
        message="Folded exact two-leg mirror into a single roundTrip payload",
        data={"route": f"{o_from}->{o_to}->{r_to}", "depDate": dep, "arrDate": arr},
    )


def _consolidate_forward_chain(payload: Dict[str, Any], *, tl: TraceLogger) -> None:
    """Fold a connecting itinerary (A→B, B→C, …) into one A→C oneWay payload.

    Backstop for the CONNECTING-ITINERARY prompt rule. A pasted options/itinerary
    table whose rows chain through a connection (e.g. HYD→DEL then DEL→PGH, same
    date, one "Option") looks structurally identical to a genuine multi-city
    request, so the model — following the "one payload per leg" rule — can emit
    the intermediate stop as its own search. When EVERY payload forms a single
    contiguous forward chain on ONE date with matching passenger counts and the
    chain does NOT return to the origin (that's a round trip — handled by
    :func:`_consolidate_exact_mirror_roundtrip`), the legs are connections of one
    journey: collapse to a single oneWay from the first origin to the last
    destination. Runs on resolved IATA codes, so chaining is compared on codes.

    Conservative by design: a single broken link, a differing date, a differing
    passenger count, or a return-to-origin leaves the model's payloads untouched
    — so a true multi-city request (legs on different dates) and a manifest of
    separate routes are never collapsed.
    """
    if (payload.get("result") or "").upper() != "SUCCESS":
        return
    if payload.get("missingFields"):
        return
    payloads = payload.get("payloads")
    if not isinstance(payloads, list) or len(payloads) < 2:
        return
    if not all(isinstance(p, dict) and p.get("tripType") == "oneWay" for p in payloads):
        return

    first, last = payloads[0], payloads[-1]
    # Every consecutive pair must chain on resolved codes, share the date, and
    # carry the same passenger counts.
    pax_fields = ("noOfAdults", "noOfChildren", "noOfInfant")
    dep_date = first.get("depDate")
    if not dep_date:
        return
    for a, b in zip(payloads, payloads[1:]):
        a_to, b_from = a.get("toCity"), b.get("fromCity")
        if not (a_to and b_from and a_to == b_from):
            return
        if a.get("depDate") != dep_date or b.get("depDate") != dep_date:
            return
        if any(a.get(f) != b.get(f) for f in pax_fields):
            return

    # Return-to-origin is a round trip, not a forward connection — leave it.
    if first.get("fromCity") and first.get("fromCity") == last.get("toCity"):
        return

    collapsed = dict(first)
    for f in ("toCityName", "toCity", "toCountry"):
        collapsed[f] = last.get(f)
    # A single leg's flight number can't pin the whole connecting journey.
    prefs = collapsed.get("preferences")
    if isinstance(prefs, dict) and prefs.get("flightNumber"):
        prefs = dict(prefs)
        prefs["flightNumber"] = None
        collapsed["preferences"] = prefs
    collapsed["payloadIndex"] = 1

    route = " -> ".join(
        str(p.get("fromCity") or "?") for p in payloads
    ) + f" -> {last.get('toCity') or '?'}"
    payload["payloads"] = [collapsed]
    payload["totalPayloads"] = 1

    tl.info(
        step="ENTITY.FLIGHT_OPTIONS.FORWARD_CHAIN_CONSOLIDATED",
        message="Folded a connecting itinerary into a single oneWay payload",
        data={
            "route": route,
            "collapsed_to": f"{collapsed.get('fromCity')}->{collapsed.get('toCity')}",
            "depDate": dep_date,
        },
    )


def _reference_today() -> date:
    """Today's date as the LLM was told it (``reference_date_today`` →
    "YYYY-MM-DD (Weekday)"). Using the same source the prompt uses keeps date
    validation aligned with the model's frame and lets the prompt-eval harness
    pin it deterministically."""
    return datetime.strptime(reference_date_today().split()[0], "%Y-%m-%d").date()


def _date_is_past(raw: Any, today: date) -> bool:
    """True when an ISO ``YYYY-MM-DD`` date string falls strictly before today.
    Absent/unparseable dates return False (the normal flow handles those)."""
    if not isinstance(raw, str) or not raw.strip():
        return False
    try:
        return datetime.strptime(raw.strip(), "%Y-%m-%d").date() < today
    except ValueError:
        return False


# ── Numeric-date day-first normalisation ─────────────────────────────────────
# The extractor LLM (nova-2-lite) is unreliable at disambiguating slash/dash/dot
# numeric dates: "06/07" comes back as 06-Jul OR 07-Jun on different runs, and a
# day-first instruction in the prompt is not reliably honoured. Rather than try
# to reverse-engineer the model's guess from its ISO output (impossible — both
# orderings are valid calendar dates), we resolve the ambiguity deterministically
# in the SOURCE email before the model sees it: a numeric token is rewritten to a
# spelled-out, unambiguous date ("06/07" -> "06 July 2026"), so the model only
# has to copy it. Day-first (DD/MM) is the default for this India-based agency; a
# component > 12 cannot be a month and fixes the ordering for the WHOLE email; if
# two tokens demand opposite orderings we leave the text untouched and let the
# downstream escalation handle the conflict.
#
# SCOPE — deliberately narrow; anything outside it passes through to the LLM
# unchanged (we never risk corrupting a value we can't classify deterministically):
#   • Only "/", ".", "-"-separated 1-2 digit tokens are considered. Colon times
#     ("08:05"), bare separator-less numbers ("0805", "805", "2506", "25062026"),
#     and natural-language times ("around 8", "eight oh five") never match and are
#     left for the model — compact separator-less DATES are therefore out of scope.
#   • The dot separator is shared with 24-hour clock times, so a year-less dot
#     token whose day is <= 23 ("12.06") is indistinguishable from a time ("12:06")
#     by the token alone and is resolved toward TIME (left untouched). Slash/dash
#     equivalents ("12/06", "12-06") still normalise. This bias is intentional:
#     silently turning a real time into a wrong date is far worse than leaving a
#     date for the model — it is the bug guarded by trace 20260625T0422, where
#     "AI at 15.05" had been rewritten to "15 May 2026". See _is_clock_time.

_MONTH_NAMES = (
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
)

# A numeric date token: two 1-2 digit components with a shared / . - separator,
# plus an optional year using the same separator. Lookbehind/ahead reject tokens
# glued to other digits or separators (e.g. the "06-07" inside an ISO
# "2026-06-07", or a version string), so we only touch standalone dates.
# Colon-separated times ("18:35") use ":" and never match, but dot-separated
# clock times ("7.15am", "14.45") collide with the dot date-separator — see
# _is_clock_time, which discards them before they vote on the ordering.
_NUMERIC_DATE_RE = re.compile(
    r"(?<![\d/.\-])(\d{1,2})([/.\-])(\d{1,2})(?:\2(\d{2,4}))?(?![\d])"
)

# A clock-time word immediately trailing a token positively marks it as a time,
# not a date: a meridiem ("7.15am", "11.30 pm", "a.m.") or a 24-hour marker
# ("0815 hrs", "9.05 hours"). Optional leading space; the negative lookahead
# stops a short marker from matching a longer word ("ample", "hrsomething").
_TIME_SUFFIX_RE = re.compile(r"\s*(?:[ap]\.?m\.?|hours|hrs?)(?![a-z])", re.IGNORECASE)


def _is_clock_time(m: "re.Match[str]", text: str) -> bool:
    """True when a matched numeric token is a clock time, not a date.

    A time must never be rewritten as a date, nor cast a vote on the email's
    DD/MM-vs-MM/DD ordering (a stray "7.15am" forcing month-first is the bug
    this guards). Two signals:

      1. A trailing clock-time word — meridiem (am/pm) or 24h marker (hrs/hours),
         any separator. Catches "7.15am", "8.15 am", "0815 hrs", "9.05 hours".
      2. A '.' separator with NO year component, reading as a valid 24-hour clock
         (first 0-23, second 0-59). In these emails dates use '/' or '-' (or
         carry an explicit year — "15.05.26"), so a year-less dot token is a
         clock time: "08.05" = 08:05, "05.12" = 05:12, "15.05" = 15:05, "22.10"
         = 22:10, "17.25" = 17:25. The ONLY year-less dot token that stays a
         date is one whose first component exceeds 23 — a day that can never be
         an hour ("28.04" -> 28 April). '/' and '-' are date-only separators
         here, so a token using them is never a time (a >12 component there is
         legitimate MM/DD evidence, e.g. "04/28").
    """
    if _TIME_SUFFIX_RE.match(text, m.end()):
        return True
    if m.group(2) != "." or m.group(4) is not None:
        return False
    hour, minute = int(m.group(1)), int(m.group(3))
    return hour <= 23 and minute <= 59


def _normalize_year(raw: Optional[str], ref_year: int) -> int:
    if raw is None:
        return ref_year
    val = int(raw)
    return 2000 + val if val < 100 else val


def _normalize_numeric_dates(text: str, ref_year: int) -> str:
    """Rewrite ambiguous numeric date tokens in one email to spelled-out dates.

    Returns the text unchanged when there are no numeric tokens, or when two
    tokens demand opposite orderings (an unresolvable conflict left for agent
    escalation). Tokens that don't form a valid calendar date under the chosen
    ordering are left as-is."""
    matches = list(_NUMERIC_DATE_RE.finditer(text))
    if not matches:
        return text

    # First pass: keep only tokens that can be a date, and learn whether any
    # token forces an ordering (a component > 12 cannot be a month).
    usable: List[Any] = []
    forces_ddmm = forces_mmdd = False
    for m in matches:
        if _is_clock_time(m, text):
            continue  # a clock time, not a date — must not vote or be rewritten
        a, b = int(m.group(1)), int(m.group(3))
        if a > 12 and b > 12:
            continue  # neither ordering yields a valid month — not a date
        usable.append(m)
        if a > 12:
            forces_ddmm = True  # first component must be the day
        elif b > 12:
            forces_mmdd = True  # second component must be the day

    if not usable:
        return text
    if forces_ddmm and forces_mmdd:
        return text  # opposite orderings in one email — leave for escalation

    order_ddmm = not (forces_mmdd and not forces_ddmm)  # day-first by default

    # Rewrite right-to-left so earlier match offsets stay valid.
    out = text
    for m in reversed(usable):
        a, b = int(m.group(1)), int(m.group(3))
        day, month = (a, b) if order_ddmm else (b, a)
        year = _normalize_year(m.group(4), ref_year)
        try:
            datetime(year, month, day)
        except ValueError:
            continue  # invalid under the chosen ordering — leave the token
        replacement = f"{day} {_MONTH_NAMES[month - 1]} {year}"
        out = out[: m.start()] + replacement + out[m.end():]
    return out


def _normalize_numeric_dates_in_messages(
    messages: List[Dict[str, Any]], ref_year: int
) -> tuple[List[Dict[str, Any]], bool]:
    """Return a copy of ``messages`` with numeric date tokens in every ``user``
    turn rewritten to unambiguous spelled-out dates, plus whether anything
    changed. Assistant/system turns and non-text blocks pass through untouched;
    original message dicts are never mutated."""
    out: List[Dict[str, Any]] = []
    changed = False
    for m in messages:
        if m.get("role") != "user":
            out.append(m)
            continue
        new_content: List[Any] = []
        turn_changed = False
        for block in m.get("content") or []:
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                rewritten = _normalize_numeric_dates(block["text"], ref_year)
                if rewritten != block["text"]:
                    turn_changed = True
                    new_content.append({**block, "text": rewritten})
                    continue
            new_content.append(block)
        if turn_changed:
            changed = True
            out.append({**m, "content": new_content})
        else:
            out.append(m)
    return out, changed


def _leg_route_text(p: Dict[str, Any], leg: str) -> str:
    """Plain `From → To` for a payload leg ("outbound" keeps the route,
    "return" reverses it)."""
    frm = p.get("fromCityName") or p.get("fromCity") or "?"
    to = p.get("toCityName") or p.get("toCity") or "?"
    if leg == "return":
        frm, to = to, frm
    return f"{frm} → {to}"


def _flag_past_date_errors(payload: Dict[str, Any], *, tl: TraceLogger) -> None:
    """Annotate the extraction with any past travel dates, deterministically.

    The LLM only extracts dates; we compare them to today here (after extraction,
    never in the prompt). For each payload we set ``pastDateLegs`` (the legs whose
    date has already passed — used by the sender to skip the search and render a
    revise-date notice), and we collect a top-level ``dateErrors`` array of
    plain-English messages. ``dateErrors`` is persisted with the agent turn so a
    follow-up reply that supplies a new date has the context to map it to the
    right leg (see the FLIGHT_OPTIONS prompt, Section 6). Both fields are always
    (re)written so a value echoed from a prior turn never survives stale.
    """
    payloads = payload.get("payloads")
    if not isinstance(payloads, list):
        return

    today = _reference_today()
    errors: List[Dict[str, Any]] = []
    for p in payloads:
        if not isinstance(p, dict):
            continue
        legs_past: List[str] = []
        if _date_is_past(p.get("depDate"), today):
            legs_past.append("outbound")
        if (
            p.get("tripType") == "roundTrip"
            and p.get("arrDate")
            and _date_is_past(p.get("arrDate"), today)
        ):
            legs_past.append("return")
        p["pastDateLegs"] = legs_past
        for leg in legs_past:
            rejected = p.get("depDate") if leg == "outbound" else p.get("arrDate")
            route = _leg_route_text(p, leg)
            errors.append({
                "payloadIndex": p.get("payloadIndex"),
                "leg": leg,
                "rejectedDate": rejected,
                "route": route,
                "message": (
                    f"The {leg} travel date {rejected} for {route} has already "
                    f"passed. Reply with a revised {leg} travel date so we can "
                    "fetch options for this leg."
                ),
            })

    payload["dateErrors"] = errors
    if errors:
        tl.info(
            step="ENTITY.FLIGHT_OPTIONS.PAST_DATE",
            message=f"Flagged {len(errors)} past travel date(s)",
            data={"dateErrors": errors},
        )


def _build_resolver_agent_notes(failures: List[Dict[str, Any]]) -> str:
    """Compose a structured agent-facing note for unresolved/ambiguous cities."""
    lines: List[str] = []
    for f in failures:
        lines.append(f"Payload {f['payloadIndex']}: fields={f['fields']}")
        for note in f["notes"]:
            lines.append(f"  - {note}")
        lines.append(
            f"  raw: fromCityName={f.get('fromCityName')!r}, toCityName={f.get('toCityName')!r}"
        )
    lines.append("Suggested action: confirm city/airport with traveler or pick from candidates.")
    return "\n".join(lines)



def _project_assistant_for_intent(
    messages: List[Dict[str, Any]], intent: str
) -> List[Dict[str, Any]]:
    """Rewrite each assistant turn to expose only the prior extraction payload
    for ``intent``, in the same shape the extractor is expected to output.

    Why: assistant turns persisted by the conversation cache carry our storage
    wrapper ``{"classification": {...}, "extraction": {"entities": {INTENT: payload}}}``.
    The extractor LLM, asked to output a payload following its system-prompt
    schema, sees that wrapper in history and imitates it — producing a nested
    ``{classification, extraction}`` object as its "payload" instead of the
    flat schema the prompt asks for. Projecting the assistant turn down to
    just the relevant intent's prior payload eliminates that imitation: the
    model now sees an in-context example matching the expected output shape.

    Falls through for:
    - assistant turns that aren't valid JSON (e.g. Zoho-fallback HTML),
    - turns whose JSON doesn't contain this intent (left as a short
      placeholder so the alternation stays clean).
    """
    out: List[Dict[str, Any]] = []
    for m in messages:
        if m.get("role") != "assistant":
            out.append(m)
            continue
        text = "".join(
            block.get("text", "")
            for block in (m.get("content") or [])
            if isinstance(block, dict) and "text" in block
        )
        if not text.strip():
            out.append(m)
            continue
        try:
            data = json.loads(text)
        except (json.JSONDecodeError, TypeError):
            out.append(m)
            continue

        entities = _entities_from_agent_content(data)
        if entities is None or intent not in entities:
            out.append({
                "role": "assistant",
                "content": [{"text": f"(no prior {intent} extraction in this turn)"}],
            })
            continue

        payload = _unwrap_intent_payload(entities[intent], intent)
        payload = _scrub_system_filled_for_history(payload, intent)
        out.append({
            "role": "assistant",
            "content": [{"text": json.dumps(payload, ensure_ascii=False)}],
        })
    return out


# Fields the FLIGHT_OPTIONS prompt declares SYSTEM-FILLED — populated by the
# resolver after extraction. They must appear as null in assistant history so
# the LLM doesn't see them as resolvable state on a follow-up turn and then
# flag them in missingFields when it can't reproduce the values itself.
_FLIGHT_OPTIONS_SYSTEM_FILLED_FIELDS = (
    "fromCity",
    "toCity",
    "isInternational",
    "iataConfidence",
    # Internal render flag; the customer-facing context lives in the top-level
    # `dateErrors` array, which stays visible to the extractor on follow-ups.
    "pastDateLegs",
)


def _scrub_system_filled_for_history(payload: Any, intent: str) -> Any:
    if intent != "FLIGHT_OPTIONS" or not isinstance(payload, dict):
        return payload
    entries = payload.get("payloads")
    if not isinstance(entries, list):
        return payload
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        for field in _FLIGHT_OPTIONS_SYSTEM_FILLED_FIELDS:
            if field in entry:
                entry[field] = None
    return payload


def _entities_from_agent_content(data: Any) -> Optional[Dict[str, Any]]:
    """Extract the ``entities`` map from an agent-turn JSON blob. Accepts both
    the persisted shape (``{"classification": ..., "extraction": {"entities": ...}}``)
    and the user's example shape (``{"intents": ..., "entities": ...}``)."""
    if not isinstance(data, dict):
        return None
    extraction = data.get("extraction")
    if isinstance(extraction, dict):
        entities = extraction.get("entities")
        if isinstance(entities, dict):
            return entities
    entities = data.get("entities")
    if isinstance(entities, dict):
        return entities
    return None


def _unwrap_intent_payload(payload: Any, intent: str, _depth: int = 0) -> Any:
    """Defensively unwrap a payload that may itself be our storage wrapper.

    Before the assistant-turn projection landed, the extractor LLM imitated
    our ``{"classification": ..., "extraction": ...}`` wrapper as its
    response, producing intent payloads that nested another wrapper inside.
    Items written during that window remain in DynamoDB until their TTL
    expires; this helper drills past those nested wrappers to recover the
    flat intent payload the next extractor call should see in context.
    """
    if _depth >= 8 or not isinstance(payload, dict):
        return payload
    if "classification" in payload and "extraction" in payload:
        inner = _entities_from_agent_content(payload)
        if inner is not None and intent in inner:
            return _unwrap_intent_payload(inner[intent], intent, _depth + 1)
    return payload


_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


def _parse_json_object(text: str, *, tl: TraceLogger, intent: str) -> Dict[str, Any]:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = _FENCE_RE.sub("", cleaned).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start == -1 or end == -1 or end <= start:
            tl.error(
                step=f"ENTITY.{intent}.PARSE",
                message="Failed to parse model response as JSON object",
                data={"intent": intent, "raw": text},
            )
            raise
        try:
            return json.loads(cleaned[start : end + 1])
        except json.JSONDecodeError:
            tl.error(
                step=f"ENTITY.{intent}.PARSE",
                message="Failed to parse model response as JSON object",
                data={"intent": intent, "raw": text},
            )
            raise
