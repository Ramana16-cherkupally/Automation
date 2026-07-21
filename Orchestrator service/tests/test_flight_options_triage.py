"""Tests for triage-on-failure in the FLIGHT_OPTIONS success path.

Covers the gap where a SUCCESS extraction whose Trexedia search returned no
options (or whose reply could not be delivered) sent the customer an
"agent will follow up" message but never alerted an agent via triage email.

These are offline unit tests: every external dependency of ``send_outputs``
(Trexedia search, HTML render, Zoho comment/reply, triage email) is mocked, so
the assertions are purely about which branch fires triage and which does not.
"""
from __future__ import annotations

from contextlib import contextmanager
from datetime import date, timedelta
from typing import Any, Dict, List, Optional
from unittest.mock import AsyncMock, patch

from app.services.logging import TraceLogger
from app.services.sqs_consumer import flight_options

# A travel date comfortably in the future so the past-date guard never trips for
# the search/triage cases below.
_FUTURE_DATE = (date.today() + timedelta(days=30)).isoformat()
_PAST_DATE = (date.today() - timedelta(days=5)).isoformat()


def _payload(src: str = "AMD", dst: str = "HYD", dep: str = _FUTURE_DATE) -> Dict[str, Any]:
    # `pastDateLegs` is what the extractor's post-processing stamps on the payload
    # (entity_extractor._flag_past_date_errors); send_outputs reads it.
    past_legs = ["outbound"] if dep < date.today().isoformat() else []
    return {
        "tripType": "oneWay",
        "fromCity": src,
        "toCity": dst,
        "fromCityName": src,
        "toCityName": dst,
        "depDate": dep,
        "preferences": {},
        "noOfAdults": 1,
        "pastDateLegs": past_legs,
    }


def _flight_payload(payloads: List[Dict[str, Any]]) -> Dict[str, Any]:
    return {"result": "SUCCESS", "payloads": payloads}


def _search(with_flights: bool = True) -> Dict[str, Any]:
    """A Trexedia response carrying (or not) at least one raw flight."""
    bean = [{"option": 1}] if with_flights else []
    return {"status": "Success", "searchResults": [{"flightResBean": bean}]}


@contextmanager
def _patched(
    *,
    search_side_effect: Optional[Any] = None,
    search_return: Optional[Dict[str, Any]] = None,
    render_side_effect: Optional[Any] = None,
):
    with patch.object(flight_options, "search_flights", new_callable=AsyncMock) as m_search, \
         patch.object(flight_options, "render_flight_options_html", new_callable=AsyncMock) as m_render, \
         patch.object(flight_options, "add_internal_comment", new_callable=AsyncMock), \
         patch.object(flight_options, "get_latest_incoming_thread", new_callable=AsyncMock) as m_thread, \
         patch.object(flight_options, "send_reply", new_callable=AsyncMock) as m_reply, \
         patch.object(flight_options, "_build_flight_options_attachment_ids", new_callable=AsyncMock) as m_att, \
         patch.object(flight_options, "notify_triage_needed", new_callable=AsyncMock) as m_triage, \
         patch.object(flight_options.settings, "zoho_reply_from_email_address", "agent@ssit.com"):
        if search_side_effect is not None:
            m_search.side_effect = search_side_effect
        else:
            m_search.return_value = search_return if search_return is not None else _search(True)
        m_render.return_value = "<html><body>options</body></html>"
        if render_side_effect is not None:
            m_render.side_effect = render_side_effect
        m_thread.return_value = {}
        m_att.return_value = []
        yield {"triage": m_triage, "reply": m_reply, "search": m_search, "att": m_att}


async def test_all_searches_fail_triggers_no_options_triage():
    tl = TraceLogger()
    with _patched(search_side_effect=RuntimeError("Trexedia Failed")) as m:
        await flight_options.send_outputs(
            tl, "T1", _flight_payload([_payload()]),
            ticket_subject="UAT Flight Options", customer_email="cust@x.com",
        )
    m["triage"].assert_called_once()
    assert m["triage"].call_args.kwargs["failure_type"] == "FLIGHT_OPTIONS_NO_OPTIONS"


async def test_empty_search_results_triggers_no_options_triage():
    tl = TraceLogger()
    with _patched(search_return=_search(with_flights=False)) as m:
        await flight_options.send_outputs(
            tl, "T1", _flight_payload([_payload()]),
            ticket_subject="UAT", customer_email="cust@x.com",
        )
    m["triage"].assert_called_once()
    assert m["triage"].call_args.kwargs["failure_type"] == "FLIGHT_OPTIONS_NO_OPTIONS"


async def test_api_returns_options_does_not_triage():
    # Regression guard: when the API returns raw flights, send_outputs must NOT
    # triage — even if downstream filters would narrow them to zero. flightResBean
    # is populated, which is the only thing this layer checks.
    tl = TraceLogger()
    with _patched(search_return=_search(with_flights=True)) as m:
        await flight_options.send_outputs(
            tl, "T1", _flight_payload([_payload()]),
            ticket_subject="UAT", customer_email="cust@x.com",
        )
    m["triage"].assert_not_called()
    m["reply"].assert_called_once()


async def test_send_outputs_returns_no_flights_outcome():
    # The persisted outcome records what the customer was told so the next
    # follow-up has context for the question we asked.
    tl = TraceLogger()
    with _patched(search_return=_search(with_flights=False)):
        outcome = await flight_options.send_outputs(
            tl, "T1", _flight_payload([_payload()]),
            ticket_subject="UAT", customer_email="cust@x.com",
        )
    assert outcome["FLIGHT_OPTIONS"]["status"] == "NO_FLIGHTS"
    assert "alternative dates" in outcome["FLIGHT_OPTIONS"]["summary"]
    assert outcome["FLIGHT_OPTIONS"]["legs"][0]["result"] == "NO_FLIGHTS"


async def test_send_outputs_returns_options_sent_outcome():
    tl = TraceLogger()
    with _patched(search_return=_search(with_flights=True)):
        outcome = await flight_options.send_outputs(
            tl, "T1", _flight_payload([_payload()]),
            ticket_subject="UAT", customer_email="cust@x.com",
        )
    assert outcome["FLIGHT_OPTIONS"]["status"] == "OPTIONS_SENT"


async def test_no_flights_reply_omits_fare_rules_attachment():
    # The fare-rules guide only applies when flights were returned.
    tl = TraceLogger()
    with _patched(search_return=_search(with_flights=False)) as m:
        await flight_options.send_outputs(
            tl, "T1", _flight_payload([_payload()]),
            ticket_subject="UAT", customer_email="cust@x.com",
        )
    m["att"].assert_not_called()
    assert m["reply"].call_args.kwargs["attachment_ids"] == []


async def test_options_reply_includes_fare_rules_attachment():
    tl = TraceLogger()
    with _patched(search_return=_search(with_flights=True)) as m:
        await flight_options.send_outputs(
            tl, "T1", _flight_payload([_payload()]),
            ticket_subject="UAT", customer_email="cust@x.com",
        )
    m["att"].assert_called_once()


async def test_partial_reply_includes_fare_rules_attachment():
    # At least one leg has flights → the guide is relevant, so it is attached.
    tl = TraceLogger()
    with _patched(search_side_effect=[_search(True), _search(False)]) as m:
        await flight_options.send_outputs(
            tl, "T1",
            _flight_payload([_payload("AMD", "HYD"), _payload("HYD", "AMD")]),
            ticket_subject="UAT", customer_email="cust@x.com",
        )
    m["att"].assert_called_once()


async def test_send_outputs_returns_partial_outcome_for_mixed_legs():
    tl = TraceLogger()
    with _patched(search_side_effect=[_search(True), _search(False)]):
        outcome = await flight_options.send_outputs(
            tl, "T1",
            _flight_payload([_payload("AMD", "HYD"), _payload("HYD", "AMD")]),
            ticket_subject="UAT", customer_email="cust@x.com",
        )
    assert outcome["FLIGHT_OPTIONS"]["status"] == "PARTIAL"
    results = {leg["result"] for leg in outcome["FLIGHT_OPTIONS"]["legs"]}
    assert results == {"OPTIONS_SENT", "NO_FLIGHTS"}


async def test_partial_one_empty_leg_triages_and_still_replies():
    tl = TraceLogger()
    with _patched(search_side_effect=[_search(True), _search(False)]) as m:
        await flight_options.send_outputs(
            tl, "T1",
            _flight_payload([_payload("AMD", "HYD"), _payload("HYD", "AMD")]),
            ticket_subject="UAT", customer_email="cust@x.com",
        )
    m["triage"].assert_called_once()
    kwargs = m["triage"].call_args.kwargs
    assert kwargs["failure_type"] == "FLIGHT_OPTIONS_NO_OPTIONS"
    assert "HYD→AMD" in kwargs["reason"]
    assert "AMD→HYD" not in kwargs["reason"]
    m["reply"].assert_called_once()


async def test_missing_customer_email_triggers_no_reply_triage():
    tl = TraceLogger()
    with _patched(search_return=_search(with_flights=True)) as m:
        await flight_options.send_outputs(
            tl, "T1", _flight_payload([_payload()]),
            ticket_subject="UAT", customer_email=None,
        )
    m["triage"].assert_called_once()
    assert m["triage"].call_args.kwargs["failure_type"] == "FLIGHT_OPTIONS_NO_REPLY"
    m["reply"].assert_not_called()


async def test_past_date_leg_skips_search_and_does_not_triage():
    # A single leg whose travel date already passed: no Trexedia search, no
    # triage (user error, not a capability gap), but the reply still goes out
    # carrying the "revise the date" notice.
    tl = TraceLogger()
    with _patched(search_return=_search(with_flights=True)) as m:
        await flight_options.send_outputs(
            tl, "T1", _flight_payload([_payload(dep=_PAST_DATE)]),
            ticket_subject="UAT", customer_email="cust@x.com",
        )
    m["search"].assert_not_called()
    m["triage"].assert_not_called()
    m["reply"].assert_called_once()


async def test_mixed_past_and_valid_searches_only_valid_leg():
    # Multi-trip with one past-date leg and one valid leg: search runs only for
    # the valid leg, the reply still goes out, and the past-date leg does not
    # trigger triage.
    tl = TraceLogger()
    with _patched(search_return=_search(with_flights=True)) as m:
        await flight_options.send_outputs(
            tl, "T1",
            _flight_payload([
                _payload("AMD", "HYD", dep=_PAST_DATE),
                _payload("HYD", "AMD", dep=_FUTURE_DATE),
            ]),
            ticket_subject="UAT", customer_email="cust@x.com",
        )
    assert m["search"].call_count == 1
    m["triage"].assert_not_called()
    m["reply"].assert_called_once()


async def test_roundtrip_past_outbound_searches_only_valid_return_leg():
    # Round trip with a past outbound and a valid return: only the return leg is
    # searched, and it is searched as a one-way with the route swapped (B->A on
    # arrDate). No triage; the reply still goes out.
    rt = {
        "tripType": "roundTrip",
        "fromCity": "MAA", "toCity": "HYD",
        "fromCityName": "Chennai", "toCityName": "Hyderabad",
        "depDate": _PAST_DATE, "arrDate": _FUTURE_DATE,
        "preferences": {}, "returnPreferences": None, "noOfAdults": 1,
        "pastDateLegs": ["outbound"],
    }
    tl = TraceLogger()
    with _patched(search_return=_search(with_flights=True)) as m:
        await flight_options.send_outputs(
            tl, "T1", _flight_payload([rt]),
            ticket_subject="UAT", customer_email="cust@x.com",
        )
    assert m["search"].call_count == 1
    searched = m["search"].call_args.kwargs["payload"]
    assert searched["tripType"] == "oneWay"
    assert searched["fromCity"] == "HYD" and searched["toCity"] == "MAA"
    assert searched["depDate"] == _FUTURE_DATE
    m["triage"].assert_not_called()
    m["reply"].assert_called_once()


async def test_roundtrip_both_legs_past_skips_search():
    # Round trip with BOTH legs in the past: nothing is searched, no triage, the
    # reply still goes out carrying the revise-date notice.
    rt = {
        "tripType": "roundTrip",
        "fromCity": "MAA", "toCity": "HYD",
        "fromCityName": "Chennai", "toCityName": "Hyderabad",
        "depDate": _PAST_DATE, "arrDate": _PAST_DATE,
        "preferences": {}, "returnPreferences": None, "noOfAdults": 1,
        "pastDateLegs": ["outbound", "return"],
    }
    tl = TraceLogger()
    with _patched(search_return=_search(with_flights=True)) as m:
        await flight_options.send_outputs(
            tl, "T1", _flight_payload([rt]),
            ticket_subject="UAT", customer_email="cust@x.com",
        )
    m["search"].assert_not_called()
    m["triage"].assert_not_called()
    m["reply"].assert_called_once()
