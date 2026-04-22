"""AWS Lambda entry point for the Ticket Resolver Service.

This service is driven entirely by SQS events — there are no HTTP endpoints.
For local development use `python -m app.poller` instead.
"""
import asyncio
import logging
from typing import Any, Dict, List

from app.config import settings
from app.services.sqs_consumer import process_message

# Configure logging — DEBUG outside prod, INFO in prod
logging.basicConfig(
    level=logging.INFO if settings.environment == "prod" else logging.DEBUG,
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
)

logger = logging.getLogger(__name__)

# Persistent event loop for the lifetime of the Lambda execution environment.
# Cached async resources (DB engine, aioboto3 clients) bind to this loop and
# stay valid across warm invocations. Using asyncio.run would create and
# destroy a loop per invocation, invalidating loop-bound resources.
_loop = asyncio.new_event_loop()
asyncio.set_event_loop(_loop)


async def _process_sqs_records(records: List[Dict[str, Any]]) -> List[str]:
    failed_ids: List[str] = []
    for record in records:
        message_id: str = record.get("messageId", "")
        try:
            await process_message(record.get("body", ""))
            logger.info(f"Processed SQS message {message_id}")
        except Exception:
            logger.exception(f"Failed to process SQS message {message_id}")
            failed_ids.append(message_id)
    return failed_ids


def handler(event: Dict[str, Any], context: Any) -> Dict[str, Any]:
    """AWS Lambda handler for SQS event source mapping.

    Requires the event source mapping to have `ReportBatchItemFailures`
    enabled so the returned `batchItemFailures` list is honoured — failed
    messages return to the queue individually instead of re-delivering the
    whole batch.
    """
    records: List[Dict[str, Any]] = event.get("Records", [])
    logger.info(f"Received SQS batch with {len(records)} record(s)")
    failed_ids = _loop.run_until_complete(_process_sqs_records(records))
    return {
        "batchItemFailures": [{"itemIdentifier": mid} for mid in failed_ids],
    }
