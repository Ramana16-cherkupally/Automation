"""Zoho Desk ticket-detail operations."""
from __future__ import annotations

import logging
from typing import Any, Dict, Optional

import httpx

from app.config import settings
from app.services.zoho.auth import get_access_token

logger = logging.getLogger(__name__)


async def get_ticket(ticket_id: str) -> Optional[Dict[str, Any]]:
    """Fetch a Zoho Desk ticket (``GET /api/v1/tickets/{id}``).

    Returns the parsed ticket object, or ``None`` if it cannot be retrieved.
    Refreshes the access token once on 401 and retries; all other errors are
    logged and swallowed, since callers treat this as best-effort.
    """
    if not settings.zoho_desk_org_id:
        logger.warning("ZOHO_DESK_ORG_ID is not configured; cannot fetch ticket %s", ticket_id)
        return None

    url = f"{settings.zoho_desk_base_url}/api/v1/tickets/{ticket_id}"
    for attempt in (1, 2):
        token = await get_access_token(force_refresh=(attempt == 2))
        headers = {
            "Authorization": f"Zoho-oauthtoken {token}",
            "orgId": settings.zoho_desk_org_id,
        }
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.get(url, headers=headers)
        except Exception as e:
            logger.warning("Zoho Desk getTicket request failed for %s: %s", ticket_id, e)
            return None

        if resp.status_code == 401 and attempt == 1:
            logger.warning("Zoho Desk getTicket returned 401; refreshing token and retrying")
            continue

        if resp.is_error:
            logger.warning(
                "Zoho Desk getTicket failed: status=%s body=%r", resp.status_code, resp.text
            )
            return None

        try:
            return resp.json()
        except Exception as e:
            logger.warning("Zoho Desk getTicket returned non-JSON for %s: %s", ticket_id, e)
            return None
    return None


async def get_ticket_web_url(ticket_id: str) -> str:
    """Return the department-correct agent URL for a ticket.

    Prefers the authoritative ``webUrl`` returned by Zoho, which embeds the
    ticket's real department slug and therefore works for tickets in any
    department. Falls back to ``settings.zoho_ticket_url_template`` if the API
    is unavailable or the field is missing — the template's department slug may
    be wrong, but a link is better than none in a best-effort notification.
    """
    ticket = await get_ticket(ticket_id)
    if ticket:
        web_url = ticket.get("webUrl")
        if isinstance(web_url, str) and web_url:
            return web_url
    return settings.zoho_ticket_url_template.format(ticket_id=ticket_id)
