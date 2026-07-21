"""Zoho Desk file-upload operations.

A reply/comment attachment is a two-step dance in Zoho Desk: first POST the
bytes to ``/api/v1/uploads`` to mint a short-lived upload id, then reference
that id via ``attachmentIds`` on the ``sendReply`` call. The id is consumed
when the reply is sent, so an upload must happen immediately before each send.
"""
from __future__ import annotations

import logging
import mimetypes
from pathlib import Path
from typing import Optional

import httpx

from app.config import settings
from app.services.zoho.auth import get_access_token

logger = logging.getLogger(__name__)


async def upload_attachment(
    file_path: str | Path,
    *,
    filename: Optional[str] = None,
    content_type: Optional[str] = None,
) -> Optional[str]:
    """Upload a local file to Zoho Desk and return its upload id.

    Wraps the Zoho Desk `Upload a file` API
    (``POST /api/v1/uploads`` — multipart ``file`` field). The returned id is
    passed as one of ``attachmentIds`` on `send_reply`.

    Best-effort: returns ``None`` (and logs a warning) on any error — a reply
    without the attachment is better than no reply at all. Refreshes the access
    token once on 401 and retries.
    """
    if not settings.zoho_desk_org_id:
        logger.warning("ZOHO_DESK_ORG_ID not configured; cannot upload attachment")
        return None

    path = Path(file_path)
    if not path.is_file():
        logger.warning("Attachment file not found, skipping upload: %s", path)
        return None

    name = filename or path.name
    ctype = content_type or mimetypes.guess_type(name)[0] or "application/octet-stream"
    try:
        data = path.read_bytes()
    except OSError as exc:
        logger.warning("Failed to read attachment %s: %s", path, exc)
        return None

    url = f"{settings.zoho_desk_base_url}/api/v1/uploads"

    for attempt in (1, 2):
        token = await get_access_token(force_refresh=(attempt == 2))
        headers = {
            "Authorization": f"Zoho-oauthtoken {token}",
            "orgId": settings.zoho_desk_org_id,
        }
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.post(
                    url,
                    headers=headers,
                    files={"file": (name, data, ctype)},
                )
        except Exception as exc:
            logger.warning("HTTP error uploading attachment %s: %s", name, exc)
            return None

        if resp.status_code == 401 and attempt == 1:
            logger.warning("Zoho Desk uploads API returned 401; refreshing token and retrying")
            continue

        if resp.is_error:
            # Zoho reports OAuth-scope rejections in the WWW-Authenticate header
            # (often with an empty body), e.g. error="insufficient_scope". The
            # uploads endpoint needs Desk.basic.CREATE — distinct from the
            # Desk.tickets.* scopes used by sendReply/comments — so a token that
            # works elsewhere can still 401 here.
            logger.warning(
                "Zoho Desk uploads API failed: status=%s www-authenticate=%r body=%s",
                resp.status_code,
                resp.headers.get("www-authenticate", ""),
                resp.text[:500],
            )
            return None

        body = resp.json() or {}
        upload_id = body.get("id")
        if upload_id is None:
            logger.warning("Zoho Desk uploads response missing 'id': %s", body)
            return None
        logger.info("Uploaded attachment %s to Zoho Desk (upload_id=%s)", name, upload_id)
        return str(upload_id)

    return None
