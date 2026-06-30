import asyncio
import logging
from typing import Any, Dict, Optional

from app.config import settings
from app.services.aws.s3_client import get_session

logger = logging.getLogger(__name__)

_dynamodb_resource: Optional[Any] = None
_table: Optional[Any] = None
_resource_lock = asyncio.Lock()


def client_kwargs() -> Dict[str, str]:
    kwargs: Dict[str, str] = {}
    if settings.dynamodb_endpoint_url:
        kwargs["endpoint_url"] = settings.dynamodb_endpoint_url
    return kwargs


async def get_table() -> Any:
    """Return the conversations DynamoDB Table resource, creating the underlying
    resource on first call. Subsequent calls reuse the cached objects."""
    global _dynamodb_resource, _table
    if _table is not None:
        return _table
    async with _resource_lock:
        if _table is None:
            session = get_session()
            _dynamodb_resource = await session.resource(
                "dynamodb", **client_kwargs()
            ).__aenter__()
            _table = await _dynamodb_resource.Table(
                settings.dynamodb_conversations_table
            )
    return _table


async def close_resource() -> None:
    """Close the cached DynamoDB resource. Call on app shutdown."""
    global _dynamodb_resource, _table
    if _dynamodb_resource is not None:
        await _dynamodb_resource.__aexit__(None, None, None)
        _dynamodb_resource = None
        _table = None
