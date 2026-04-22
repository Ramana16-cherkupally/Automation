import json
import logging

from app.config import settings
from app.services.aws.s3_client import get_session, client_kwargs
from app.services.logging.trace_logger import TraceLogger

logger = logging.getLogger(__name__)


async def flush_logs_to_s3(tl: TraceLogger) -> None:
    """Serialize the TraceLogger buffer and upload to the audit S3 bucket."""
    key = tl.s3_key()
    body = json.dumps(tl.to_dict(), ensure_ascii=False, indent=2).encode("utf-8")

    session = get_session()
    async with session.client("s3", **client_kwargs()) as s3:  # type: ignore
        await s3.put_object(  # type: ignore
            Bucket=settings.s3_audit_bucket_name,
            Key=key,
            Body=body,
            ContentType="application/json",
        )

    logger.info(f"Flushed logs to s3://{settings.s3_audit_bucket_name}/{key}")
