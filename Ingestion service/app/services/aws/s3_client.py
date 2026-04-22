import asyncio
import logging
from typing import Any, Dict, Optional

import aioboto3  # type: ignore[import-untyped]

from app.config import settings

logger = logging.getLogger(__name__)

_session: Optional[Any] = None
_s3_client: Optional[Any] = None
_client_lock = asyncio.Lock()


def get_session() -> Any:
    global _session
    if _session is None:
        kwargs: Dict[str, str] = {}
        if settings.aws_access_key_id:
            kwargs["aws_access_key_id"] = settings.aws_access_key_id
            kwargs["aws_secret_access_key"] = settings.aws_secret_access_key
        kwargs["region_name"] = settings.aws_region
        _session = aioboto3.Session(**kwargs)
    return _session


def client_kwargs() -> Dict[str, str]:
    kwargs: Dict[str, str] = {}
    if settings.s3_endpoint_url:
        kwargs["endpoint_url"] = settings.s3_endpoint_url
    return kwargs


async def _get_client() -> Any:
    """Return a reusable S3 client, creating it on first call."""
    global _s3_client
    if _s3_client is not None:
        return _s3_client
    async with _client_lock:
        if _s3_client is None:
            session = get_session()
            _s3_client = await session.client(
                "s3", **client_kwargs()
            ).__aenter__()
    return _s3_client


async def close_client() -> None:
    """Close the cached S3 client. Call on app shutdown."""
    global _s3_client
    if _s3_client is not None:
        await _s3_client.__aexit__(None, None, None)
        _s3_client = None


async def upload_file(key: str, data: bytes, content_type: str = "application/octet-stream") -> str:
    """Upload bytes to S3 and return the object key."""
    s3 = await _get_client()
    await s3.put_object(
        Bucket=settings.s3_bucket_name,
        Key=key,
        Body=data,
        ContentType=content_type,
    )
    logger.info(f"Uploaded s3://{settings.s3_bucket_name}/{key}")
    return key
