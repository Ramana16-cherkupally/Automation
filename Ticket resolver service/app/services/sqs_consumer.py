import json
import logging
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from app.config import settings
from app.services.aws.sqs_client import send_message
from app.services.employee_validator import validate_author_is_employee
from app.services.logging import TraceLogger, flush_logs_to_s3, notify_system_failure
from app.services.zoho import associate_tag

UNAUTHORISED_TAG = "Unauthorised Request"

logger = logging.getLogger(__name__)


async def _tag_unauthorised(tl: TraceLogger, ticket_id: Optional[str]) -> None:
    """Best-effort tag of a ticket as unauthorised. Swallows failures so tagging
    never re-queues the SQS message — the validation outcome is already in the trace."""
    if not ticket_id:
        return
    try:
        await associate_tag(ticket_id, [UNAUTHORISED_TAG])
        tl.info(
            step="ZOHO_TAG",
            message="Tagged ticket as unauthorised",
            data={"ticket_id": ticket_id, "tag": UNAUTHORISED_TAG},
        )
    except Exception as e:
        tl.warning(
            step="ZOHO_TAG",
            message="Failed to tag ticket as unauthorised",
            data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
        )


async def process_message(body: str) -> None:
    """Process a single ticket-event message body pushed by the ingestion service.

    Lifecycle:
      1. Parse the payload and adopt the trace_id minted by the ingestion service
         so all three services log under the same trace_id.
      2. Create a TraceLogger keyed off that trace_id.
      3. Print the message.
      4. Flush the trace to S3.
      5. Return to the caller (poller), which continues.

    Raises on failure so the poller leaves the message on the queue for
    SQS to redeliver after the visibility timeout.
    """
    # 1. Parse the payload first so the TraceLogger can adopt the upstream trace_id
    try:
        payload: Dict[str, Any] = json.loads(body)
    except Exception as parse_err:
        # Unparseable payload — log under a fresh trace and re-raise
        tl = TraceLogger(service="resolver-service", environment=settings.environment)
        tl.error(
            step="PROCESS_MESSAGE",
            message="Failed to JSON-decode SQS message body",
            data={"body_preview": body[:500]},
        )
        tl.finalize(outcome="PARSE_FAILURE", error_summary="invalid JSON")
        try:
            await flush_logs_to_s3(tl)
        except Exception:
            logger.exception("Failed to flush trace logs to S3")
        await notify_system_failure(tl, outcome="PARSE_FAILURE", error=parse_err)
        raise

    event_type = payload.get("event_type")
    ticket_id = payload.get("ticket_id")
    trace_id = payload.get("trace_id")

    # 2. Create a TraceLogger that reuses the ingestion-minted trace_id
    tl = TraceLogger(
        service="resolver-service",
        environment=settings.environment,
        trace_id=trace_id,
    )
    tl.ticket_id = ticket_id or None

    try:
        # 3. Print the message
        logger.info(
            "SQS message received: event_type=%s ticket_id=%s trace_id=%s",
            event_type,
            ticket_id,
            tl.trace_id,
        )
        logger.debug(
            "SQS payload: %s", json.dumps(payload, indent=2, ensure_ascii=False)
        )
        tl.info(
            step="SQS_RECEIVE",
            message="Received ticket event from SQS",
            data={
                "event_type": event_type,
                "ticket_id": ticket_id,
                "trace_id": tl.trace_id,
                "payload": payload,
            },
        )

        author_email = payload.get("author", {}).get("email")
        employee = await validate_author_is_employee(tl, author_email, ticket_id)
        if employee is None:
            outcome = "SKIPPED" if not author_email else "NOT_AN_EMPLOYEE"
            await _tag_unauthorised(tl, ticket_id)
            tl.finalize(outcome=outcome)
            return

        # Forward the validated event to the downstream inbox queue, wrapped in
        # an envelope that hoists event_type/ticket_id/trace_id to the top level
        # alongside the original payload.
        inbox_url = settings.sqs_inbox_queue_url
        if not inbox_url:
            raise RuntimeError("SQS_INBOX_QUEUE_URL is not configured")
        envelope: Dict[str, Any] = {
            "event_type": event_type,
            "ticket_id": ticket_id,
            "trace_id": tl.trace_id,
            "payload": payload,
        }
        resp = await send_message(inbox_url, json.dumps(envelope, ensure_ascii=False))
        tl.info(
            step="SQS_FORWARD",
            message="Forwarded message to inbox queue",
            data={
                "queue_url": inbox_url,
                "message_id": resp.get("MessageId"),
                "ticket_id": ticket_id,
                "envelope": envelope,
            },
        )

        tl.finalize(outcome="SUCCESS")

    except Exception as e:
        tl.error(
            step="PROCESS_MESSAGE",
            message="Failed to process SQS message",
            data={"error": f"{type(e).__name__}: {e}"},
        )
        tl.finalize(outcome="PROCESSING_FAILURE", error_summary=str(e))
        await notify_system_failure(tl, outcome="PROCESSING_FAILURE", error=e)
        raise
    finally:
        # 4. Flush the trace to S3 (swallowed so a flush error never re-queues the message)
        try:
            await flush_logs_to_s3(tl)
        except Exception:
            logger.exception("Failed to flush trace logs to S3")

        # One summary line per message so any outcome is findable from
        # CloudWatch alone: trace_id correlates across services, and the S3
        # key points at the full structured trace.
        ended = tl.ended_at or datetime.now(timezone.utc)
        logger.info(
            "trace=%s ticket=%s outcome=%s duration_ms=%d s3=s3://%s/%s",
            tl.trace_id,
            tl.ticket_id,
            tl.outcome,
            int((ended - tl.started_at).total_seconds() * 1000),
            settings.s3_audit_bucket_name,
            tl.s3_key(),
        )
