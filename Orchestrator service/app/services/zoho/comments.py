"""Zoho Desk ticket-comment operations."""
from __future__ import annotations

import logging

import httpx

from app.config import settings
from app.services.zoho.auth import get_access_token

logger = logging.getLogger(__name__)


async def add_internal_comment(
    ticket_id: str,
    content: str,
    *,
    content_type: str = "plainText",
) -> None:
    """Post an agent-only (non-public) comment on a Zoho Desk ticket.

    `content_type` is forwarded to Zoho's `contentType` field — pass "html" to
    post a rich-text comment (Zoho renders a sanitised subset in the agent UI).

    Refreshes the access token once on 401 and retries. All other errors propagate
    so the caller can decide whether to swallow or re-queue.
    """
    if not settings.zoho_desk_org_id:
        raise RuntimeError("ZOHO_DESK_ORG_ID is not configured")

    url = f"{settings.zoho_desk_base_url}/api/v1/tickets/{ticket_id}/comments"
    payload: dict[str, str | bool] = {
        "isPublic": False,
        "contentType": content_type,
        "content": content,
    }

    for attempt in (1, 2):
        token = await get_access_token(force_refresh=(attempt == 2))
        headers: dict[str, str] = {
            "Authorization": f"Zoho-oauthtoken {token}",
            "orgId": settings.zoho_desk_org_id,
            "Content-Type": "application/json",
        }

        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(url, json=payload, headers=headers)

        if resp.status_code == 401 and attempt == 1:
            logger.warning("Zoho Desk returned 401; refreshing token and retrying")
            continue

        if resp.is_error:
            raise RuntimeError(
                f"Zoho Desk add comment failed: status={resp.status_code} "
                f"body={resp.text!r}"
            )

        logger.info("Posted internal comment to ticket %s", ticket_id)
        return
