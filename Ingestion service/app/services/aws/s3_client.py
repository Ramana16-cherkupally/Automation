import logging
from typing import Dict, Optional

import aioboto3 # type: ignore

from app.config import settings

logger = logging.getLogger(__name__)

_session: Optional[aioboto3.Session] = None


def get_session() -> aioboto3.Session:
    global _session
    if _session is None:
        kwargs = {}
        if settings.aws_access_key_id:
            kwargs["aws_access_key_id"] = settings.aws_access_key_id
            kwargs["aws_secret_access_key"] = settings.aws_secret_access_key
        kwargs["region_name"] = settings.aws_region
        _session = aioboto3.Session(**kwargs)  # type: ignore
    return _session


def client_kwargs() -> Dict[str, str]:
    kwargs = {}
    if settings.s3_endpoint_url:
        kwargs["endpoint_url"] = settings.s3_endpoint_url
    return kwargs  # type: ignore


async def upload_file(key: str, data: bytes, content_type: str = "application/octet-stream") -> str:
    """Upload bytes to S3 and return the object key."""
    session = get_session()
    async with session.client("s3", **client_kwargs()) as s3:  # type: ignore
        await s3.put_object(  # type: ignore
            Bucket=settings.s3_bucket_name,
            Key=key,
            Body=data,
            ContentType=content_type,
        )
    logger.info(f"Uploaded s3://{settings.s3_bucket_name}/{key}")
    return key
