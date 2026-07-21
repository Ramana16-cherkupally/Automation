"""Conversation-cache writes used by the pipeline.

Writing is best-effort: errors are logged via TraceLogger and swallowed so a
DDB hiccup never blocks message processing. The classifier-message builder in
``context.py`` defensively splices the envelope back in if the user-turn
write didn't land.
"""
from __future__ import annotations

import asyncio
from typing import Any, Dict, Optional

from app.services.conversation_store import (
    refresh_conversation_ttl,
    write_agent_turn,
    write_user_turn,
)
from app.services.logging import TraceLogger
from app.services.pipeline.entity_extractor import EntityExtraction
from app.services.pipeline.intent import IntentClassification
from app.services.sqs_consumer._utils import as_dict, as_str
from app.services.zoho import extract_latest_reply


async def persist_user_turn(
    tl: TraceLogger,
    envelope: Dict[str, Any],
    event_type: Optional[str],
    ticket_id: Optional[str],
) -> Optional["asyncio.Task[None]"]:
    """Best-effort: write the incoming customer email to the DynamoDB cache.

    Returns a background TTL-refresh task on ``Ticket_Thread_Add`` events so
    the caller can await it before the SQS message is acked. The refresh runs
    concurrently with the multi-second Bedrock calls, so its latency is hidden
    behind the LLM work. Returns ``None`` on ``Ticket_Add`` (no prior items
    exist yet) and on missing ``ticket_id``."""
    if not ticket_id:
        return None
    payload = as_dict(envelope.get("payload")) or envelope
    message = as_dict(payload.get("message"))
    ticket = as_dict(payload.get("ticket"))
    thread = as_dict(payload.get("thread"))
    author = as_dict(payload.get("author"))
    # Strip Gmail/Outlook-style quoted-prior-message tails so the LLM only
    # sees the customer's NEW reply text. Without this, every follow-up body
    # carries the entire prior agent reply (e.g. the fare table) inline,
    # which inflates token usage and confuses the model. Matches the
    # ``format_conversation_as_messages`` behavior on the Zoho fallback path
    # — both code paths now feed the LLM the same clean reply text.
    raw_body = as_str(message.get("content"))
    body = extract_latest_reply(raw_body) if raw_body else ""

    try:
        await write_user_turn(
            ticket_id=str(ticket_id),
            thread_id=as_str(thread.get("thread_id")) or None,
            subject=as_str(ticket.get("subject")) or None,
            body=body,
            author={
                "email": as_str(author.get("email")),
                "name": as_str(author.get("name")),
                "type": as_str(author.get("type")),
            },
            event_type=event_type,
            trace_id=tl.trace_id,
        )
        tl.info(
            step="DDB.CONVO_USER_WRITE",
            message="Persisted customer turn to conversation cache",
            data={"ticket_id": ticket_id, "event_type": event_type},
        )
    except Exception as e:
        tl.warning(
            step="DDB.CONVO_USER_WRITE_FAILED",
            message="Failed to persist customer turn; downstream context will be reconstructed from envelope",
            data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
        )

    if event_type != "Ticket_Thread_Add":
        return None
    return asyncio.create_task(_refresh_ttl_task(tl, str(ticket_id)))


async def _refresh_ttl_task(tl: TraceLogger, ticket_id: str) -> None:
    """Best-effort TTL refresh on every prior turn for this ticket. Runs in the
    background; awaited by ``process_message`` before it returns."""
    try:
        refreshed = await refresh_conversation_ttl(ticket_id)
        tl.info(
            step="DDB.CONVO_TTL_REFRESH",
            message="Refreshed TTL on prior conversation turns",
            data={"ticket_id": ticket_id, "items_refreshed": refreshed},
        )
    except Exception as e:
        tl.warning(
            step="DDB.CONVO_TTL_REFRESH_FAILED",
            message="Failed to refresh TTL on prior turns; older items may expire sooner than expected",
            data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
        )


async def persist_agent_turn(
    tl: TraceLogger,
    ticket_id: Optional[str],
    classification: IntentClassification,
    extraction: EntityExtraction,
    outcome: Optional[Dict[str, Any]] = None,
) -> None:
    """Best-effort: write the combined classifier + extractor JSON output (plus
    an optional per-leg ``outcome`` summary of what the customer was told) to
    DynamoDB so the next follow-up email has it as structured assistant
    context."""
    if not ticket_id:
        return
    classification_dict: Dict[str, Any] = {
        "intents": list(classification.intents),
        "results": [
            {"intent": r.intent, "tags": list(r.tags)}
            for r in classification.results
        ],
    }
    extraction_dict: Dict[str, Any] = {
        "entities": {r.intent: r.payload for r in extraction.results},
    }
    try:
        await write_agent_turn(
            ticket_id=str(ticket_id),
            classification=classification_dict,
            extraction=extraction_dict,
            trace_id=tl.trace_id,
            outcome=outcome,
        )
        tl.info(
            step="DDB.CONVO_AGENT_WRITE",
            message="Persisted agent turn to conversation cache",
            data={
                "ticket_id": ticket_id,
                "intents": classification_dict["intents"],
                "outcome": outcome,
            },
        )
    except Exception as e:
        tl.warning(
            step="DDB.CONVO_AGENT_WRITE_FAILED",
            message="Failed to persist agent turn; future LLM calls will see a stale cache",
            data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
        )
