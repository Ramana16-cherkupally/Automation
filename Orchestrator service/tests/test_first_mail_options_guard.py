"""Tests for the first-mail FLIGHT_OPTIONS guard in the intent classifier.

Business rule: the first inbound mail of a thread can never be TICKET_ISSUANCE —
fares must be shown before any booking proceeds — so a first-mail booking
request is forced to FLIGHT_OPTIONS regardless of how complete its details are.
The sole exception is a reissue/reschedule of an EXISTING booking (Scenario B).
"""
from __future__ import annotations

from app.services.logging import TraceLogger
from app.services.pipeline.intent.classifier import _enforce_first_mail_options_rule
from app.services.pipeline.intent.models import IntentResult


def _tl() -> TraceLogger:
    return TraceLogger(trace_id="test")


def _user(text: str) -> dict:
    return {"role": "user", "content": [{"text": text}]}


def _assistant(text: str) -> dict:
    return {"role": "assistant", "content": [{"text": text}]}


# The reported case: a first mail presenting a complete fare, asking for pax
# details. The model classified it TICKET_ISSUANCE; the guard must fix it.
CORPORATE_OPTION_MAIL = (
    "Dear Team, Please find the below flight option and share Passenger detail "
    "with contact number. BLR To DEL 21-Jun-2026 Economy. IndiGo 809 12:00 "
    "Bengaluru (BLR) 14:50 New Delhi (DEL). CORPORATE INR 14841.0 "
    "Partially Refundable"
)


def test_first_mail_ticket_issuance_downgraded_to_options():
    results = [IntentResult(intent="TICKET_ISSUANCE", tags=["DOM-ISSUANCE"])]
    _enforce_first_mail_options_rule(results, [_user(CORPORATE_OPTION_MAIL)], _tl())
    assert [r.intent for r in results] == ["FLIGHT_OPTIONS"]
    assert results[0].tags == []


def test_first_mail_booking_request_downgraded():
    results = [IntentResult(intent="TICKET_ISSUANCE")]
    _enforce_first_mail_options_rule(
        results, [_user("Book Indigo 6E809 Bangalore to Delhi on 21-Jun")], _tl()
    )
    assert [r.intent for r in results] == ["FLIGHT_OPTIONS"]


def test_first_mail_reissue_with_pnr_kept():
    results = [IntentResult(intent="TICKET_ISSUANCE", tags=["DOM-REISSUE"])]
    _enforce_first_mail_options_rule(
        results, [_user("Please change my flight to last Indigo flight for PNR UB2LQT")], _tl()
    )
    assert [r.intent for r in results] == ["TICKET_ISSUANCE"]
    assert results[0].tags == ["DOM-REISSUE"]


def test_first_mail_reschedule_kept():
    results = [IntentResult(intent="TICKET_ISSUANCE")]
    _enforce_first_mail_options_rule(
        results, [_user("Need to reschedule my flight for Manu Ramidi GOI to HYD on 08-Apr")], _tl()
    )
    assert [r.intent for r in results] == ["TICKET_ISSUANCE"]


def test_reply_mail_ticket_issuance_preserved():
    # Not a first mail — a prior agent reply showed options — so a confirmation
    # is a genuine TICKET_ISSUANCE and must be left alone.
    messages = [
        _user("Book Mumbai to Hyderabad"),
        _assistant('{"classification": {"results": [{"intent": "FLIGHT_OPTIONS"}]}}'),
        _user("Yes, please proceed"),
    ]
    results = [IntentResult(intent="TICKET_ISSUANCE")]
    _enforce_first_mail_options_rule(results, messages, _tl())
    assert [r.intent for r in results] == ["TICKET_ISSUANCE"]


def test_first_mail_options_unaffected():
    results = [IntentResult(intent="FLIGHT_OPTIONS")]
    _enforce_first_mail_options_rule(results, [_user("Show flights BLR to DEL")], _tl())
    assert [r.intent for r in results] == ["FLIGHT_OPTIONS"]


def test_dedup_when_both_intents_present_on_first_mail():
    results = [
        IntentResult(intent="FLIGHT_OPTIONS"),
        IntentResult(intent="TICKET_ISSUANCE"),
    ]
    _enforce_first_mail_options_rule(results, [_user("Book BLR to DEL")], _tl())
    assert [r.intent for r in results] == ["FLIGHT_OPTIONS"]
