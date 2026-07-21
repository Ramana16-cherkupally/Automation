"""The per-leg search outcome persisted on the agent turn must surface in the
assistant message the next follow-up's LLM sees, so it has context for the
question we asked the customer (e.g. "no flights — share alternative dates").
"""
from __future__ import annotations

from app.services.conversation_store.serializers import items_to_converse_messages


def test_agent_outcome_is_rendered_into_assistant_turn():
    items = [
        {"role": "user", "content": {"subject": "flights", "body": "JLG to HYD on 26 Jun"}},
        {"role": "agent", "content": {
            "classification": {"intents": ["FLIGHT_OPTIONS"]},
            "extraction": {"entities": {"FLIGHT_OPTIONS": {"fromCity": "JLG", "toCity": "HYD"}}},
            "outcome": {"FLIGHT_OPTIONS": {
                "status": "NO_FLIGHTS",
                "summary": "JLG→HYD on 2026-06-26: no flights available; asked the customer to share alternative dates",
                "legs": [{"route": "JLG→HYD", "date": "2026-06-26", "result": "NO_FLIGHTS"}],
            }},
        }},
        {"role": "user", "content": {"subject": "flights", "body": "how about 28 Jun?"}},
    ]
    messages = items_to_converse_messages(items)
    assistant = [m for m in messages if m["role"] == "assistant"]
    assert len(assistant) == 1
    text = assistant[0]["content"][0]["text"]
    assert "outcome" in text
    assert "NO_FLIGHTS" in text
    assert "alternative dates" in text


def test_agent_turn_without_outcome_unchanged():
    items = [
        {"role": "user", "content": {"subject": "s", "body": "b"}},
        {"role": "agent", "content": {
            "classification": {"intents": ["FLIGHT_OPTIONS"]},
            "extraction": {"entities": {}},
        }},
        {"role": "user", "content": {"subject": "s2", "body": "b2"}},
    ]
    messages = items_to_converse_messages(items)
    assistant = [m for m in messages if m["role"] == "assistant"]
    assert len(assistant) == 1
    assert "outcome" not in assistant[0]["content"][0]["text"]
