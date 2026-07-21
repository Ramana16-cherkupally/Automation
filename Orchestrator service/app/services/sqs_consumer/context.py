"""Build the Bedrock Converse ``messages`` array fed to the LLM.

Order of preference for the message list:
    1. DynamoDB conversation cache (preferred on ``Ticket_Thread_Add``).
    2. Zoho ``get_all_threads`` (fallback when DDB is empty or errors).
    3. Single-message envelope (final fallback so an outage never stalls
       the pipeline).
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from app.services.conversation_store import items_to_converse_messages, read_conversation
from app.services.logging import TraceLogger
from app.services.sqs_consumer._utils import as_dict, as_str
from app.services.zoho import (
    extract_latest_reply,
    format_conversation_as_messages,
    get_all_threads,
)


def envelope_message(
    envelope: Dict[str, Any], *, include_quote: bool = False
) -> List[Dict[str, Any]]:
    """Build a single-user-turn Converse messages list from the inbox envelope.

    The ingestion service nests the ticket fields under ``payload``. Fall back
    to the envelope root so this also works if a future producer publishes
    flat.

    By default strips quoted-prior-message tails (Gmail "On ... wrote:" headers,
    Outlook "-----Original Message-----" blocks) so the envelope-derived
    text matches what ``persist_user_turn`` writes into DynamoDB. Without
    this, ``_ensure_envelope_user_turn`` below sees stripped DDB text
    vs raw envelope text, concludes the cache is stale, and re-splices
    the entire quoted history onto the last user turn — undoing the
    persistence-side strip.

    Pass ``include_quote=True`` to KEEP the quoted chain. This is used only by
    the ticket-split recovery path in ``build_classifier_messages``: when Zoho
    delivers a reply under a different ticket_id than the original conversation,
    the quoted prior message is the only place that context still exists.

    Returns ``[]`` when neither subject nor content is present.
    """
    payload = as_dict(envelope.get("payload")) or envelope
    raw_content = as_str(as_dict(payload.get("message")).get("content"))
    if include_quote:
        content = raw_content
    else:
        content = extract_latest_reply(raw_content) if raw_content else ""
    subject = as_str(as_dict(payload.get("ticket")).get("subject"))
    if subject and content:
        text = f"Subject: {subject}\n\n{content}"
    else:
        text = content or subject
    if not text:
        return []
    return [{"role": "user", "content": [{"text": text}]}]


async def build_classifier_messages(
    envelope: Dict[str, Any],
    event_type: Optional[str],
    ticket_id: Optional[str],
    tl: TraceLogger,
) -> List[Dict[str, Any]]:
    """Build the Converse messages list fed to the intent classifier and
    entity extractors.

    For ``Ticket_Thread_Add``, reads prior turns from the DynamoDB conversation
    cache so the LLM sees the original request and every prior agent decision
    as proper alternating user/assistant turns. The user turn for the current
    event has already been persisted at the top of ``process_message``
    (strongly consistent reads guarantee it is visible here). Falls back to the
    Zoho ``get_all_threads`` path when DynamoDB has no prior turns or errors.
    When no prior turns exist anywhere under this ticket_id — Zoho can deliver a
    reply under a different ticket than the original conversation — recovers
    context from the quoted reply chain still present in the email body, and
    finally to the single-message envelope so an outage never stalls the pipeline.
    """
    envelope_messages = envelope_message(envelope)
    if event_type != "Ticket_Thread_Add" or not ticket_id:
        return envelope_messages

    try:
        items = await read_conversation(ticket_id)
    except Exception as e:
        tl.warning(
            step="DDB.CONVO_READ_FAILED",
            message="DynamoDB read failed; falling back to Zoho threads",
            data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
        )
        items = []

    # The current turn was persisted to DDB just before this runs, so `items` is
    # never empty on a Ticket_Thread_Add. Genuine prior history exists only when
    # an item predates this event (carries a different trace_id). Without this
    # check, a reply Zoho delivered under a NEW ticket_id (Zoho does not always
    # thread a reply onto the original ticket) looks like a cache hit of just the
    # current turn — masking the recovery paths below and dropping all context.
    has_prior = any(it.get("trace_id") != tl.trace_id for it in items)

    if has_prior:
        messages = items_to_converse_messages(items)
        if messages:
            messages = _ensure_envelope_user_turn(messages, envelope_messages)
            tl.info(
                step="DDB.CONVO_CACHE_HIT",
                message="Built classifier input from DynamoDB conversation cache",
                data={
                    "ticket_id": ticket_id,
                    "item_count": len(items),
                    "message_count": len(messages),
                },
            )
            return messages
        tl.info(
            step="DDB.CONVO_CACHE_HIT_EMPTY",
            message="DDB items produced no usable Converse turns; falling back to Zoho",
            data={"ticket_id": ticket_id, "item_count": len(items)},
        )
    else:
        tl.info(
            step="DDB.CONVO_NO_PRIOR_HISTORY",
            message="No prior turns cached under this ticket_id; trying Zoho then quoted chain",
            data={"ticket_id": ticket_id, "item_count": len(items)},
        )

    # Zoho threads recover a same-ticket conversation whose DDB cache went cold
    # (same ticket_id, so prior turns are present). Use it only when it actually
    # carries a prior turn — a lone current reply means nothing was recovered.
    zoho_messages = await _zoho_fallback_messages(
        envelope, ticket_id, tl, envelope_messages
    )
    if _has_prior_turn(zoho_messages):
        return zoho_messages

    # No prior turns anywhere keyed on this ticket_id: Zoho delivered the reply
    # under a different ticket than the original conversation. Recover context
    # from the quoted reply chain still present in the customer's email body.
    # When the client quoted nothing, this equals the stripped envelope — fall
    # back to whatever the Zoho path returned.
    recovered = envelope_message(envelope, include_quote=True)
    if recovered and recovered != envelope_messages:
        tl.info(
            step="DDB.CONVO_QUOTE_RECOVERY",
            message="Rebuilt context from quoted reply chain after ticket_id split",
            data={"ticket_id": ticket_id},
        )
        return recovered
    return zoho_messages or envelope_messages


def _has_prior_turn(messages: List[Dict[str, Any]]) -> bool:
    """True when ``messages`` carries context beyond the single current user
    turn. ``format_conversation_as_messages`` / ``items_to_converse_messages``
    merge consecutive same-role turns and trim to start/end on a user turn, so
    any real prior turn pushes the list past length 1; a lone reply stays at 1."""
    return len(messages) > 1


def _ensure_envelope_user_turn(
    messages: List[Dict[str, Any]],
    envelope_messages: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Defensive guard: if the prior ``write_user_turn`` failed and DDB does
    not yet contain the current customer email, splice the envelope's user
    turn in so the LLM still sees the latest request. No-op when DDB already
    has it."""
    if not envelope_messages:
        return messages
    envelope_text = envelope_messages[0]["content"][0]["text"].strip()
    if not envelope_text:
        return messages
    if messages and messages[-1].get("role") == "user":
        last_text = messages[-1]["content"][0]["text"]
        if envelope_text in last_text:
            return messages
        messages[-1]["content"][0]["text"] = last_text + "\n\n" + envelope_text
        return messages
    return messages + [{"role": "user", "content": [{"text": envelope_text}]}]


async def _zoho_fallback_messages(
    envelope: Dict[str, Any],
    ticket_id: str,
    tl: TraceLogger,
    envelope_messages: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """Original Zoho ``get_all_threads`` path. Used when DynamoDB has nothing
    cached (or errored) for a ``Ticket_Thread_Add``."""
    try:
        threads = await get_all_threads(ticket_id)
    except Exception as e:
        tl.warning(
            step="ZOHO.THREADS_FETCH_FAILED",
            message="Falling back to envelope message for classifier input",
            data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
        )
        return envelope_messages
    if not threads:
        tl.info(
            step="ZOHO.THREADS_EMPTY",
            message="get_all_threads returned no threads; using envelope message",
            data={"ticket_id": ticket_id},
        )
        return envelope_messages
    subject = as_str(as_dict(as_dict(envelope.get("payload")).get("ticket")).get("subject")) or None
    messages = format_conversation_as_messages(threads, subject=subject)
    if not messages:
        tl.info(
            step="ZOHO.THREADS_EMPTY",
            message="Zoho threads produced no usable Converse turns; using envelope message",
            data={"ticket_id": ticket_id, "thread_count": len(threads)},
        )
        return envelope_messages
    tl.info(
        step="ZOHO.THREADS_FETCHED",
        message="Built multi-turn classifier input from Zoho threads",
        data={
            "ticket_id": ticket_id,
            "thread_count": len(threads),
            "message_count": len(messages),
        },
    )
    return messages
