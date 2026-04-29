import asyncio
import logging
from typing import Any, Dict, List, Optional

import aioboto3  # type: ignore[import-untyped]

from app.config import settings

logger = logging.getLogger(__name__)

_session: Optional[Any] = None
_bedrock_client: Optional[Any] = None
_client_lock = asyncio.Lock()


def get_session() -> Any:
    global _session
    if _session is None:
        kwargs: Dict[str, str] = {}
        if settings.aws_access_key_id:
            kwargs["aws_access_key_id"] = settings.aws_access_key_id
            kwargs["aws_secret_access_key"] = settings.aws_secret_access_key
        kwargs["region_name"] = settings.bedrock_region
        _session = aioboto3.Session(**kwargs)
    return _session


async def _get_client() -> Any:
    """Return a reusable bedrock-runtime client, creating it on first call."""
    global _bedrock_client
    if _bedrock_client is not None:
        return _bedrock_client
    async with _client_lock:
        if _bedrock_client is None:
            session = get_session()
            _bedrock_client = await session.client(  # type: ignore
                "bedrock-runtime", region_name=settings.bedrock_region
            ).__aenter__()
    return _bedrock_client


async def close_client() -> None:
    """Close the cached bedrock-runtime client. Call on app shutdown."""
    global _bedrock_client
    if _bedrock_client is not None:
        await _bedrock_client.__aexit__(None, None, None)
        _bedrock_client = None


async def converse(
    *,
    model_id: str,
    messages: List[Dict[str, Any]],
    system: Optional[List[Dict[str, str]]] = None,
    inference_config: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Invoke the Bedrock Converse API and return the raw response."""
    client = await _get_client()
    kwargs: Dict[str, Any] = {"modelId": model_id, "messages": messages}
    if system:
        kwargs["system"] = system
    if inference_config:
        kwargs["inferenceConfig"] = inference_config
    return await client.converse(**kwargs)  # type: ignore
