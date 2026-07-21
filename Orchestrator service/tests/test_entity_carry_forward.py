"""Offline unit tests for the cross-turn carry-forward backstop.

These exercise ``_carry_forward_from_prior`` directly — no Bedrock — with a
hand-built ``prior`` payload (what the previous turn captured) and a ``current``
payload that mimics *what nova-2-lite actually emits* for a given follow-up
reply. The scenarios are framed by how a traveler typically replies after being
asked for missing details, not by the prompt's trigger vocabulary:

  - Group A: customer supplies the missing piece  -> everything else must restore
  - Group B: customer changes a given value        -> current wins, no revert
  - Group C: customer clears/relaxes a filter      -> prior value NOT resurrected
  - Group D: backstop must be a no-op
"""
from __future__ import annotations

import copy
import json

from app.services.logging import TraceLogger
from app.services.pipeline import entity_extractor as ee
from app.services.pipeline.entity_extractor import extract_entities
from app.services.pipeline.intent.models import IntentClassification, IntentResult

_DEFAULT_PREFS = dict(ee._PREFERENCES_DEFAULTS)


def _tl() -> TraceLogger:
    return TraceLogger(environment="local")


def _leg(**overrides):
    base = {
        "payloadIndex": 1,
        "tripType": "oneWay",
        "fromCity": None,
        "fromCityName": None,
        "fromCountry": None,
        "toCity": None,
        "toCityName": None,
        "toCountry": None,
        "depDate": None,
        "arrDate": None,
        "preferences": dict(_DEFAULT_PREFS),
        "returnPreferences": None,
        "fareClass": "Economy",
        "isInternational": None,
        "noOfAdults": 1,
        "noOfChildren": 0,
        "noOfInfant": 0,
        "iataConfidence": None,
    }
    base.update(overrides)
    return base


def _payload(*legs, result="FAILED", missing=None):
    return {
        "totalPayloads": len(legs),
        "payloads": list(legs),
        "missingFields": missing if missing is not None else [],
        "result": result,
        "message": "",
        "userMessage": None,
        "agentNotes": None,
    }


def _prefs(**overrides):
    p = dict(_DEFAULT_PREFS)
    p.update(overrides)
    return p


def _merge(current, prior, text):
    ee._carry_forward_from_prior(current, prior, text, tl=_tl())
    return current["payloads"][0]


# ── Group A: customer supplies the missing piece ─────────────────────────────


def test_route_only_terse_restores_dates_triptype_prefs():
    # TC048 #2: bot asked for cities; the reply is just the route. The model
    # re-extracts a bare oneWay and drops dates / roundTrip / Indigo.
    prior = _payload(
        _leg(
            tripType="roundTrip",
            depDate="2026-06-24",
            arrDate="2026-06-27",
            preferences=_prefs(preferredAirline=["Indigo"]),
            returnPreferences=_prefs(timeFrom="13:00"),
        ),
        missing=[{"payloadIndex": 1, "fields": ["fromCityName", "toCityName"]}],
    )
    current = _payload(
        _leg(fromCityName="hyd", toCityName="thirupathi"),
        missing=[{"payloadIndex": 1, "fields": ["depDate"]}],
    )

    leg = _merge(current, prior, "hyd to thirupathi")

    assert leg["depDate"] == "2026-06-24"
    assert leg["arrDate"] == "2026-06-27"
    assert leg["tripType"] == "roundTrip"
    assert leg["preferences"]["preferredAirline"] == ["Indigo"]
    assert leg["returnPreferences"] is not None
    assert leg["returnPreferences"]["timeFrom"] == "13:00"
    assert current["result"] == "SUCCESS"
    assert current["missingFields"] == []


def test_route_only_prose_restores_dates():
    prior = _payload(_leg(tripType="roundTrip", depDate="2026-06-24", arrDate="2026-06-27"))
    current = _payload(_leg(fromCityName="Hyderabad", toCityName="Tirupati"))

    leg = _merge(current, prior, "We'll be flying from Hyderabad to Tirupati.")

    assert leg["depDate"] == "2026-06-24"
    assert leg["arrDate"] == "2026-06-27"
    assert leg["tripType"] == "roundTrip"
    assert current["result"] == "SUCCESS"


def test_route_as_codes_restores_dates():
    prior = _payload(_leg(depDate="2026-06-24"))
    current = _payload(_leg(fromCityName="HYD", toCityName="TIR"))

    leg = _merge(current, prior, "HYD-TIR")

    assert leg["depDate"] == "2026-06-24"
    assert current["result"] == "SUCCESS"


def test_date_only_restores_route_and_prefs():
    # Bot asked for the date; the reply is just the date. Model keeps the date
    # but drops the route + Indigo it had captured.
    prior = _payload(
        _leg(
            fromCityName="Hyderabad",
            toCityName="Tirupati",
            preferences=_prefs(preferredAirline=["Indigo"]),
        )
    )
    current = _payload(_leg(depDate="2026-06-24"))

    leg = _merge(current, prior, "24th June")

    assert leg["fromCityName"] == "Hyderabad"
    assert leg["toCityName"] == "Tirupati"
    assert leg["depDate"] == "2026-06-24"
    assert leg["preferences"]["preferredAirline"] == ["Indigo"]
    # Cities were restored → SYSTEM-FILLED fields nulled for the resolver re-run.
    assert leg["fromCity"] is None and leg["toCity"] is None
    assert current["result"] == "SUCCESS"


def test_date_only_numeric_restores_route():
    prior = _payload(_leg(fromCityName="Hyderabad", toCityName="Tirupati"))
    current = _payload(_leg(depDate="2026-06-24"))

    leg = _merge(current, prior, "24/06/2026")

    assert leg["fromCityName"] == "Hyderabad"
    assert leg["depDate"] == "2026-06-24"
    assert current["result"] == "SUCCESS"


def test_both_supplied_still_carries_prior_prefs():
    prior = _payload(_leg(preferences=_prefs(preferredAirline=["Indigo"])))
    current = _payload(
        _leg(fromCityName="Hyderabad", toCityName="Tirupati", depDate="2026-06-24"),
        result="SUCCESS",
    )

    leg = _merge(current, prior, "Hyderabad to Tirupati on 24 June")

    assert leg["preferences"]["preferredAirline"] == ["Indigo"]
    assert current["result"] == "SUCCESS"


def test_reply_drops_pax_and_fareclass_restored():
    prior = _payload(
        _leg(
            fromCityName="Hyderabad",
            toCityName="Tirupati",
            depDate="2026-06-24",
            noOfAdults=2,
            fareClass="Business",
        )
    )
    # Model kept the route/date but reset pax + cabin to defaults.
    current = _payload(
        _leg(fromCityName="Hyderabad", toCityName="Tirupati", depDate="2026-06-24"),
        result="SUCCESS",
    )

    leg = _merge(current, prior, "hyd to thirupathi")

    assert leg["noOfAdults"] == 2
    assert leg["fareClass"] == "Business"


# ── Group B: customer changes a given value (current wins) ───────────────────


def test_change_date_not_reverted():
    prior = _payload(_leg(fromCityName="Hyderabad", toCityName="Tirupati", depDate="2026-06-24"))
    current = _payload(
        _leg(fromCityName="Hyderabad", toCityName="Tirupati", depDate="2026-06-25"),
        result="SUCCESS",
    )

    leg = _merge(current, prior, "actually make it the 25th")

    assert leg["depDate"] == "2026-06-25"


def test_add_return_kept():
    prior = _payload(_leg(fromCityName="Hyderabad", toCityName="Tirupati", depDate="2026-06-24"))
    current = _payload(
        _leg(
            fromCityName="Hyderabad",
            toCityName="Tirupati",
            depDate="2026-06-24",
            tripType="roundTrip",
            arrDate="2026-06-27",
        ),
        result="SUCCESS",
    )

    leg = _merge(current, prior, "and returning on the 27th")

    assert leg["tripType"] == "roundTrip"
    assert leg["arrDate"] == "2026-06-27"


def test_set_airline_not_overwritten():
    prior = _payload(_leg(fromCityName="Hyderabad", toCityName="Tirupati", depDate="2026-06-24"))
    current = _payload(
        _leg(
            fromCityName="Hyderabad",
            toCityName="Tirupati",
            depDate="2026-06-24",
            preferences=_prefs(preferredAirline=["Indigo"]),
        ),
        result="SUCCESS",
    )

    leg = _merge(current, prior, "only Indigo please")

    assert leg["preferences"]["preferredAirline"] == ["Indigo"]


def test_change_pax_kept():
    prior = _payload(_leg(fromCityName="Hyderabad", toCityName="Tirupati", depDate="2026-06-24"))
    current = _payload(
        _leg(fromCityName="Hyderabad", toCityName="Tirupati", depDate="2026-06-24", noOfAdults=3),
        result="SUCCESS",
    )

    leg = _merge(current, prior, "make it 3 adults")

    assert leg["noOfAdults"] == 3


# ── Group C: customer clears/relaxes (prior value NOT resurrected) ───────────


def test_drop_return_not_reverted():
    prior = _payload(
        _leg(
            fromCityName="Hyderabad",
            toCityName="Tirupati",
            depDate="2026-06-24",
            tripType="roundTrip",
            arrDate="2026-06-27",
        )
    )
    current = _payload(
        _leg(fromCityName="Hyderabad", toCityName="Tirupati", depDate="2026-06-24"),
        result="SUCCESS",
    )

    leg = _merge(current, prior, "make it one-way")

    assert leg["tripType"] == "oneWay"
    assert leg["arrDate"] is None


def test_clear_airline_not_reverted():
    prior = _payload(
        _leg(
            fromCityName="Hyderabad",
            toCityName="Tirupati",
            depDate="2026-06-24",
            preferences=_prefs(preferredAirline=["Indigo"]),
        )
    )
    current = _payload(
        _leg(fromCityName="Hyderabad", toCityName="Tirupati", depDate="2026-06-24"),
        result="SUCCESS",
    )

    leg = _merge(current, prior, "any airline is fine")

    assert leg["preferences"]["preferredAirline"] is None


def test_reset_all_filters_not_reverted():
    prior = _payload(
        _leg(
            fromCityName="Hyderabad",
            toCityName="Tirupati",
            depDate="2026-06-24",
            preferences=_prefs(preferredAirline=["Indigo"], timeFrom="06:00", timeTill="11:59"),
        )
    )
    current = _payload(
        _leg(fromCityName="Hyderabad", toCityName="Tirupati", depDate="2026-06-24"),
        result="SUCCESS",
    )

    leg = _merge(current, prior, "just send me all flights")

    assert leg["preferences"]["preferredAirline"] is None
    assert leg["preferences"]["timeFrom"] == "00:00"


def test_prior_success_edit_does_not_revert_cleared_prefs():
    # Regression for the live followup-reset-all-flights eval: the prior booking
    # SUCCEEDED, the customer's edit cleared the filters, and the model emitted
    # default prefs. The phrasing ("all available flight options") is NOT in the
    # trigger list — but because the prior turn succeeded (not a clarification
    # ask) the backstop must NOT restore the prior Indigo/flight-number filters.
    prior = _payload(
        _leg(
            fromCityName="Hyderabad",
            toCityName="Bangalore",
            depDate="2026-06-26",
            preferences=_prefs(preferredAirline=["Indigo"], flightNumber="6E413"),
        ),
        result="SUCCESS",
    )
    current = _payload(
        _leg(fromCityName="Hyderabad", toCityName="Bangalore", depDate="2026-06-26"),
        result="SUCCESS",
    )

    leg = _merge(current, prior, "Can you send me all available flight options?")

    assert leg["preferences"]["preferredAirline"] is None
    assert leg["preferences"]["flightNumber"] is None


# ── Group D: backstop is a no-op ─────────────────────────────────────────────


def test_no_prior_payload_when_history_has_no_assistant_turn():
    messages = [{"role": "user", "content": [{"text": "hyd to tirupati"}]}]
    assert ee._latest_prior_payload(messages, "FLIGHT_OPTIONS") is None


def test_latest_prior_payload_reads_storage_wrapper():
    wrapper = (
        '{"classification":{"results":[{"intent":"FLIGHT_OPTIONS"}]},'
        '"extraction":{"entities":{"FLIGHT_OPTIONS":'
        '{"payloads":[{"payloadIndex":1,"depDate":"2026-06-24"}],"result":"FAILED"}}}}'
    )
    messages = [
        {"role": "user", "content": [{"text": "first email"}]},
        {"role": "assistant", "content": [{"text": wrapper}]},
        {"role": "user", "content": [{"text": "hyd to tirupati"}]},
    ]
    prior = ee._latest_prior_payload(messages, "FLIGHT_OPTIONS")
    assert prior is not None
    assert prior["payloads"][0]["depDate"] == "2026-06-24"


def test_multipayload_is_noop():
    prior = _payload(
        _leg(fromCityName="Hyderabad", toCityName="Tirupati", depDate="2026-06-24"),
        _leg(payloadIndex=2, fromCityName="Hyderabad", toCityName="Delhi", depDate="2026-06-25"),
    )
    current = _payload(_leg(fromCityName="hyd", toCityName="thirupathi"))
    before = copy.deepcopy(current)

    ee._carry_forward_from_prior(current, prior, "hyd to thirupathi", tl=_tl())

    assert current == before


def test_model_behaved_no_spurious_changes():
    # The model carried everything forward itself — backstop must touch nothing.
    full = _leg(
        fromCityName="Hyderabad",
        toCityName="Tirupati",
        depDate="2026-06-24",
        tripType="roundTrip",
        arrDate="2026-06-27",
        preferences=_prefs(preferredAirline=["Indigo"]),
    )
    prior = _payload(copy.deepcopy(full), result="SUCCESS")
    current = _payload(copy.deepcopy(full), result="SUCCESS")
    before = copy.deepcopy(current)

    ee._carry_forward_from_prior(current, prior, "thanks", tl=_tl())

    assert current == before


# ── Re-validation edge cases ─────────────────────────────────────────────────


def test_partial_supply_leaves_payload_failed():
    # Prior never had a destination; the reply supplies only the date. After
    # merge the route origin is restored but the destination is still missing,
    # so the payload must stay FAILED with the right missing field.
    prior = _payload(_leg(fromCityName="Hyderabad"))
    current = _payload(_leg(depDate="2026-06-24"))

    leg = _merge(current, prior, "24th June")

    assert leg["fromCityName"] == "Hyderabad"
    assert leg["depDate"] == "2026-06-24"
    assert current["result"] == "FAILED"
    assert current["missingFields"] == [{"payloadIndex": 1, "fields": ["toCityName"]}]


def test_change_date_with_dropped_route_restores_route():
    # Combined: the reply changes the date AND the model also drops the route it
    # had. The new date wins; the route is restored from the prior turn.
    prior = _payload(
        _leg(
            fromCityName="Hyderabad",
            toCityName="Tirupati",
            depDate="2026-06-24",
            preferences=_prefs(preferredAirline=["Indigo"]),
        )
    )
    current = _payload(_leg(depDate="2026-06-25"))

    leg = _merge(current, prior, "actually change it to the 25th")

    assert leg["fromCityName"] == "Hyderabad"
    assert leg["toCityName"] == "Tirupati"
    assert leg["depDate"] == "2026-06-25"
    assert leg["preferences"]["preferredAirline"] == ["Indigo"]
    assert current["result"] == "SUCCESS"


# ── Full-pipeline integration (Bedrock mocked, REAL resolver) ────────────────


def _wrapper(payload_obj) -> str:
    """The persisted storage-wrapper shape an assistant turn carries in history."""
    return json.dumps(
        {
            "classification": {"results": [{"intent": "FLIGHT_OPTIONS", "tags": ["OPTIONS"]}]},
            "extraction": {"entities": {"FLIGHT_OPTIONS": payload_obj}},
        }
    )


async def test_extract_entities_followup_full_pipeline(monkeypatch):
    """End-to-end through `extract_entities`: feeds the exact buggy turn-2 model
    output (bare oneWay, dates/Indigo dropped) plus the prior turn in history,
    with Bedrock mocked but the REAL airport resolver running. Asserts the
    backstop + reconcile + resolver chain yields a complete SUCCESS payload —
    the gap the isolated merge tests cannot cover."""
    monkeypatch.setattr(ee, "reference_date_today", lambda: "2026-06-22 (Monday)")

    prior_payload = _payload(
        _leg(
            tripType="roundTrip",
            depDate="2026-06-24",
            arrDate="2026-06-27",
            preferences=_prefs(preferredAirline=["Indigo"]),
            returnPreferences=_prefs(timeFrom="13:00"),
        ),
        missing=[{"payloadIndex": 1, "fields": ["fromCityName", "toCityName"]}],
    )
    # What nova-2-lite actually emits for "hyd to thirupathi": a fresh oneWay
    # with the dates and Indigo dropped, FAILED on depDate.
    buggy_current = _payload(
        _leg(tripType="oneWay", fromCityName="hyd", toCityName="thirupathi"),
        missing=[{"payloadIndex": 1, "fields": ["depDate"]}],
    )
    buggy_current["userMessage"] = "Hi there, I still need the travel date."

    async def _fake_converse(*, model_id, messages, system, inference_config):
        return {
            "output": {"message": {"content": [{"text": json.dumps(buggy_current)}]}},
            "usage": {"inputTokens": 1, "outputTokens": 1, "totalTokens": 2},
            "stopReason": "end_turn",
        }

    monkeypatch.setattr("app.services.llm.conversation.converse", _fake_converse)

    messages = [
        {"role": "user", "content": [{"text": "no-route booking form"}]},
        {"role": "assistant", "content": [{"text": _wrapper(prior_payload)}]},
        {"role": "user", "content": [{"text": "hyd to thirupathi"}]},
    ]
    classification = IntentClassification(
        results=[IntentResult(intent="FLIGHT_OPTIONS")], raw_response="", usage={}
    )

    extraction = await extract_entities(
        classification=classification, messages=messages, tl=_tl()
    )
    payload = extraction.by_intent["FLIGHT_OPTIONS"].payload
    leg = payload["payloads"][0]

    assert payload["result"] == "SUCCESS"
    assert payload["missingFields"] == []
    assert leg["fromCity"] == "HYD"        # resolved by the REAL resolver
    assert leg["toCity"] == "TIR"          # thirupathi → TIR via the 0.85 cutoff
    assert leg["depDate"] == "2026-06-24"
    assert leg["arrDate"] == "2026-06-27"
    assert leg["tripType"] == "roundTrip"
    assert leg["preferences"]["preferredAirline"] == ["Indigo"]
    assert leg["returnPreferences"]["timeFrom"] == "13:00"
    assert payload["userMessage"] is None  # cleared once the payload is complete


# ── Numeric-date day-first normalisation (offline, no Bedrock) ────────────────
# Resolve DD/MM-vs-MM/DD ambiguity in the SOURCE email deterministically before
# the model sees it, so the model only copies an unambiguous date. Day-first by
# default; a component > 12 fixes the ordering for the whole email; opposite
# demands leave the text untouched for escalation.

# (input, expected) pairs — ref_year = 2026 for all.
_NUMERIC_DATE_CASES = [
    # Ambiguous tokens default to day-first (the TC060 bug).
    ("06/07 Hyderabad - Mangalore 6E 7103", "6 July 2026 Hyderabad - Mangalore 6E 7103"),
    ("09/07 Mangalore - Hyderabad", "9 July 2026 Mangalore - Hyderabad"),
    # A >12 component fixes day-first for every token in the same email.
    ("AI 2819 28-06-2026 then AI 2486 04-07-2026",
     "AI 2819 28 June 2026 then AI 2486 4 July 2026"),
    # A >12 in the SECOND position forces month-first (04/28 -> 28 Apr).
    ("book 04/28 to Goa", "book 28 April 2026 to Goa"),
    # Two tokens demanding opposite orderings -> conflict, left untouched.
    ("one on 28/04 and one on 04/28", "one on 28/04 and one on 04/28"),
    # Two-digit year is expanded; explicit four-digit year is kept.
    ("dep 06/07/26", "dep 6 July 2026"),
    ("dep 18-06-2027", "dep 18 June 2027"),
    # Non-date numerics are never rewritten.
    ("Survey no.70 & 71, Plot 31 & 32, GSTIN 36AABCS, PIN 500081",
     "Survey no.70 & 71, Plot 31 & 32, GSTIN 36AABCS, PIN 500081"),
    # An ISO date glued by '-' must not be partially rewritten.
    ("ISO date 2026-06-07 stays put", "ISO date 2026-06-07 stays put"),
    # Spelled-out months and times are left alone.
    ("QP 1504 Sun 21-Jun BBI 1950 2205 dep 18:35",
     "QP 1504 Sun 21-Jun BBI 1950 2205 dep 18:35"),
    # Dot-separated clock times ("7.15am", "14.45") must not be read as dates nor
    # cast a month-first vote that flips the real day-first slash dates (trace
    # c9cc6bbf: 3/7 & 5/7 wrongly became 7 Mar & 7 May because 7.15am voted MM/DD).
    ("Mumbai-Raipur 3/7/2026 6E2387 7.15am; Raipur-Mumbai 5/7/2026 6E6110 14.45",
     "Mumbai-Raipur 3 July 2026 6E2387 7.15am; Raipur-Mumbai 5 July 2026 6E6110 14.45"),
    # A dot token whose first component is > 23 can never be an hour, so it stays
    # a date even with the dot separator (28.04 -> 28 April).
    ("dep 28.04 to Goa", "dep 28 April 2026 to Goa"),
    # A year-less dot token that reads as a valid 24h clock is a TIME and stays
    # literal, across the whole hour range — morning (08.05, 05.12) as well as
    # afternoon (15.05, 22.10, 17.25). The dot+minute>12 rule alone missed the
    # low-minute ones (trace 20260625T0422: "AI at 15.05" wrongly became
    # "15 May 2026"; "08.05"/"05.12" wrongly became 8 May / 5 December).
    ("27/7/26 BOM/HYD AI at 15.05; 29/7/26 HYD/BOM AI at 17.25",
     "27 July 2026 BOM/HYD AI at 15.05; 29 July 2026 HYD/BOM AI at 17.25"),
    ("25-06-2026 Hyd-BLR IX-2019 08.05", "25 June 2026 Hyd-BLR IX-2019 08.05"),
    ("25-06-2026 Hyd-BLR IX-2019 05.12", "25 June 2026 Hyd-BLR IX-2019 05.12"),
    ("25-06-2026 Hyd-BLR IX-2019 22.10", "25 June 2026 Hyd-BLR IX-2019 22.10"),
    # A dot date carrying an explicit year is unambiguous and still resolves
    # (15.05.26 is a date, day-first, NOT the 15:05 time the year-less token reads
    # as).
    ("travel 15.05.26 confirmed", "travel 15 May 2026 confirmed"),
    # Dot dates WITH a two-digit year alongside space-separated am times: the
    # times ("8.15 am", "6.20 am") must stay literal while the dates resolve
    # day-first (03.07.26 -> 3 Jul, NOT 7 Mar).
    ("Surat-Hyderabad on 03.07.26 dep 8.15 am; Hyderabad-Surat on 04.07.26 dep 6.20 am",
     "Surat-Hyderabad on 3 July 2026 dep 8.15 am; Hyderabad-Surat on 4 July 2026 dep 6.20 am"),
    # A 24h "hrs"/"hours" marker identifies a time even when the minute is <= 12,
    # which the dot+minute>12 rule alone would miss (9.05 alone looks like 9 May).
    ("dep 06/07 at 9.05 hrs from BLR", "dep 6 July 2026 at 9.05 hrs from BLR"),
    # Impossible-under-chosen-ordering token is left as-is (Feb 30).
    ("odd 02/30 here", "odd 02/30 here"),
    # ── Containment boundary (out-of-scope formats pass through to the LLM) ──
    # Colon times never match the date regex, so they are always left literal.
    ("dep 08:05 from BLR", "dep 08:05 from BLR"),
    # Bare separator-less numbers (clock times or compact dates) are out of scope:
    # the regex requires a / . - separator, so they are left for the model.
    ("0805 hrs ex-BLR", "0805 hrs ex-BLR"),
    ("travel 25062026 confirmed", "travel 25062026 confirmed"),
]


def test_normalize_numeric_dates_table():
    for raw, expected in _NUMERIC_DATE_CASES:
        assert ee._normalize_numeric_dates(raw, 2026) == expected, raw


def test_normalize_numeric_dates_in_messages_rewrites_user_turns_only():
    messages = [
        {"role": "user", "content": [{"text": "book 06/07 hyd-ixe"}]},
        {"role": "assistant", "content": [{"text": "prior 06/07 should NOT change"}]},
        {"role": "user", "content": [{"text": "and 09/07 back"}]},
    ]
    out, changed = ee._normalize_numeric_dates_in_messages(messages, 2026)

    assert changed is True
    assert out[0]["content"][0]["text"] == "book 6 July 2026 hyd-ixe"
    assert out[1]["content"][0]["text"] == "prior 06/07 should NOT change"  # assistant untouched
    assert out[2]["content"][0]["text"] == "and 9 July 2026 back"
    # Originals must not be mutated in place.
    assert messages[0]["content"][0]["text"] == "book 06/07 hyd-ixe"


def test_normalize_numeric_dates_in_messages_noop_when_no_dates():
    messages = [{"role": "user", "content": [{"text": "hyd to del, any morning flight"}]}]
    out, changed = ee._normalize_numeric_dates_in_messages(messages, 2026)
    assert changed is False
    assert out == messages
