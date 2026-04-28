import json
import logging
from typing import Any, Dict

from app.config import settings
from app.services.logging import TraceLogger, flush_logs_to_s3

logger = logging.getLogger(__name__)


async def process_message(body: str) -> None:
    """Process a single inbox-queue message.

    The orchestrator owns the main AI workflow / multi-step pipeline that runs
    on each validated message forwarded by the resolver service.

    Lifecycle:
      1. Create a TraceLogger with a provisional trace_id.
      2. Parse the envelope; adopt the trace_id minted upstream.
      3. Run the pipeline (TODO).
      4. Flush the trace to S3.

    Raises on failure so the caller (Lambda handler / local poller) can leave
    the message on the queue or report a partial batch failure.
    """
    tl = TraceLogger(service="orchestrator-service", environment=settings.environment)

    try:
        envelope: Dict[str, Any] = json.loads(body)
        event_type = envelope.get("event_type")
        ticket_id = envelope.get("ticket_id")
        trace_id = envelope.get("trace_id")
        payload = envelope.get("payload", {})

        if trace_id:
            tl.set_trace_id(trace_id)
        tl.ticket_id = ticket_id or None

        logger.info(
            "Inbox message received: event_type=%s ticket_id=%s trace_id=%s\n%s",
            event_type,
            ticket_id,
            trace_id,
            json.dumps(envelope, indent=2, ensure_ascii=False),
        )
        tl.info(
            step="SQS_RECEIVE",
            message="Received envelope from inbox queue",
            data={
                "event_type": event_type,
                "ticket_id": ticket_id,
                "trace_id": trace_id,
                "payload": payload,
            },
        )

        # TODO: pipeline steps go here

        tl.finalize(outcome="SUCCESS")

    except Exception as e:
        tl.error(
            step="PROCESS_MESSAGE",
            message="Failed to process inbox message",
            data={"error": f"{type(e).__name__}: {e}"},
        )
        tl.finalize(outcome="PROCESSING_FAILURE", error_summary=str(e))
        raise
    finally:
        # Flush the trace to S3 (swallowed so a flush error never re-queues the message)
        try:
            await flush_logs_to_s3(tl)
        except Exception:
            logger.exception("Failed to flush trace logs to S3")
