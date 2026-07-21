"""Zoho Desk ticket-thread operations."""
from __future__ import annotations

import asyncio
import email.utils
import html
import logging
import re
from typing import Any, Dict, List, Optional, cast

import httpx
from email_reply_parser import EmailReplyParser
from app.config import settings
from app.services.zoho.auth import get_access_token

logger = logging.getLogger(__name__)

_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"[ \t]+")

# `email-reply-parser`'s quote-header regex is line-anchored (`On.*wrote:$`),
# but the inbound body often arrives with the header SPLIT across multiple
# lines — Zoho's HTML stripper drops newlines around the sender's mailto
# anchor, producing e.g. ``On Wed, 20 May 2026 at 22:12, AI Assistant <\n
# support@example.com\n> wrote:``. We pre-normalize by detecting the header
# even when it spans lines, then collapse it back onto a single line so the
# library's line-by-line scanner picks it up.
_INLINE_QUOTE_HEADER_RE = re.compile(
    r"(?<!\S)(On\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|\d)[\s\S]{1,300}?\bwrote:)",
)


def _normalize_quote_header(match: "re.Match[str]") -> str:
    """Collapse internal whitespace inside a matched ``On ... wrote:`` header
    onto a single line and wrap with newlines so the line-anchored parser
    downstream recognises it."""
    header = re.sub(r"\s+", " ", match.group(1))
    return f"\n{header}\n"


# `email-reply-parser` treats ANY line matching its header regex
# (``From:``/``Sent:``/``To:``/``Subject:``) as the start of a quoted-message
# header block and hides everything after it. Flight requests legitimately use
# ``From:`` / ``To:`` as ROUTE labels (e.g. "From: Jharsuguda" / "To: Hyderabad"),
# which collide with this and get the whole itinerary amputated. A genuine quoted
# Outlook header block always also carries ``Sent:`` or ``Subject:``; route labels
# never do. We mask any From:/To:/Subject:/Sent: header line that is NOT part of a
# block containing a strong (Sent:/Subject:) header so the parser ignores it, then
# drop the sentinel from the result.
_HEADER_LINE_RE = re.compile(r"^\*?(From|Sent|To|Subject):\*? .+")
_STRONG_HEADER_LINE_RE = re.compile(r"^\*?(Sent|Subject):\*? .+")
_HEADER_MASK = "​"  # zero-width space; defeats the parser's `^` anchor


def _mask_route_label_headers(text: str) -> str:
    """Prefix a zero-width sentinel onto ``From:``/``To:`` header lines that are
    route labels rather than a genuine quoted-email header block.

    A contiguous run of header lines is a real quoted header only when it
    contains a ``Sent:`` or ``Subject:`` line; otherwise (bare From:/To:) it is
    treated as itinerary content and masked so the downstream parser leaves it
    in place.
    """
    lines = text.split("\n")
    is_header = [bool(_HEADER_LINE_RE.match(ln)) for ln in lines]
    is_strong = [bool(_STRONG_HEADER_LINE_RE.match(ln)) for ln in lines]
    i, n = 0, len(lines)
    while i < n:
        if not is_header[i]:
            i += 1
            continue
        j = i
        while j < n and is_header[j]:
            j += 1
        if not any(is_strong[k] for k in range(i, j)):
            for k in range(i, j):
                lines[k] = _HEADER_MASK + lines[k]
        i = j
    return "\n".join(lines)


def extract_latest_reply(text: str) -> str:
    """Return only the bare new reply, stripping any quoted-prior-message tail.

    Pre-normalizes Gmail-style ``On <date>, <sender> wrote:`` headers — even
    when split across multiple lines by upstream HTML stripping — onto a
    single line, masks ``From:``/``To:`` route labels so they are not mistaken
    for a quoted header (see :func:`_mask_route_label_headers`), then runs
    `email-reply-parser` which additionally handles Outlook
    ``-----Original Message-----`` / ``From: ... Sent: ...`` blocks, long
    underscore separators, and lines leading with ``>``. If the parser collapses
    everything to empty (rare — happens when the whole body reads as quoted) or
    raises, fall back to the original text so the turn is never dropped.
    """
    if not text:
        return text
    normalized = _INLINE_QUOTE_HEADER_RE.sub(_normalize_quote_header, text)
    normalized = _mask_route_label_headers(normalized)
    try:
        stripped = EmailReplyParser.parse_reply(normalized).strip()
    except Exception:
        return text
    return stripped.replace(_HEADER_MASK, "") or text


def _html_to_text(value: str) -> str:
    """Strip HTML tags and decode entities. Lightweight stdlib-only fallback so
    the orchestrator doesn't need bs4."""
    if not value:
        return ""
    no_tags = _TAG_RE.sub(" ", value)
    decoded = html.unescape(no_tags)
    # Collapse runs of spaces/tabs but preserve newlines so paragraph breaks survive.
    lines = [_WS_RE.sub(" ", line).strip() for line in decoded.splitlines()]
    return "\n".join(line for line in lines if line)


def _parse_address_field(value: Any) -> List[str]:
    """Parse a Zoho recipient field (to/cc/bcc) into bare email addresses.

    Zoho Desk emits these as either:
      * an RFC 5322 comma-separated string like ``"Alice" <a@x.com>, b@y.com``
      * a list of ``{name, email}`` dicts (seen on some endpoints)

    Returns ``[]`` for falsy / unknown shapes.
    """
    if not value:
        return []
    if isinstance(value, str):
        parsed = email.utils.getaddresses([value])
        return [addr.strip() for _, addr in parsed if addr and addr.strip()]
    if isinstance(value, list):
        out: List[str] = []
        for item in value:
            if isinstance(item, str):
                parsed = email.utils.getaddresses([item])
                out.extend(addr.strip() for _, addr in parsed if addr and addr.strip())
            elif isinstance(item, dict):
                addr = item.get("email") or item.get("emailAddress")
                if isinstance(addr, str) and addr.strip():
                    out.append(addr.strip())
        return out
    return []


async def get_latest_incoming_thread(ticket_id: str) -> Optional[Dict[str, Any]]:
    """Fetch the latest *incoming* email thread for a ticket, with recipients.

    Returns a dict with::

        {
            "id":  "<thread id>",   # for inReplyToThreadId on sendReply
            "to":  ["a@x.com", ...],
            "cc":  ["b@y.com", ...],
        }

    Both ``to`` and ``cc`` are parsed from the Zoho payload as lists of bare
    email addresses; they are the recipients carried on the customer's most
    recent inbound email and are used to reconstruct the CC list for replies
    on ``Ticket_Thread_Add`` events (where the inbox-queue envelope itself
    carries no recipient info).

    Backed by the Zoho Desk `Get Latest Thread` endpoint
    (``GET /api/v1/tickets/{id}/latestThread``) with ``needIncomingThread=true``
    so the server returns the most recent customer-inbound thread directly.

    Returns ``None`` when no incoming thread exists or on any API error —
    a non-threaded reply with an empty CC is better than no reply at all.
    """
    if not settings.zoho_desk_org_id:
        logger.warning("ZOHO_DESK_ORG_ID not configured; cannot fetch threads")
        return None

    url = f"{settings.zoho_desk_base_url}/api/v1/tickets/{ticket_id}/latestThread"
    params = {"needIncomingThread": "true"}

    for attempt in (1, 2):
        token = await get_access_token(force_refresh=(attempt == 2))
        headers: Dict[str, str] = {
            "Authorization": f"Zoho-oauthtoken {token}",
            "orgId": settings.zoho_desk_org_id,
        }
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.get(url, params=params, headers=headers)
        except Exception as exc:
            logger.warning(
                "HTTP error fetching latest thread for ticket %s: %s",
                ticket_id, exc,
            )
            return None

        if resp.status_code == 401 and attempt == 1:
            logger.warning("Zoho Desk latestThread API returned 401; refreshing token")
            continue

        if resp.status_code == 404:
            logger.info("No latest thread found for ticket %s (404)", ticket_id)
            return None

        if resp.is_error:
            logger.warning(
                "Zoho Desk latestThread API failed: status=%s body=%s",
                resp.status_code,
                resp.text[:500],
            )
            return None

        data: Dict[str, Any] = resp.json() or {}
        thread_id = data.get("id")
        if not thread_id:
            logger.info("latestThread response missing 'id' for ticket %s", ticket_id)
            return None

        # Defensive check: needIncomingThread=true should already filter, but
        # log and pass through if Zoho ever returns an outbound thread.
        direction = (data.get("direction") or "").lower()
        if direction != "in":
            logger.warning(
                "latestThread returned non-incoming thread for ticket %s "
                "(direction=%s, thread_id=%s); using it anyway",
                ticket_id, direction or "<missing>", thread_id,
            )

        to_list = _parse_address_field(data.get("to"))
        cc_list = _parse_address_field(data.get("cc"))

        logger.info(
            "Resolved latest incoming thread for ticket %s: id=%s direction=%s "
            "channel=%s to=%s cc=%s",
            ticket_id, thread_id, direction or "?",
            data.get("channel") or "?", to_list, cc_list,
        )
        return {"id": str(thread_id), "to": to_list, "cc": cc_list}

    return None


async def _zoho_get_json(
    url: str,
    params: Optional[Dict[str, str]] = None,
) -> Optional[Dict[str, Any]]:
    """Shared GET-with-401-retry helper. Returns parsed JSON or None on any error."""
    if not settings.zoho_desk_org_id:
        return None
    for attempt in (1, 2):
        token = await get_access_token(force_refresh=(attempt == 2))
        headers: Dict[str, str] = {
            "Authorization": f"Zoho-oauthtoken {token}",
            "orgId": settings.zoho_desk_org_id,
        }
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                resp = await client.get(url, params=params, headers=headers)
        except Exception as exc:
            logger.warning("HTTP error on %s: %s", url, exc)
            return None

        if resp.status_code == 401 and attempt == 1:
            continue
        if resp.is_error:
            logger.warning(
                "Zoho Desk GET failed: url=%s status=%s body=%s",
                url, resp.status_code, resp.text[:300],
            )
            return None
        try:
            data: Any = resp.json()
        except ValueError:
            return None
        if isinstance(data, dict):
            return cast(Dict[str, Any], data)
        return {}
    return None


async def get_all_threads(ticket_id: str) -> List[Dict[str, Any]]:
    """Fetch every thread on a ticket with content, ordered oldest -> newest.

    Each item:
        {
            "id":           "<thread id>",
            "direction":    "in" | "out",
            "channel":      "EMAIL" | ...,
            "created_time": ISO timestamp str,
            "author":       {"name": str, "email": str, "type": str},
            "content":      plain text (HTML stripped),
        }

    Best-effort: returns ``[]`` on any error so the caller can fall back to
    whatever text it already has in the envelope. Thread content is fetched
    concurrently.
    """
    if not ticket_id:
        return []
    list_url = f"{settings.zoho_desk_base_url}/api/v1/tickets/{ticket_id}/threads"
    list_data = await _zoho_get_json(list_url, params={"limit": "99"})
    if not list_data:
        return []
    raw_summaries_any: Any = list_data.get("data") or []
    summaries: List[Dict[str, Any]] = [
        cast(Dict[str, Any], s) for s in raw_summaries_any if isinstance(s, dict)
    ]
    if not summaries:
        return []

    async def _fetch_one(summary: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        thread_id = summary.get("id")
        if not thread_id:
            return None
        detail_url = (
            f"{settings.zoho_desk_base_url}/api/v1/tickets/"
            f"{ticket_id}/threads/{thread_id}"
        )
        detail = await _zoho_get_json(detail_url, params={"include": "plainText"})
        if detail is None:
            return None
        plain_raw = detail.get("plainText")
        content_raw = detail.get("content")
        if isinstance(plain_raw, str) and plain_raw:
            plain: str = plain_raw
        else:
            plain = _html_to_text(content_raw if isinstance(content_raw, str) else "")
        # Fallback-path attachment re-OCR: this runs only when the DDB cache was
        # cold and history is being rebuilt from Zoho. Reuse the already-fetched
        # `detail` (no extra list request) to fold any attachment text into this
        # thread's content, so prior attachment context is recovered too. Lazy
        # import avoids a threads↔attachments module cycle; the call is a no-op
        # when attachments_enabled is false.
        from app.services.attachments import attachment_text_from_detail

        blocks = await attachment_text_from_detail(
            detail, ticket_id=ticket_id, thread_id=str(thread_id)
        )
        if blocks:
            plain = f"{plain}\n\n{blocks}".strip() if plain else blocks
        author_any: Any = detail.get("author") or summary.get("author") or {}
        author: Dict[str, Any] = cast(Dict[str, Any], author_any) if isinstance(author_any, dict) else {}
        return {
            "id": str(thread_id),
            "direction": str(detail.get("direction") or summary.get("direction") or "").lower(),
            "channel": str(detail.get("channel") or summary.get("channel") or ""),
            "created_time": str(detail.get("createdTime") or summary.get("createdTime") or ""),
            "author": {
                "name": str(author.get("name") or ""),
                "email": str(author.get("email") or ""),
                "type": str(author.get("type") or ""),
            },
            "content": plain,
        }

    fetched = await asyncio.gather(*[_fetch_one(s) for s in summaries])
    threads: List[Dict[str, Any]] = [t for t in fetched if t is not None]
    threads.sort(key=lambda t: str(t.get("created_time") or ""))
    logger.info(
        "Fetched %d thread(s) for ticket %s (listed=%d)",
        len(threads), ticket_id, len(summaries),
    )
    return threads


def format_conversation(
    threads: List[Dict[str, Any]],
    *,
    subject: Optional[str] = None,
) -> str:
    """Render a list of threads (from `get_all_threads`) as a single transcript
    suitable for feeding to an LLM. Returns an empty string if `threads` is empty."""
    if not threads:
        return ""
    lines: List[str] = []
    if subject:
        lines.append(f"Subject: {subject}")
        lines.append("")
    for idx, t in enumerate(threads, start=1):
        author = t.get("author") or {}
        author_label = author.get("name") or author.get("email") or "unknown"
        direction = t.get("direction") or "?"
        created = t.get("created_time") or ""
        header_bits = [f"Thread {idx}", direction, author_label]
        if created:
            header_bits.append(created)
        lines.append(f"[{' — '.join(header_bits)}]")
        content = (t.get("content") or "").strip()
        if content:
            lines.append(content)
        lines.append("")
    return "\n".join(lines).strip()


def format_conversation_as_messages(
    threads: List[Dict[str, Any]],
    *,
    subject: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Render Zoho threads as a Bedrock Converse `messages` array.

    `direction == "in"` (customer email) maps to role ``user``;
    `direction == "out"` (agent reply) maps to role ``assistant``. Bedrock
    requires strict role alternation, so consecutive same-role threads are
    merged with a blank line between contents.

    The optional `subject` is prepended to the first user turn, matching the
    convention used by `format_conversation`. Bedrock also requires the list
    to start AND end with a user turn for the model to respond, so any
    leading/trailing non-user turns are dropped defensively.

    Returns ``[]`` when no usable turns remain.
    """
    if not threads:
        return []

    role_for_direction = {"in": "user", "out": "assistant"}
    merged: List[List[str]] = []  # each entry: [role, text]
    for t in threads:
        direction = (t.get("direction") or "").lower()
        role = role_for_direction.get(direction)
        if not role:
            continue
        content = (t.get("content") or "").strip()
        if role == "user":
            content = extract_latest_reply(content)
        if not content:
            continue
        if merged and merged[-1][0] == role:
            merged[-1][1] = merged[-1][1] + "\n\n" + content
        else:
            merged.append([role, content])

    if subject and merged and merged[0][0] == "user":
        merged[0][1] = f"Subject: {subject}\n\n{merged[0][1]}"

    while merged and merged[0][0] != "user":
        merged.pop(0)
    while merged and merged[-1][0] != "user":
        merged.pop()

    return [
        {"role": role, "content": [{"text": text}]}
        for role, text in merged
    ]
