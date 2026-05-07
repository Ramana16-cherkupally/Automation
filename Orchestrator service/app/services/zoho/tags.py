"""Zoho Desk ticket-tag operations."""
from __future__ import annotations

import logging
from typing import List

import httpx

from app.config import settings
from app.services.zoho.auth import get_access_token

logger = logging.getLogger(__name__)


async def associate_tag(ticket_id: str, tag_names: List[str]) -> None:
    """Attach one or more tags to a Zoho Desk ticket.

    Refreshes the access token once on 401 and retries. All other errors propagate
    so the caller can decide whether to swallow or re-queue.
    """
    if not settings.zoho_desk_org_id:
        raise RuntimeError("ZOHO_DESK_ORG_ID is not configured")

    url = f"{settings.zoho_desk_base_url}/api/v1/tickets/{ticket_id}/associateTag"
    payload = {"tags": tag_names}

    for attempt in (1, 2):
        token = await get_access_token(force_refresh=(attempt == 2))
        headers = {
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
                f"Zoho Desk associateTag failed: status={resp.status_code} "
                f"body={resp.text!r} sent_payload={payload!r}"
            )

        logger.info("Associated tags %s to ticket %s", tag_names, ticket_id)
        return
