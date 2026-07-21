import asyncio
import json
import logging
from typing import Any, Dict, cast

from app.config import settings
from app.services.aws.s3_client import get_session

logger = logging.getLogger(__name__)

_sqs_client = None
_client_lock = asyncio.Lock()


def _client_kwargs() -> Dict[str, str]:
    kwargs: Dict[str, str] = {"region_name": settings.aws_region}
    if settings.sqs_endpoint_url:
        kwargs["endpoint_url"] = settings.sqs_endpoint_url
    return kwargs


async def _get_client():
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


async def close_client():
    """Close the cached SQS client. Call on app shutdown."""
    global _sqs_client
    if _sqs_client is not None:
        await _sqs_client.__aexit__(None, None, None)
        _sqs_client = None


async def send_message(payload: Dict[str, Any]) -> str:
    """Send a JSON message to the ticket-event SQS queue. Returns the MessageId."""
    sqs = await _get_client()
    resp = await sqs.send_message(  # type: ignore
        QueueUrl=settings.sqs_ticket_event_queue_url,
        MessageBody=json.dumps(payload, default=str),
    )
    message_id = cast(str, resp["MessageId"])
    logger.info(f"SQS message sent: MessageId={message_id}")
    return message_id
