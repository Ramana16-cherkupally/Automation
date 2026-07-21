"""DynamoDB-backed conversation store.

Persists per-turn user (customer email) and agent (classifier + extractor JSON)
records keyed by ticket_id, so the orchestrator can rebuild LLM context without
round-tripping to Zoho Desk on every follow-up.
"""
from app.services.conversation_store.serializers import items_to_converse_messages
from app.services.conversation_store.store import (
    read_conversation,
    refresh_conversation_ttl,
    write_agent_turn,
    write_user_turn,
)

__all__ = [
    "items_to_converse_messages",
    "read_conversation",
    "refresh_conversation_ttl",
    "write_agent_turn",
    "write_user_turn",
]
