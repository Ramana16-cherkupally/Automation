"""Best-effort triage notifications used by the pipeline.

These helpers all swallow underlying Zoho/SES errors so a transient hiccup
in a notification channel never re-queues the SQS message (which would
re-run the upstream LLM calls).
"""
from __future__ import annotations

import html as html_lib
from typing import List, Optional

from app.config import settings
from app.services.aws.ses_client import send_triage_email
from app.services.logging import TraceLogger
from app.services.pipeline.intent import IntentClassification
from app.services.zoho import add_internal_comment, associate_tag


async def post_failure_comment(
    tl: TraceLogger,
    ticket_id: Optional[str],
    body: str,
    failure_step: str,
) -> None:
    """Best-effort agent-facing internal comment for a soft (deterministic,
    non-retryable) pipeline failure."""
    if not ticket_id:
        return
    try:
        await add_internal_comment(ticket_id, body)
        tl.info(
            step="ZOHO_COMMENT",
            message=f"Posted {failure_step} comment",
            data={"ticket_id": ticket_id},
        )
    except Exception as e:
        tl.warning(
            step="ZOHO_COMMENT",
            message=f"Failed to post {failure_step} comment",
            data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
        )


async def notify_triage_needed(
    tl: TraceLogger,
    *,
    ticket_id: Optional[str],
    ticket_subject: Optional[str],
    failure_type: str,
    reason: Optional[str],
) -> None:
    """Best-effort SES email telling agents a ticket needs manual triage."""
    if not ticket_id:
        return
    recipients = [r.strip() for r in settings.ses_triage_recipients.split(",") if r.strip()]
    if not recipients:
        return
    ticket_url = settings.zoho_ticket_url_template.format(ticket_id=ticket_id)
    email_subject = f"Triage needed: ticket {ticket_id} ({failure_type})"
    text_body = (
        "A ticket needs manual triage.\n\n"
        f"Ticket: {ticket_id}"
        + (f" — {ticket_subject}" if ticket_subject else "")
        + "\n"
        f"Type: {failure_type}\n"
        f"Reason: {reason or 'No additional details provided.'}\n\n"
        f"Open in Zoho Desk: {ticket_url}\n\n"
        f"Reference: {tl.trace_id}"
    )
    safe_subject = html_lib.escape(ticket_subject) if ticket_subject else ""
    safe_reason = html_lib.escape(reason or "No additional details provided.")
    safe_url = html_lib.escape(ticket_url, quote=True)
    html_body = (
        "<p>A ticket needs manual triage.</p>"
        f"<p><strong>Ticket:</strong> {html_lib.escape(ticket_id)}"
        + (f" — {safe_subject}" if ticket_subject else "")
        + "</p>"
        f"<p><strong>Type:</strong> {failure_type}</p>"
        f"<p><strong>Reason:</strong> {safe_reason}</p>"
        f'<p><a href="{safe_url}">Open in Zoho Desk</a></p>'
        f"<p><small>Reference: {html_lib.escape(tl.trace_id)}</small></p>"
    )
    try:
        message_id = await send_triage_email(
            to_addresses=recipients,
            subject=email_subject,
            body_text=text_body,
            body_html=html_body,
        )
        tl.info(
            step="SES_SEND",
            message=f"Sent {failure_type} triage email",
            data={"ticket_id": ticket_id, "to": recipients, "message_id": message_id},
        )
    except Exception as e:
        tl.warning(
            step="SES_SEND",
            message=f"Failed to send {failure_type} triage email",
            data={"ticket_id": ticket_id, "to": recipients, "error": f"{type(e).__name__}: {e}"},
        )


async def tag_ticket_with_intents(
    tl: TraceLogger,
    ticket_id: Optional[str],
    classification: IntentClassification,
) -> None:
    """Best-effort tag of a ticket with the LLM-derived intent tags."""
    if not ticket_id:
        return
    tags: List[str] = []
    seen: set[str] = set()
    for r in classification.results:
        for t in r.tags:
            if t and t not in seen:
                seen.add(t)
                tags.append(t)
    if not tags:
        return
    try:
        await associate_tag(ticket_id, tags)
        tl.info(
            step="ZOHO_TAG",
            message="Tagged ticket with intent tags",
            data={"ticket_id": ticket_id, "tags": tags},
        )
    except Exception as e:
        tl.warning(
            step="ZOHO_TAG",
            message="Failed to tag ticket with intent tags",
            data={"ticket_id": ticket_id, "tags": tags, "error": f"{type(e).__name__}: {e}"},
        )
