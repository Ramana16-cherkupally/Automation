"""Handover state management for the orchestrator pipeline.

When a pipeline failure triggers a triage notification, the ticket is marked
as *handed over* in PostgreSQL. Subsequent follow-up threads skip the entire
AI pipeline and instead alert agents directly via SES + Zoho comment.
"""

from __future__ import annotations

import html as html_lib
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import select, update

from app.config import settings
from app.db.models.zoho_ticket import Ticket
from app.db.session import async_session_factory
from app.services.aws.ses_client import send_triage_email
from app.services.logging import TraceLogger
from app.services.zoho import add_internal_comment, get_ticket_web_url


async def mark_ticket_handed_over(
    tl: TraceLogger,
    ticket_id: str,
    reason: str,
) -> None:
    """Persist the handover flag on a ticket. Called after a triage email fires
    so follow-up threads are blocked from the pipeline."""
    try:
        async with async_session_factory() as session:
            stmt = (
                update(Ticket)
                .where(Ticket.zoho_ticket_id == ticket_id)
                .values(
                    is_handed_over=True,
                    handed_over_at=datetime.now(timezone.utc),
                    handed_over_reason=reason,
                )
            )
            await session.execute(stmt)
            await session.commit()
        tl.info(
            step="HANDOVER.MARK",
            message="Marked ticket as handed over",
            data={"ticket_id": ticket_id, "reason": reason},
        )
    except Exception as e:
        tl.warning(
            step="HANDOVER.MARK_FAILED",
            message="Failed to mark ticket as handed over; follow-ups may still reach the pipeline",
            data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
        )


async def is_ticket_handed_over(ticket_id: str) -> bool:
    """Check whether a ticket has been handed over to agents."""
    try:
        async with async_session_factory() as session:
            stmt = select(Ticket.is_handed_over).where(Ticket.zoho_ticket_id == ticket_id)
            result = await session.execute(stmt)
            row = result.scalar()
            return bool(row)
    except Exception:
        # If we can't reach the DB, let the pipeline proceed — a transient
        # DB error shouldn't block ticket processing.
        return False


async def notify_followup_on_handed_over(
    tl: TraceLogger,
    ticket_id: str,
    ticket_subject: Optional[str],
    handed_over_reason: Optional[str],
    thread_content: str,
) -> None:
    """Alert agents that a handed-over ticket received a follow-up.

    Sends an SES email and posts an internal Zoho comment. Both are
    best-effort — failures are logged and swallowed.
    """
    recipients = [r.strip() for r in settings.ses_triage_recipients.split(",") if r.strip()]
    ticket_url = await get_ticket_web_url(ticket_id)

    # Clip the thread content snippet to a reasonable preview length.
    snippet = thread_content[:500] + ("..." if len(thread_content) > 500 else "") if thread_content else "(no content)"

    # ── SES email ──
    email_subject = f"New follow-up on handed-over ticket {ticket_id}"
    reason_text = handed_over_reason or "Not specified"
    text_body = (
        "A customer has replied on a ticket that was handed over for manual handling.\n\n"
        f"Ticket: {ticket_id}"
        + (f" — {ticket_subject}" if ticket_subject else "")
        + "\n"
        f"Handover reason: {reason_text}\n\n"
        f"Thread preview:\n{snippet}\n\n"
        f"Open in Zoho Desk: {ticket_url}\n\n"
        f"Reference: {tl.trace_id}"
    )
    safe_subject = html_lib.escape(ticket_subject) if ticket_subject else ""
    safe_reason = html_lib.escape(reason_text)
    safe_snippet = html_lib.escape(snippet).replace("\n", "<br>")
    safe_url = html_lib.escape(ticket_url, quote=True)
    html_body = (
        "<p>A customer has replied on a ticket that was handed over for manual handling.</p>"
        f"<p><strong>Ticket:</strong> {html_lib.escape(ticket_id)}"
        + (f" — {safe_subject}" if ticket_subject else "")
        + "</p>"
        f"<p><strong>Handover reason:</strong> {safe_reason}</p>"
        f"<p><strong>Thread preview:</strong></p>"
        f"<blockquote style='background:#f5f5f5;padding:8px;border-left:3px solid #ccc;'>{safe_snippet}</blockquote>"
        f'<p><a href="{safe_url}">Open in Zoho Desk</a></p>'
        f"<p><small>Reference: {html_lib.escape(tl.trace_id)}</small></p>"
    )
    if recipients:
        try:
            message_id = await send_triage_email(
                to_addresses=recipients,
                subject=email_subject,
                body_text=text_body,
                body_html=html_body,
            )
            tl.info(
                step="HANDOVER.FOLLOWUP_EMAIL",
                message="Sent follow-up alert email for handed-over ticket",
                data={"ticket_id": ticket_id, "to": recipients, "message_id": message_id},
            )
        except Exception as e:
            tl.warning(
                step="HANDOVER.FOLLOWUP_EMAIL_FAILED",
                message="Failed to send follow-up alert email",
                data={"ticket_id": ticket_id, "to": recipients, "error": f"{type(e).__name__}: {e}"},
            )

    # ── Zoho internal comment ──
    if not handed_over_reason:
        handed_over_reason = "Not specified"
    safe_snippet_comment = html_lib.escape(snippet).replace("\n", "<br>")
    comment_html = (
        f"<p><strong>New customer follow-up received.</strong></p>"
        f"<p>This ticket was handed over to the team due to: <em>{html_lib.escape(handed_over_reason)}</em>.</p>"
        f"<p>The pipeline will not process further messages on this ticket.</p>"
        f"<hr>"
        f"<p><strong>Thread preview:</strong></p>"
        f"<blockquote style='background:#f5f5f5;padding:8px;border-left:3px solid #ccc;'>{safe_snippet_comment}</blockquote>"
        f"<p><small>Reference: {html_lib.escape(tl.trace_id)}</small></p>"
    )
    try:
        await add_internal_comment(ticket_id, comment_html, content_type="html")
        tl.info(
            step="HANDOVER.FOLLOWUP_COMMENT",
            message="Posted follow-up internal comment on handed-over ticket",
            data={"ticket_id": ticket_id},
        )
    except Exception as e:
        tl.warning(
            step="HANDOVER.FOLLOWUP_COMMENT_FAILED",
            message="Failed to post follow-up internal comment",
            data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
        )
