"""SQS poller for the inbox queue.

Long-polls the SQS inbox queue and dispatches each message through
`process_message`. This is the orchestrator's main entry point in every
environment (dev and ECS Fargate).

Usage:
    python -m app.poller
"""
import asyncio
import logging
import signal
from typing import Optional

from app.config import settings
from app.services.aws.bedrock_client import close_client as close_bedrock
from app.services.aws.dynamodb_client import close_resource as close_dynamodb
from app.services.aws.s3_client import close_client as close_s3
from app.services.aws.ses_client import close_client as close_ses
from app.services.aws.sqs_client import close_client, delete_message, receive_messages
from app.services.aws.textract_client import close_client as close_textract
from app.services.sqs_consumer import process_message

logger = logging.getLogger(__name__)

_shutdown: Optional[asyncio.Event] = None


async def poll_loop() -> None:
    assert _shutdown is not None
    logger.info(
        f"Polling SQS queue={settings.sqs_inbox_queue_url} "
        f"region={settings.aws_region} "
        f"max_messages={settings.sqs_max_messages} "
        f"wait={settings.sqs_wait_time_seconds}s"
    )

    while not _shutdown.is_set():
        try:
            messages = await receive_messages(
                max_messages=settings.sqs_max_messages,
                wait_time_seconds=settings.sqs_wait_time_seconds,
                visibility_timeout=settings.sqs_visibility_timeout,
            )
        except Exception:
            logger.exception("SQS receive_message failed — backing off 5s")
            await asyncio.sleep(5)
            continue

        for message in messages:
            message_id = message.get("MessageId", "")
            receipt = message.get("ReceiptHandle", "")
            body = message.get("Body", "")
            try:
                await process_message(body)
            except Exception:
                logger.exception(
                    f"Message {message_id} failed — leaving on queue for retry"
                )
                continue

            try:
                await delete_message(receipt)
                logger.info(f"Processed and deleted message {message_id}")
            except Exception:
                logger.exception(f"Failed to delete message {message_id}")


def _install_signal_handlers(loop: asyncio.AbstractEventLoop) -> None:
    assert _shutdown is not None

    def _stop() -> None:
        logger.info("Shutdown signal received")
        _shutdown.set()

    try:
        for sig in (signal.SIGTERM, signal.SIGINT):
            loop.add_signal_handler(sig, _stop)
    except NotImplementedError:
        # Windows event loops do not support add_signal_handler; Ctrl+C still
        # surfaces as KeyboardInterrupt and is handled in __main__ below.
        pass


async def _main() -> None:
    global _shutdown
    _shutdown = asyncio.Event()

    if not settings.sqs_inbox_queue_url:
        raise RuntimeError(
            "sqs_inbox_queue_url is not configured — set SQS_INBOX_QUEUE_URL"
        )

    _install_signal_handlers(asyncio.get_running_loop())
    try:
        await poll_loop()
    finally:
        await close_client()
        await close_s3()
        await close_bedrock()
        await close_textract()
        await close_ses()
        await close_dynamodb()


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.DEBUG if settings.environment == "local" else logging.INFO,
        format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
    )
    # Quiet AWS SDK chatter on every long-poll cycle; app loggers stay at INFO.
    for noisy in ("botocore", "aiobotocore", "boto3", "urllib3", "s3transfer"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    # httpx logs one INFO line per outbound request — useful in local, pure
    # CloudWatch ingest cost elsewhere.
    if settings.environment != "local":
        logging.getLogger("httpx").setLevel(logging.WARNING)
    try:
        asyncio.run(_main())
    except KeyboardInterrupt:
        pass
