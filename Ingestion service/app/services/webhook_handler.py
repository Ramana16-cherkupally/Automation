from __future__ import annotations

import email.utils
import logging
import re
from typing import Dict, Any, Optional, TYPE_CHECKING

from bs4 import BeautifulSoup # type: ignore
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Ticket, TicketThread
from app.services.aws.sqs_client import send_message as sqs_send_message

if TYPE_CHECKING:
    from app.services.logging.trace_logger import TraceLogger

logger = logging.getLogger(__name__)


# Inline formatting tags whose text must stay attached to the surrounding
# words. get_text(separator="\n") inserts a line break between every element,
# so an inline tag mid-word — e.g. an ordinal superscript in "29<sup>th</sup>
# June" — would otherwise split into "29\nth\nJune" and corrupt downstream
# date/number parsing. Block-level tags keep their newline so structure (table
# rows, paragraphs) is preserved.
_INLINE_TAGS = [
    "a", "abbr", "b", "big", "cite", "code", "em", "font", "i", "mark",
    "q", "s", "small", "span", "strike", "strong", "sub", "sup", "tt", "u",
]


def strip_html(html: str) -> str:
    """Strip HTML tags and return plain text, keeping block structure as
    newlines while preserving inline runs (superscript ordinals, bold
    fragments, etc.) attached to their surrounding words."""
    if not html:
        return html
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup.find_all(_INLINE_TAGS):
        tag.unwrap()
    # Merge the now-adjacent text nodes so get_text doesn't split them.
    soup.smooth()
    return soup.get_text(separator="\n", strip=True)


# Gmail-forwarded inline body images are NOT saved as Zoho Desk attachments
# (they are absent from the thread's `attachments` array and `hasAttach` stays
# false); they appear only as `<img src=".../inlineImages/...">` in the thread
# HTML. Flag their presence so the orchestrator knows to fetch + OCR them even
# though the attachment hint is false.
_INLINE_IMG_RE = re.compile(r"<img\b[^>]*inlineImages", re.IGNORECASE)


def _has_inline_images(html_content: str) -> bool:
    """True if the raw thread HTML contains a Zoho inline-image ``<img>`` tag."""
    return bool(html_content) and bool(_INLINE_IMG_RE.search(html_content))


def _parse_address_header(value: str | None) -> list[str]:
    """Parse comma-separated RFC 5322 address list into bare emails."""
    if not value:
        return []
    parsed = email.utils.getaddresses([value])
    return [addr.strip() for name, addr in parsed if addr and addr.strip()]


# Supported eventType values from Zoho Desk
EVENT_TICKET_ADD = "Ticket_Add"
EVENT_TICKET_THREAD_ADD = "Ticket_Thread_Add"


async def process_zoho_webhook(
    event: Dict[str, Any],
    db: AsyncSession,
    tl: Optional[TraceLogger] = None,
) -> Dict[str, Any]:
    """
    Process a single Zoho Desk webhook event.

    Args:
        event: A single event object from the Zoho Desk webhook payload array.
               Expected fields: eventType, payload, eventTime, orgId
        db: Async database session
        tl: TraceLogger instance for structured logging

    Returns:
        Dictionary with processing result
    """
    try:
        event_type: str = event.get("eventType", "")
        payload: Dict[str, Any] = event.get("payload", {})
        org_id: str = event.get("orgId", "")

        logger.info(f"Processing Zoho Desk event: eventType={event_type}, orgId={org_id}")

        if event_type == EVENT_TICKET_ADD:
            result = await handle_ticket_add(payload, db, tl)
            logger.debug(f"Ticket_Add result: {result}")
            return result

        if event_type == EVENT_TICKET_THREAD_ADD:
            result = await handle_thread_add(payload, db, tl)
            logger.debug(f"Ticket_Thread_Add result: {result}")
            return result

        logger.warning(f"Unsupported eventType: {event_type}")
        return {
            "success": False,
            "message": f"Unsupported eventType: {event_type}"
        }

    except Exception as e:
        logger.error(f"Error processing webhook event: {str(e)}", exc_info=True)
        if tl:
            # Logged inside the except block so the TraceLogger snapshots the
            # traceback into the S3 trace — the success=False dict returned to
            # the route carries only the message.
            tl.error(
                step="PROCESS_EVENT",
                message="Exception while processing webhook event",
                data={"error": f"{type(e).__name__}: {e}"},
            )
        return {
            "success": False,
            "message": f"Error processing webhook event: {str(e)}"
        }


async def handle_ticket_add(
    payload: Dict[str, Any],
    db: AsyncSession,
    tl: Optional[TraceLogger] = None,
) -> Dict[str, Any]:
    """
    Handle Ticket_Add event — a new ticket was created.
    Persists the ticket to the database.
    """
    trace_id = tl.trace_id if tl else ""
    try:
        ticket_id: str = payload.get("id", "")
        subject: str = payload.get("subject", "")
        contact: Dict[str, Any] = payload.get("contact", {})
        first_thread: Dict[str, Any] = payload.get("firstThread", {})

        customer_email: str = payload.get("email", "") or contact.get("email", "")
        customer_name: str = contact.get("lastName", "") or contact.get("firstName", "")
        channel: str = payload.get("channel", "")
        department_id: str = payload.get("departmentId", "")
        ticket_number: str = payload.get("ticketNumber", "")
        thread_content: str = first_thread.get("content", "")
        thread_summary: str = first_thread.get("summary", "")

        thread_to: list[str] = _parse_address_header(first_thread.get("to", ""))
        thread_cc: list[str] = _parse_address_header(first_thread.get("cc", ""))
        secondary_contacts: list[str] = [
            c.get("email") for c in payload.get("secondaryContacts", [])
            if isinstance(c, dict) and c.get("email")
        ]

        logger.info(
            f"New ticket created: id={ticket_id}, ticketNumber={ticket_number}, "
            f"subject={subject}, email={customer_email}, channel={channel}"
        )

        ticket = Ticket(
            zoho_ticket_id=ticket_id,
            ticket_number=ticket_number,
            subject=subject,
            customer_email=customer_email,
            customer_name=customer_name,
            channel=channel,
            department_id=department_id,
            thread_content=thread_content,
            thread_summary=thread_summary,
        )
        db.add(ticket)
        await db.flush()

        logger.info(f"Ticket {ticket_id} persisted to database")

        first_thread_author: Dict[str, Any] = first_thread.get("author", {})

        sqs_payload: Dict[str, Any] = {
            "event_type": EVENT_TICKET_ADD,
            "trace_id": trace_id,
            "ticket_id": ticket_id,
            "channel": channel,
            "thread_to": thread_to,
            "thread_cc": thread_cc,
            "secondary_contacts": secondary_contacts,
            "author": {
                "email": first_thread_author.get("email", "") or customer_email,
                "name": first_thread_author.get("name", "") or customer_name,
                "type": first_thread_author.get("type", ""),
            },
            "message": {
                "content": strip_html(thread_content),
                "summary": thread_summary,
            },
            # Carry the first thread's id (+ attachment/inline hints) so the
            # orchestrator can fetch this thread's attachments and inline body
            # images for OCR enrichment.
            "thread": {
                "thread_id": first_thread.get("id", ""),
                "has_attach": first_thread.get("hasAttach"),
                "has_inline": _has_inline_images(thread_content),
            },
            "ticket": {
                "ticket_number": ticket_number,
                "subject": subject,
                "department_id": department_id,
            },
        }

        if tl:
            tl.info(step="SQS_SEND", message="Sending Ticket_Add event to SQS", data={"ticket_id": ticket_id})

        message_id = await sqs_send_message(sqs_payload)

        if tl:
            tl.info(step="SQS_SEND", message="SQS message sent", data={"ticket_id": ticket_id, "message_id": message_id})

        return {
            "success": True,
            "message": f"Ticket {ticket_id} ingested successfully",
            "ticket_id": ticket_id,
            "event_type": EVENT_TICKET_ADD,
            "data": {
                "ticket_id": ticket_id,
                "ticket_number": ticket_number,
                "subject": subject,
                "email": customer_email,
                "customer_name": customer_name,
                "channel": channel,
                "department_id": department_id,
                "thread_summary": thread_summary,
                "thread_content": thread_content,
            }
        }

    except Exception as e:
        logger.error(f"Error handling Ticket_Add: {str(e)}", exc_info=True)
        return {
            "success": False,
            "message": f"Error handling Ticket_Add: {str(e)}"
        }


async def handle_thread_add(
    payload: Dict[str, Any],
    db: AsyncSession,
    tl: Optional[TraceLogger] = None,
) -> Dict[str, Any]:
    """
    Handle Ticket_Thread_Add event — a customer replied on an existing ticket.
    Persists the thread to the database.
    """
    trace_id = tl.trace_id if tl else ""
    try:
        thread_id: str = payload.get("id", "")
        ticket_id: str = payload.get("ticketId", "")
        author: Dict[str, Any] = payload.get("author", {})

        direction: str = payload.get("direction", "")
        channel: str = payload.get("channel", "")
        content: str = payload.get("content", "")
        summary: str = payload.get("summary", "")
        author_email: str = author.get("email", "")
        author_name: str = author.get("name", "")
        author_type: str = author.get("type", "")

        # Zoho's Ticket_Thread_Add payload carries ONLY the new thread — no
        # `firstThread`, no `secondaryContacts`. Recipient resolution happens
        # downstream in the orchestrator (which fetches the ticket's full
        # thread history from Zoho Desk).

        logger.info(
            f"New thread on ticket: ticketId={ticket_id}, threadId={thread_id}, "
            f"direction={direction}, authorType={author_type}, email={author_email}"
        )

        # Zoho occasionally double-fires the same Ticket_Thread_Add webhook
        # (and Gmail filter loops can cause the same effect). Short-circuit
        # before the SQS send so the orchestrator never sees the duplicate.
        existing_id = (
            await db.execute(
                select(TicketThread.id).where(TicketThread.zoho_thread_id == thread_id)
            )
        ).scalar_one_or_none()
        if existing_id is not None:
            logger.info(
                f"Duplicate Ticket_Thread_Add ignored: threadId={thread_id}, "
                f"ticketId={ticket_id} (already persisted as id={existing_id})"
            )
            if tl:
                tl.info(
                    step="DEDUP_SKIP",
                    message="Duplicate Ticket_Thread_Add ignored",
                    data={"ticket_id": ticket_id, "thread_id": thread_id, "existing_row_id": existing_id},
                )
            return {
                "success": True,
                "duplicate": True,
                "message": f"Thread {thread_id} on ticket {ticket_id} already ingested; skipped",
                "ticket_id": ticket_id,
                "event_type": EVENT_TICKET_THREAD_ADD,
                "data": {"thread_id": thread_id, "ticket_id": ticket_id},
            }

        thread = TicketThread(
            zoho_thread_id=thread_id,
            zoho_ticket_id=ticket_id,
            trace_id=trace_id or None,
            direction=direction,
            channel=channel,
            author_email=author_email,
            author_name=author_name,
            author_type=author_type,
            content=content,
            summary=summary,
        )
        db.add(thread)
        await db.flush()

        logger.info(f"Thread {thread_id} on ticket {ticket_id} persisted to database")

        sqs_payload: Dict[str, Any] = {
            "event_type": EVENT_TICKET_THREAD_ADD,
            "trace_id": trace_id,
            "ticket_id": ticket_id,
            "channel": channel,
            "author": {
                "email": author_email,
                "name": author_name,
                "type": author_type,
            },
            "message": {
                "content": strip_html(content),
                "summary": summary,
            },
            "thread": {
                "thread_id": thread_id,
                "direction": direction,
                "has_attach": payload.get("hasAttach"),
                "has_inline": _has_inline_images(content),
            },
        }

        if tl:
            tl.info(step="SQS_SEND", message="Sending Ticket_Thread_Add event to SQS", data={"ticket_id": ticket_id, "thread_id": thread_id})

        message_id = await sqs_send_message(sqs_payload)

        if tl:
            tl.info(step="SQS_SEND", message="SQS message sent", data={"ticket_id": ticket_id, "thread_id": thread_id, "message_id": message_id})

        return {
            "success": True,
            "message": f"Thread {thread_id} on ticket {ticket_id} ingested successfully",
            "ticket_id": ticket_id,
            "event_type": EVENT_TICKET_THREAD_ADD,
            "data": {
                "thread_id": thread_id,
                "ticket_id": ticket_id,
                "direction": direction,
                "channel": channel,
                "author_email": author_email,
                "author_name": author_name,
                "author_type": author_type,
                "summary": summary,
                "content": content,
            }
        }

    except Exception as e:
        logger.error(f"Error handling Ticket_Thread_Add: {str(e)}", exc_info=True)
        return {
            "success": False,
            "message": f"Error handling Ticket_Thread_Add: {str(e)}"
        }
