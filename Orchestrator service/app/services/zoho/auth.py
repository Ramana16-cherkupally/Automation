"""Zoho Desk OAuth — refresh-token grant with an in-process token cache.

A single access token is cached at module scope and minted on demand. All
callers share it through `get_access_token()`; concurrent refreshers are
serialised by `_token_lock` so we don't trigger N parallel refreshes when
many requests hit at the same time after expiry.
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Optional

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
    params: dict[str, str | None] = {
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

    token: str = data["access_token"]
    _access_token = token
    expires_in = int(data.get("expires_in", 3600))
    _expires_at = time.time() + expires_in - _EXPIRY_SKEW_SECONDS
    logger.info("Refreshed Zoho Desk access token (expires_in=%ss)", expires_in)
    return token


async def get_access_token(force_refresh: bool = False) -> str:
    """Return a cached access token, refreshing if expired or forced."""
    async with _token_lock:
        if force_refresh or _access_token is None or time.time() >= _expires_at:
            return await _refresh_access_token()
        return _access_token
