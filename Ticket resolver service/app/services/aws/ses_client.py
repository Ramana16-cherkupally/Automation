import asyncio
import logging
from typing import Any, Dict, List, Optional

import aioboto3  # type: ignore[import-untyped]

from app.config import settings

logger = logging.getLogger(__name__)

_session: Optional[Any] = None
_ses_client: Optional[Any] = None
_client_lock = asyncio.Lock()


def get_session() -> Any:
    global _session
    if _session is None:
        kwargs: Dict[str, str] = {}
        if settings.aws_access_key_id:
            kwargs["aws_access_key_id"] = settings.aws_access_key_id
            kwargs["aws_secret_access_key"] = settings.aws_secret_access_key
        kwargs["region_name"] = settings.ses_region
        _session = aioboto3.Session(**kwargs)
    return _session


def _client_kwargs() -> Dict[str, str]:
    kwargs: Dict[str, str] = {"region_name": settings.ses_region}
    if settings.ses_endpoint_url:
        kwargs["endpoint_url"] = settings.ses_endpoint_url
    return kwargs


async def _get_client() -> Any:
    """Return a reusable SES client, creating it on first call."""
    global _ses_client
    if _ses_client is not None:
        return _ses_client
    async with _client_lock:
        if _ses_client is None:
            session = get_session()
            _ses_client = await session.client(  # type: ignore
                "ses", **_client_kwargs()
            ).__aenter__()
    return _ses_client


async def close_client() -> None:
    """Close the cached SES client. Call on app shutdown."""
    global _ses_client
    if _ses_client is not None:
        await _ses_client.__aexit__(None, None, None)
        _ses_client = None


async def send_alert_email(
    *,
    to_addresses: List[str],
    subject: str,
    body_text: str,
    body_html: Optional[str] = None,
) -> Optional[str]:
    """Send an operational alert email via SES. Returns the SES MessageId, or
    None when sender or recipients are not configured."""
    if not settings.ses_from_address or not to_addresses:
        return None
    body: Dict[str, Dict[str, str]] = {"Text": {"Data": body_text, "Charset": "UTF-8"}}
    if body_html:
        body["Html"] = {"Data": body_html, "Charset": "UTF-8"}
    ses = await _get_client()
    resp = await ses.send_email(  # type: ignore
        Source=settings.ses_from_address,
        Destination={"ToAddresses": to_addresses},
        Message={
            "Subject": {"Data": subject, "Charset": "UTF-8"},
            "Body": body,
        },
    )
    return resp.get("MessageId")
