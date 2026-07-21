"""Zoho Desk ticket-reply (customer-facing email) operations."""
from __future__ import annotations

import logging
from typing import Optional, Sequence

import httpx

from app.config import settings
from app.services.zoho.auth import get_access_token

logger = logging.getLogger(__name__)


async def send_reply(
    ticket_id: str,
    *,
    to_email: str,
    content: str,
    content_type: str = "html",
    cc_emails: Optional[Sequence[str]] = None,
    bcc_emails: Optional[Sequence[str]] = None,
    from_email: Optional[str] = None,
    channel: str = "EMAIL",
    in_reply_to_thread_id: Optional[str] = None,
    attachment_ids: Optional[Sequence[str]] = None,
) -> None:
    """Send a customer-facing email reply on a Zoho Desk ticket.

    Wraps the Zoho Desk `sendReply` API
    (https://desk.zoho.com/DeskAPIDocument#Tickets#Tickets_SendReply).

    `from_email` defaults to `settings.zoho_reply_from_email_address` and must
    be a verified agent email in Zoho Desk for the ticket's department.
    Raises `RuntimeError` if the from-address is not configured.

    `attachment_ids` are upload ids minted by `upload_attachment`
    (`POST /api/v1/uploads`); they are forwarded as Zoho's `attachmentIds` so
    the uploaded files ride along with the email.

    Refreshes the access token once on 401 and retries; all other errors
    propagate so the caller can decide whether to swallow or re-queue.
    """
    if not settings.zoho_desk_org_id:
        raise RuntimeError("ZOHO_DESK_ORG_ID is not configured")
    sender = from_email or settings.zoho_reply_from_email_address
    if not sender:
        raise RuntimeError("ZOHO_REPLY_FROM_EMAIL_ADDRESS is not configured")
    if not to_email:
        raise RuntimeError("send_reply requires a non-empty to_email")

    url = f"{settings.zoho_desk_base_url}/api/v1/tickets/{ticket_id}/sendReply"
    payload: dict[str, object] = {
        "channel": channel,
        "fromEmailAddress": sender,
        "to": to_email,
        "contentType": content_type,
        "content": content,
        "isForward": False,
    }
    if in_reply_to_thread_id:
        payload["inReplyToThreadId"] = in_reply_to_thread_id
    if cc_emails:
        payload["cc"] = ",".join(e for e in cc_emails if e)
    if bcc_emails:
        payload["bcc"] = ",".join(e for e in bcc_emails if e)
    if attachment_ids:
        ids = [str(a) for a in attachment_ids if a]
        if ids:
            payload["attachmentIds"] = ids

    for attempt in (1, 2):
        token = await get_access_token(force_refresh=(attempt == 2))
        headers: dict[str, str] = {
            "Authorization": f"Zoho-oauthtoken {token}",
            "orgId": settings.zoho_desk_org_id,
            "Content-Type": "application/json",
        }
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(url, json=payload, headers=headers)

        if resp.status_code == 401 and attempt == 1:
            logger.warning("Zoho Desk sendReply returned 401; refreshing token and retrying")
            continue

        if resp.is_error:
            raise RuntimeError(
                f"Zoho Desk sendReply failed: status={resp.status_code} body={resp.text!r}"
            )

        logger.info("Sent customer reply on ticket %s to %s", ticket_id, to_email)
        return
