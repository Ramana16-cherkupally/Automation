import html as html_lib
import json
import logging
from typing import Any, Dict, List, Optional, cast

from app.config import settings
from app.services.aws.ses_client import send_triage_email
from app.services.logging import TraceLogger, flush_logs_to_s3
from app.services.pipeline.entity_extractor import extract_entities
from app.services.pipeline.intent import IntentClassification, classify_intent
from app.services.zoho import add_internal_comment, associate_tag

logger = logging.getLogger(__name__)


def _as_dict(value: Any) -> Dict[str, Any]:
    return cast(Dict[str, Any], value) if isinstance(value, dict) else {}


def _as_str(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


async def _post_failure_comment(
    tl: TraceLogger,
    ticket_id: Optional[str],
    body: str,
    failure_step: str,
) -> None:
    """Best-effort agent-facing internal comment for a soft (deterministic,
    non-retryable) pipeline failure. Swallows Zoho errors so a hiccup never
    re-runs upstream LLM calls."""
    if not ticket_id:
        return
    try:
        await add_internal_comment(ticket_id, body)
        tl.info(
            step="ZOHO_COMMENT",
            message=f"Posted {failure_step} comment",
            data={"ticket_id": ticket_id},
        )
    except Exception as e:
        tl.warning(
            step="ZOHO_COMMENT",
            message=f"Failed to post {failure_step} comment",
            data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
        )


async def _notify_triage_needed(
    tl: TraceLogger,
    *,
    ticket_id: Optional[str],
    ticket_subject: Optional[str],
    failure_type: str,
    reason: Optional[str],
) -> None:
    """Best-effort SES email telling agents a ticket needs manual triage.
    Swallows send errors so a notification hiccup never re-runs upstream LLM calls."""
    if not ticket_id:
        return
    recipients = [r.strip() for r in settings.ses_triage_recipients.split(",") if r.strip()]
    if not recipients:
        return
    ticket_url = settings.zoho_ticket_url_template.format(ticket_id=ticket_id)
    email_subject = f"Triage needed: ticket {ticket_id} ({failure_type})"
    text_body = (
        "A ticket needs manual triage.\n\n"
        f"Ticket: {ticket_id}"
        + (f" — {ticket_subject}" if ticket_subject else "")
        + "\n"
        f"Type: {failure_type}\n"
        f"Reason: {reason or 'No additional details provided.'}\n\n"
        f"Open in Zoho Desk: {ticket_url}\n\n"
        f"Reference: {tl.trace_id}"
    )
    safe_subject = html_lib.escape(ticket_subject) if ticket_subject else ""
    safe_reason = html_lib.escape(reason or "No additional details provided.")
    safe_url = html_lib.escape(ticket_url, quote=True)
    html_body = (
        "<p>A ticket needs manual triage.</p>"
        f"<p><strong>Ticket:</strong> {html_lib.escape(ticket_id)}"
        + (f" — {safe_subject}" if ticket_subject else "")
        + "</p>"
        f"<p><strong>Type:</strong> {failure_type}</p>"
        f"<p><strong>Reason:</strong> {safe_reason}</p>"
        f'<p><a href="{safe_url}">Open in Zoho Desk</a></p>'
        f"<p><small>Reference: {html_lib.escape(tl.trace_id)}</small></p>"
    )
    try:
        message_id = await send_triage_email(
            to_addresses=recipients,
            subject=email_subject,
            body_text=text_body,
            body_html=html_body,
        )
        tl.info(
            step="SES_SEND",
            message=f"Sent {failure_type} triage email",
            data={"ticket_id": ticket_id, "to": recipients, "message_id": message_id},
        )
    except Exception as e:
        tl.warning(
            step="SES_SEND",
            message=f"Failed to send {failure_type} triage email",
            data={"ticket_id": ticket_id, "to": recipients, "error": f"{type(e).__name__}: {e}"},
        )


async def _tag_ticket_with_intents(
    tl: TraceLogger,
    ticket_id: Optional[str],
    classification: IntentClassification,
) -> None:
    """Best-effort tag of a ticket with the LLM-derived intent tags. Swallows failures
    so a Zoho hiccup never re-queues the message and re-runs the LLM call."""
    if not ticket_id:
        return
    tags: List[str] = []
    seen: set[str] = set()
    for r in classification.results:
        for t in r.tags:
            if t and t not in seen:
                seen.add(t)
                tags.append(t)
    if not tags:
        return
    try:
        await associate_tag(ticket_id, tags)
        tl.info(
            step="ZOHO_TAG",
            message="Tagged ticket with intent tags",
            data={"ticket_id": ticket_id, "tags": tags},
        )
    except Exception as e:
        tl.warning(
            step="ZOHO_TAG",
            message="Failed to tag ticket with intent tags",
            data={"ticket_id": ticket_id, "tags": tags, "error": f"{type(e).__name__}: {e}"},
        )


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
      1. Parse the envelope and adopt the trace_id minted by the ingestion
         service so all three services log under the same trace_id.
      2. Create a TraceLogger keyed off that trace_id.
      3. Run the pipeline (TODO).
      4. Flush the trace to S3.

    Raises on failure so the caller (Lambda handler / local poller) can leave
    the message on the queue or report a partial batch failure.
    """
    try:
        envelope: Dict[str, Any] = json.loads(body)
    except Exception:
        # Unparseable envelope — log under a fresh trace and re-raise
        tl = TraceLogger(service="orchestrator-service", environment=settings.environment)
        tl.error(
            step="PROCESS_MESSAGE",
            message="Failed to JSON-decode inbox message body",
            data={"body_preview": body[:500]},
        )
        tl.finalize(outcome="PARSE_FAILURE", error_summary="invalid JSON")
        try:
            await flush_logs_to_s3(tl)
        except Exception:
            logger.exception("Failed to flush trace logs to S3")
        raise

    event_type = envelope.get("event_type")
    ticket_id = envelope.get("ticket_id")
    trace_id = envelope.get("trace_id")
    payload = envelope.get("payload", {})

    tl = TraceLogger(
        service="orchestrator-service",
        environment=settings.environment,
        trace_id=trace_id,
    )
    tl.ticket_id = ticket_id or None

    try:
        logger.info(
            "Inbox message received: event_type=%s ticket_id=%s trace_id=%s\n%s",
            event_type,
            ticket_id,
            tl.trace_id,
            json.dumps(envelope, indent=2, ensure_ascii=False),
        )
        tl.info(
            step="SQS_RECEIVE",
            message="Received envelope from inbox queue",
            data={
                "event_type": event_type,
                "ticket_id": ticket_id,
                "trace_id": tl.trace_id,
                "payload": payload,
            },
        )

        # ── Step 1: intent classification ──
        email_text = _extract_email_text(envelope)
        ticket_subject = _as_str(
            _as_dict(_as_dict(envelope.get("payload")).get("ticket")).get("subject")
        ) or None
        if not email_text:
            tl.error(
                step="INTENT.SKIP",
                message="Empty email text — cannot run intent classification",
                data={"event_type": event_type, "ticket_id": ticket_id},
            )
            empty_body = (
                "We received this ticket but couldn't read any content. "
                "Please follow up with the customer to get the details of "
                "their request.\n\n"
                f"Reference: {tl.trace_id}"
            )
            await _post_failure_comment(tl, ticket_id, empty_body, "EMPTY_EMAIL")
            await _notify_triage_needed(
                tl,
                ticket_id=ticket_id,
                ticket_subject=None,
                failure_type="EMPTY_EMAIL",
                reason="Ticket received with no readable content.",
            )
            tl.finalize(outcome="VALIDATION_FAILURE", error_summary="empty email text")
            return

        classification = await classify_intent(email_text=email_text, tl=tl)

        await _tag_ticket_with_intents(tl, ticket_id, classification)

        # The model is permitted to escalate via CLASSIFICATION_FAILURE when it
        # cannot confidently classify (see prompts.py Rules S1/S4/S5/S7). That's
        # a deterministic outcome — re-running the LLM on the same input would
        # produce the same answer — so ack the message and skip extraction.
        if classification.is_failure:
            tl.warning(
                step="INTENT.CLASSIFICATION_FAILURE",
                message="Model returned CLASSIFICATION_FAILURE; skipping entity extraction",
                data={
                    "reason": classification.failure_reason,
                    "raw_response": classification.raw_response,
                    "usage": classification.usage,
                },
            )
            classifier_body = (
                "Auto-triage couldn't categorise this request — please review "
                "and respond manually.\n\n"
                f"Note: {classification.failure_reason or 'No additional details provided.'}\n\n"
                f"Reference: {tl.trace_id}"
            )
            await _post_failure_comment(
                tl, ticket_id, classifier_body, "CLASSIFICATION_FAILURE"
            )
            await _notify_triage_needed(
                tl,
                ticket_id=ticket_id,
                ticket_subject=ticket_subject,
                failure_type="CLASSIFICATION_FAILURE",
                reason=classification.failure_reason,
            )
            tl.finalize(
                outcome="CLASSIFICATION_FAILURE",
                error_summary=classification.failure_reason or "model escalated without a reason",
            )
            return

        # ── Step 2: per-intent entity extraction ──
        extraction = await extract_entities(
            classification=classification,
            email_text=email_text,
            tl=tl,
        )

        intent_usage = classification.usage
        entity_usage = extraction.usage_total
        total_usage = {
            k: intent_usage.get(k, 0) + entity_usage.get(k, 0)
            for k in ("inputTokens", "outputTokens", "totalTokens")
        }
        tl.info(
            step="PIPELINE.STEP_2_DONE",
            message="Intent classification + entity extraction complete",
            data={
                "intents": classification.intents,
                "entities": {r.intent: r.payload for r in extraction.results},
                "usage": {
                    "intent": intent_usage,
                    "entity": entity_usage,
                    "total": total_usage,
                },
            },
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
