"""Tests for handover behaviour in the FLIGHT_OPTIONS non-success path.

Regression guard for the bug where a FAILED extraction — which asks the
customer for missing fields (e.g. departure/destination city) — ALSO marked
the ticket as handed over. That permanently blocked the customer's reply with
the missing details from re-entering the pipeline, routing it to a human agent
instead.

These are offline unit tests: every external dependency of
``handle_non_success`` (Zoho comment, triage email, customer reply, handover
mark) is mocked, so the assertions are purely about which branch fires.
"""
from __future__ import annotations

from contextlib import contextmanager
from typing import Any, Dict
from unittest.mock import AsyncMock, patch

from app.services.logging import TraceLogger
from app.services.sqs_consumer import flight_options


@contextmanager
def _patched():
    with patch.object(flight_options, "post_failure_comment", new_callable=AsyncMock), \
         patch.object(flight_options, "notify_triage_needed", new_callable=AsyncMock) as m_triage, \
         patch.object(flight_options, "mark_ticket_handed_over", new_callable=AsyncMock) as m_handover, \
         patch.object(flight_options, "_send_failure_reply", new_callable=AsyncMock) as m_reply:
        yield {"triage": m_triage, "handover": m_handover, "reply": m_reply}


async def _run(flight_payload: Dict[str, Any], customer_name: str | None = None) -> bool:
    tl = TraceLogger()
    return await flight_options.handle_non_success(
        tl, "T1", flight_payload,
        ticket_subject="UAT", customer_email="cust@x.com",
        customer_name=customer_name,
        cc_emails=None, envelope_payload={},
    )


async def test_failed_with_user_message_does_not_hand_over():
    # Missing-info case: the extractor returns FAILED and asks the customer for
    # the departure/destination city. The ticket must stay live so the reply
    # runs back through the pipeline — NOT be handed over to an agent.
    with _patched() as m:
        handled = await _run({
            "result": "FAILED",
            "userMessage": "Hi Vincent, I need the departure city and destination city to proceed.",
            "agentNotes": "payload 0 missing fromCityName, toCityName",
        })
    assert handled is True
    m["handover"].assert_not_called()
    m["reply"].assert_called_once()
    m["triage"].assert_called_once()


async def test_failed_reply_greets_sender_not_passenger():
    # The extractor greeted the passenger ("Mr. Bakshi"); the reply goes to the
    # sender (the travel-desk EA), so the greeting must be swapped to her name.
    with _patched() as m:
        await _run(
            {
                "result": "FAILED",
                "userMessage": "Hi Mr. Bakshi, to proceed with your booking I "
                "still need the travel date. Could you please reply with this "
                "detail so I can go ahead?",
                "agentNotes": "payload 0 missing depDate",
            },
            customer_name="Rekha M",
        )
    sent = m["reply"].call_args.kwargs["user_message"]
    assert sent.startswith("Hi Rekha M, to proceed")
    assert "Mr. Bakshi" not in sent


def test_greet_sender_overrides_passenger_greeting():
    out = flight_options._greet_sender("Hi Mr. Bakshi, please send the date.", "Rekha M")
    assert out == "Hi Rekha M, please send the date."


def test_greet_sender_no_name_leaves_message_unchanged():
    msg = "Hi Mr. Bakshi, please send the date."
    assert flight_options._greet_sender(msg, None) == msg
    assert flight_options._greet_sender(msg, "  ") == msg


async def test_agent_escalation_hands_over_and_sends_no_reply():
    # Capability gap: AGENT_ESCALATION carries no userMessage — needs a human,
    # so the ticket is handed over and no customer reply goes out.
    with _patched() as m:
        handled = await _run({
            "result": "AGENT_ESCALATION",
            "userMessage": None,
            "agentNotes": "conflicting departure cities in the email",
        })
    assert handled is True
    m["handover"].assert_called_once()
    assert m["handover"].call_args.kwargs["reason"] == "FLIGHT_OPTIONS_AGENT_ESCALATION"
    m["reply"].assert_not_called()
    m["triage"].assert_called_once()


async def test_success_is_not_handled_here():
    # SUCCESS short-circuits — handled by the success path, not this branch.
    with _patched() as m:
        handled = await _run({"result": "SUCCESS", "payloads": []})
    assert handled is False
    m["handover"].assert_not_called()
    m["reply"].assert_not_called()
    m["triage"].assert_not_called()
