import asyncio
import logging
from typing import Any, Dict, List, Optional

import aioboto3  # type: ignore[import-untyped]

from app.config import settings

logger = logging.getLogger(__name__)

_session: Optional[Any] = None
_sqs_client: Optional[Any] = None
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


def _client_kwargs() -> Dict[str, str]:
    kwargs: Dict[str, str] = {"region_name": settings.aws_region}
    if settings.sqs_endpoint_url:
        kwargs["endpoint_url"] = settings.sqs_endpoint_url
    return kwargs


async def _get_client() -> Any:
    """Return a reusable SQS client, creating it on first call."""
    global _sqs_client
    if _sqs_client is not None:
        return _sqs_client
    async with _client_lock:
        if _sqs_client is None:
            session = get_session()
            _sqs_client = await session.client(  # type: ignore
                "sqs", **_client_kwargs()
            ).__aenter__()
    return _sqs_client


async def close_client() -> None:
    """Close the cached SQS client. Call on app shutdown."""
    global _sqs_client
    if _sqs_client is not None:
        await _sqs_client.__aexit__(None, None, None)
        _sqs_client = None


async def receive_messages(
    max_messages: int = 10,
    wait_time_seconds: int = 20,
    visibility_timeout: int = 60,
) -> List[Dict[str, Any]]:
    """Long-poll the ticket-event queue and return received messages (empty list on timeout)."""
    sqs = await _get_client()
    resp = await sqs.receive_message(  # type: ignore
        QueueUrl=settings.sqs_ticket_event_queue_url,
        MaxNumberOfMessages=max_messages,
        WaitTimeSeconds=wait_time_seconds,
        VisibilityTimeout=visibility_timeout,
        MessageAttributeNames=["All"],
    )
    return resp.get("Messages", [])


async def delete_message(receipt_handle: str) -> None:
    """Acknowledge a message so it is removed from the queue."""
    sqs = await _get_client()
    await sqs.delete_message(  # type: ignore
        QueueUrl=settings.sqs_ticket_event_queue_url,
        ReceiptHandle=receipt_handle,
    )


async def send_message(queue_url: str, body: str) -> Dict[str, Any]:
    """Publish a raw string body to the given SQS queue."""
    sqs = await _get_client()
    return await sqs.send_message(  # type: ignore
        QueueUrl=queue_url,
        MessageBody=body,
    )
