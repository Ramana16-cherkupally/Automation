"""Zoho Desk client.

Public API:
    associate_tag                   — attach one or more tags to a ticket.
    add_internal_comment            — post an agent-only (non-public) comment on a ticket.
    send_reply                      — send a customer-facing email reply on a ticket.
    get_latest_incoming_thread      — fetch the latest incoming thread (id + to/cc) for reply threading and CC reconstruction.
    get_all_threads                 — fetch every thread on a ticket (oldest → newest) with content.
    format_conversation             — render a thread list as a single LLM-ready transcript.
    format_conversation_as_messages — render a thread list as a Bedrock Converse messages array.
    extract_latest_reply            — strip Gmail/Outlook-style quoted prior messages from an inbound email body.

Token management lives in `auth.py` and is shared across all operations through
a module-level cache, so callers never need to handle OAuth themselves.
"""
from app.services.zoho.comments import add_internal_comment
from app.services.zoho.replies import send_reply
from app.services.zoho.tags import associate_tag
from app.services.zoho.threads import (
    extract_latest_reply,
    format_conversation,
    format_conversation_as_messages,
    get_all_threads,
    get_latest_incoming_thread,
)

__all__ = [
    "associate_tag",
    "add_internal_comment",
    "send_reply",
    "get_latest_incoming_thread",
    "get_all_threads",
    "format_conversation",
    "format_conversation_as_messages",
    "extract_latest_reply",
]