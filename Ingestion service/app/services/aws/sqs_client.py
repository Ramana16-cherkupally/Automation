import json
import logging
from typing import Any, Dict, cast

from app.config import settings
from app.services.aws.s3_client import get_session

logger = logging.getLogger(__name__)


async def send_message(payload: Dict[str, Any]) -> str:
    """Send a JSON message to the ticket-event SQS queue. Returns the MessageId."""
    session = get_session()
    async with session.client("sqs", region_name=settings.aws_region) as sqs:  # type: ignore
        resp = await sqs.send_message(  # type: ignore
            QueueUrl=settings.sqs_ticket_event_queue_url,
            MessageBody=json.dumps(payload, default=str),
        )
    message_id = cast(str, resp["MessageId"])
    logger.info(f"SQS message sent: MessageId={message_id}")
    return message_id
