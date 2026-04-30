import asyncio
import logging
import time
from typing import List, Optional

import httpx

from app.config import settings

logger = logging.getLogger(__name__)

_access_token: Optional[str] = None
_expires_at: float = 0.0
_token_lock = asyncio.Lock()

# Refresh a bit before actual expiry to avoid using a token that expires mid-flight.
_EXPIRY_SKEW_SECONDS = 60


async def _refresh_access_token() -> str:
    """Mint a fresh access token from the long-lived refresh token."""
    global _access_token, _expires_at

    url = f"{settings.zoho_accounts_base_url}/oauth/v2/token"
    params = {
        "refresh_token": settings.zoho_desk_refresh_token,
        "client_id": settings.zoho_desk_client_id,
        "client_secret": settings.zoho_desk_client_secret,
        "grant_type": "refresh_token",
    }

    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.post(url, params=params)
        resp.raise_for_status()
        data = resp.json()

    if "access_token" not in data:
        raise RuntimeError(f"Zoho OAuth response missing access_token: {data}")

    _access_token = data["access_token"]
    expires_in = int(data.get("expires_in", 3600))
    _expires_at = time.time() + expires_in - _EXPIRY_SKEW_SECONDS
    logger.info("Refreshed Zoho Desk access token (expires_in=%ss)", expires_in)
    return _access_token


async def _get_access_token(force_refresh: bool = False) -> str:
    """Return a cached access token, refreshing if expired or forced."""
    async with _token_lock:
        if force_refresh or _access_token is None or time.time() >= _expires_at:
            return await _refresh_access_token()
        return _access_token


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
        token = await _get_access_token(force_refresh=(attempt == 2))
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
