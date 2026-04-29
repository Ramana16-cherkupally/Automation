import json
import logging
from typing import Any, Dict, cast

from app.config import settings
from app.services.logging import TraceLogger, flush_logs_to_s3
from app.services.pipeline.intent_classifier import classify_intent

logger = logging.getLogger(__name__)


def _as_dict(value: Any) -> Dict[str, Any]:
    return cast(Dict[str, Any], value) if isinstance(value, dict) else {}


def _as_str(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _extract_email_text(envelope: Dict[str, Any]) -> str:
    """Build the email text fed to the intent classifier from an inbox envelope.

    The ingestion service nests the ticket fields under `payload`. Fall back to
    the envelope root so this also works if a future producer publishes flat.
    """
    payload = _as_dict(envelope.get("payload")) or envelope
    content = _as_str(_as_dict(payload.get("message")).get("content"))
    subject = _as_str(_as_dict(payload.get("ticket")).get("subject"))
    if subject and content:
        return f"Subject: {subject}\n\n{content}"
    return content or subject


async def process_message(body: str) -> None:
    """Process a single inbox-queue message.

    The orchestrator owns the main AI workflow / multi-step pipeline that runs
    on each validated message forwarded by the resolver service.

    Lifecycle:
      1. Create a TraceLogger that mints its own trace_id (each request is its
         own trace; upstream trace_id is recorded as `inbox_trace_id` for
         cross-service correlation only).
      2. Parse the envelope.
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
        inbox_trace_id = envelope.get("trace_id")
        payload = envelope.get("payload", {})

        tl.ticket_id = ticket_id or None

        logger.info(
            "Inbox message received: event_type=%s ticket_id=%s inbox_trace_id=%s trace_id=%s\n%s",
            event_type,
            ticket_id,
            inbox_trace_id,
            tl.trace_id,
            json.dumps(envelope, indent=2, ensure_ascii=False),
        )
        tl.info(
            step="SQS_RECEIVE",
            message="Received envelope from inbox queue",
            data={
                "event_type": event_type,
                "ticket_id": ticket_id,
                "inbox_trace_id": inbox_trace_id,
                "payload": payload,
            },
        )

        # ── Step 1: intent classification ──
        email_text = _extract_email_text(envelope)
        if not email_text:
            tl.error(
                step="INTENT.SKIP",
                message="Empty email text — cannot run intent classification",
                data={"event_type": event_type, "ticket_id": ticket_id},
            )
            tl.finalize(outcome="VALIDATION_FAILURE", error_summary="empty email text")
            return

        classification = await classify_intent(email_text=email_text, tl=tl)

        # TODO: dispatch to entity-extraction step(s) keyed off classification.results

        tl.info(
            step="PIPELINE.STEP_1_DONE",
            message="Intent classification complete; entity extraction pending",
            data={"intents": classification.intents},
        )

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
