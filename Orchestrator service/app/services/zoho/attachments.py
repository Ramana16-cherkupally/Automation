"""Zoho Desk inbound-attachment fetch.

Counterpart to :mod:`app.services.zoho.uploads` (which handles *outbound* reply
attachments). Here we read what a customer sent, which arrives in TWO shapes:

* **File attachments** — listed in the ``attachments`` array on the thread-detail
  response, each entry carrying ``id``, ``name``, ``size`` and a download
  ``href``. We download via that ``href`` rather than hand-constructing a path.

* **Inline body images** (e.g. a screenshot pasted into a Gmail mail that is then
  forwarded to Zoho Desk) — these are NOT registered as attachments: they are
  absent from the ``attachments`` array and ``hasAttach`` stays false. They
  appear only as ``<img src=".../inlineImages/...">`` URLs inside the thread
  ``content`` HTML, and are downloaded from that URL with the same auth. The
  ``inlineImages`` URL carries a short-lived ``et`` token, so it must be read
  from a freshly fetched thread detail and downloaded promptly.

Best-effort throughout: any error returns ``[]`` / ``None`` so a flaky
attachment never blocks message processing — degrade to the text-only behavior
the pipeline had before this feature.
"""
from __future__ import annotations

import html
import logging
import re
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, cast

import httpx

from app.config import settings
from app.services.zoho.auth import get_access_token
from app.services.zoho.threads import _zoho_get_json

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class AttachmentMeta:
    """A customer-sent attachment on a Zoho Desk thread."""

    id: str
    name: str
    size: int
    content_type: str
    href: Optional[str]


def attachments_from_thread_detail(detail: Dict[str, Any]) -> List[AttachmentMeta]:
    """Parse the ``attachments`` array off a Zoho Desk thread-detail response.

    Pure function (no I/O) so the fallback path — which already holds the thread
    detail from ``get_all_threads`` — can reuse it without a second fetch.
    """
    raw_any: Any = detail.get("attachments") or []
    if not isinstance(raw_any, list):
        return []
    out: List[AttachmentMeta] = []
    for item in raw_any:
        if not isinstance(item, dict):
            continue
        att_id = item.get("id")
        if not att_id:
            continue
        name = str(item.get("name") or item.get("fileName") or f"attachment-{att_id}")
        try:
            size = int(item.get("size") or 0)
        except (TypeError, ValueError):
            size = 0
        out.append(
            AttachmentMeta(
                id=str(att_id),
                name=name,
                size=size,
                content_type=str(item.get("contentType") or item.get("type") or ""),
                href=(str(item["href"]) if item.get("href") else None),
            )
        )
    return out


# Inline body images surface only as <img src=".../inlineImages/..."> in the
# thread HTML (see module docstring). Match the tag, then pull src/alt out of it.
_IMG_TAG_RE = re.compile(r"<img\b[^>]*>", re.IGNORECASE)
_IMG_SRC_RE = re.compile(r'\bsrc\s*=\s*"([^"]*)"', re.IGNORECASE)
_IMG_ALT_RE = re.compile(r'\balt\s*=\s*"([^"]*)"', re.IGNORECASE)


def inline_images_from_thread_detail(detail: Dict[str, Any]) -> List[AttachmentMeta]:
    """Parse Gmail-forwarded inline body images out of a thread's HTML content.

    Zoho does not register these as attachments, so they never appear in
    :func:`attachments_from_thread_detail`. Each ``<img src=".../inlineImages/...">``
    becomes an :class:`AttachmentMeta` so it flows through the same
    download/extract path. ``size`` is unknown (0) — Zoho does not advertise it
    inline — and ``content_type`` defaults to ``image/png`` (the extractor sniffs
    the real bytes via Textract regardless).
    """
    content = detail.get("content")
    if not isinstance(content, str) or "inlineImages" not in content:
        return []
    base = settings.zoho_desk_base_url or ""
    out: List[AttachmentMeta] = []
    seen: set = set()
    for idx, tag in enumerate(_IMG_TAG_RE.findall(content), start=1):
        src_match = _IMG_SRC_RE.search(tag)
        if not src_match:
            continue
        src = html.unescape(src_match.group(1)).strip()
        if "inlineImages" not in src or src in seen:
            continue
        seen.add(src)
        href = src if src.startswith("http") else f"{base}{src}"
        alt_match = _IMG_ALT_RE.search(tag)
        name = (alt_match.group(1).strip() if alt_match else "") or f"inline-image-{idx}.png"
        out.append(
            AttachmentMeta(
                id=f"inline-{idx}",
                name=name,
                size=0,
                content_type="image/png",
                href=href,
            )
        )
    return out


async def fetch_thread_detail(
    ticket_id: str, thread_id: str
) -> Optional[Dict[str, Any]]:
    """Fetch a Zoho Desk thread-detail response (with plain text + content HTML).

    Returns ``None`` on any error. Carries both the ``attachments`` array and the
    ``content`` HTML, so a single fetch covers file attachments and inline images.
    """
    if not (ticket_id and thread_id and settings.zoho_desk_org_id):
        return None
    detail_url = (
        f"{settings.zoho_desk_base_url}/api/v1/tickets/"
        f"{ticket_id}/threads/{thread_id}"
    )
    return await _zoho_get_json(detail_url, params={"include": "plainText"})


async def download_attachment(att: AttachmentMeta) -> Optional[bytes]:
    """Download an attachment's bytes via its ``href``. ``None`` on any error.

    Skips downloads above ``attachment_max_bytes`` based on the advertised size
    (a second guard on the streamed length defends against a wrong/zero size).
    """
    if not att.href:
        logger.warning("Attachment %s has no href; cannot download", att.id)
        return None
    if att.size and att.size > settings.attachment_max_bytes:
        logger.info(
            "Skipping oversized attachment %s (%d bytes > cap %d)",
            att.name, att.size, settings.attachment_max_bytes,
        )
        return None

    for attempt in (1, 2):
        token = await get_access_token(force_refresh=(attempt == 2))
        headers: Dict[str, str] = {
            "Authorization": f"Zoho-oauthtoken {token}",
            "orgId": cast(str, settings.zoho_desk_org_id),
        }
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.get(att.href, headers=headers)
        except Exception as exc:
            logger.warning("HTTP error downloading attachment %s: %s", att.name, exc)
            return None

        if resp.status_code == 401 and attempt == 1:
            continue
        if resp.is_error:
            logger.warning(
                "Zoho attachment download failed: name=%s status=%s",
                att.name, resp.status_code,
            )
            return None

        data = resp.content
        if len(data) > settings.attachment_max_bytes:
            logger.info(
                "Skipping attachment %s after download (%d bytes > cap %d)",
                att.name, len(data), settings.attachment_max_bytes,
            )
            return None
        return data
    return None
