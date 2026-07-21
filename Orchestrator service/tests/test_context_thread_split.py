"""Context recovery when Zoho splits a conversation across ticket_ids.

Reproduces the production failure (trace effe78fb) where a customer's follow-up
reply arrived under a DIFFERENT ticket_id than the original ticket, so the DDB
conversation cache (keyed on ticket_id) held only the just-written current turn.
``build_classifier_messages`` must still recover prior context from the quoted
reply chain instead of restarting the booking from scratch.
"""
from __future__ import annotations

from app.services.logging import TraceLogger
from app.services.sqs_consumer import context


_CURRENT_TRACE = "effe78fb-b3ae-4e63-98a7-c8a4f8a59386"

# A real Gmail-style follow-up: a new instruction on top, with the prior agent
# itinerary quoted below an "On ... wrote:" header (stripped by default).
_REPLY_WITH_QUOTE = (
    "show flights for tomorrow.\n"
    "On Thu, 25 Jun 2026 at 20:52, Sharath local "
    "<sharath-local@zunatravel.zohodesk.in> wrote:\n"
    "Dear P Sharath Chandra,\n"
    "Multi-city itinerary built for your trip: Ranchi (IXR) → Hyderabad (HYD); "
    "Shirdi (SAG) → Hyderabad (HYD); Jalgaon (JLG) → Hyderabad (HYD).\n"
    "LEG 1: The travel date Wed, 15 Apr 2026 for IXR → HYD is invalid as it "
    "has already passed. Kindly share the revised travel dates."
)


def _tl() -> TraceLogger:
    return TraceLogger(environment="local", trace_id=_CURRENT_TRACE)


def _envelope() -> dict:
    return {"payload": {"message": {"content": _REPLY_WITH_QUOTE}}}


def _all_text(messages) -> str:
    return "\n".join(m["content"][0]["text"] for m in messages)


async def test_ticket_split_recovers_context_from_quoted_chain(monkeypatch):
    """DDB holds only the current turn (same trace_id) and Zoho has no prior
    thread on this ticket_id -> rebuild context from the quoted reply chain."""

    async def _fake_read_conversation(ticket_id):
        # Only the just-written current turn — the hallmark of a ticket split.
        return [{
            "trace_id": _CURRENT_TRACE,
            "role": "user",
            "content": {"subject": "", "body": "show flights for tomorrow."},
        }]

    async def _fake_get_all_threads(ticket_id):
        return []  # the new ticket carries no prior conversation

    monkeypatch.setattr(context, "read_conversation", _fake_read_conversation)
    monkeypatch.setattr(context, "get_all_threads", _fake_get_all_threads)

    messages = await context.build_classifier_messages(
        _envelope(), "Ticket_Thread_Add", "275001", _tl()
    )

    # A single recovered user turn that carries the quoted prior itinerary, so
    # the extractor can re-derive the three routes and apply "tomorrow".
    assert len(messages) == 1
    assert messages[0]["role"] == "user"
    text = messages[0]["content"][0]["text"]
    assert "show flights for tomorrow." in text
    assert "Multi-city itinerary" in text
    for code in ("IXR", "SAG", "JLG"):
        assert code in text


async def test_same_ticket_history_uses_structured_cache(monkeypatch):
    """When real prior turns exist under the ticket_id (older trace_id), the
    structured DDB path is used unchanged — no quoted-chain re-splice, and the
    Zoho fallback is never invoked."""

    async def _fake_read_conversation(ticket_id):
        return [
            {
                "trace_id": "older-trace",
                "role": "user",
                "content": {"subject": "local - ocr - #6", "body": "original request"},
            },
            {
                "trace_id": "older-trace",
                "role": "agent",
                "content": {"extraction": {"result": "FAILED"}},
            },
            {
                "trace_id": _CURRENT_TRACE,
                "role": "user",
                "content": {"subject": "", "body": "show flights for tomorrow."},
            },
        ]

    async def _fail_get_all_threads(ticket_id):  # pragma: no cover - must not run
        raise AssertionError("Zoho fallback must not run when DDB has prior history")

    monkeypatch.setattr(context, "read_conversation", _fake_read_conversation)
    monkeypatch.setattr(context, "get_all_threads", _fail_get_all_threads)

    messages = await context.build_classifier_messages(
        _envelope(), "Ticket_Thread_Add", "264047", _tl()
    )

    # Structured multi-turn context: a prior assistant turn is present, the list
    # ends on the stripped current reply, and the quoted itinerary is NOT spliced.
    assert any(m["role"] == "assistant" for m in messages)
    assert messages[-1]["role"] == "user"
    assert messages[-1]["content"][0]["text"] == "show flights for tomorrow."
    assert "Multi-city itinerary" not in _all_text(messages)
