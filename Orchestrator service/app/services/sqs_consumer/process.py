"""Top-level SQS message processor for the orchestrator inbox queue.

Owns the lifecycle of one inbound message:
    1. Parse envelope; adopt the trace_id minted by the ingestion service.
    2. Persist the customer turn to the DDB conversation cache (and kick off
       a background TTL refresh on Ticket_Thread_Add events).
    3. Build the LLM context (DDB cache → Zoho fallback → envelope fallback).
    4. Run intent classification.
    5. Run per-intent entity extraction.
    6. Persist the agent turn to the DDB conversation cache.
    7. For FLIGHT_OPTIONS, search Trexedia and send a single comment + reply.
    8. Drain the background TTL refresh; flush the trace to S3.

Raises on processing failure so the poller leaves the message on the queue
for SQS to redeliver after the visibility timeout.
"""
from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Dict, Optional

from app.config import settings
from app.services.logging import TraceLogger, flush_logs_to_s3, notify_system_failure
from app.services.pipeline.entity_extractor import extract_entities
from app.services.pipeline.intent import classify_intent
from app.services.sqs_consumer._utils import as_dict, as_str
from app.services.sqs_consumer.context import build_classifier_messages
from app.services.sqs_consumer.flight_options import handle_non_success, send_outputs
from app.services.sqs_consumer.persistence import persist_agent_turn, persist_user_turn
from app.services.sqs_consumer.triage import (
    notify_triage_needed,
    post_failure_comment,
    tag_ticket_with_intents,
)

logger = logging.getLogger(__name__)


async def process_message(body: str) -> None:
    """Process a single inbox-queue message."""
    try:
        envelope: Dict[str, Any] = json.loads(body)
    except Exception as parse_err:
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
        await notify_system_failure(tl, outcome="PARSE_FAILURE", error=parse_err)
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
    ttl_refresh_task: Optional["asyncio.Task[None]"] = None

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

        # Persist the customer turn before classifier input is built so the
        # strongly-consistent DDB read inside `build_classifier_messages` sees
        # it as the tail user turn. On Ticket_Thread_Add this also kicks off a
        # background TTL-refresh for prior items so their expiry slides forward
        # as long as the conversation stays active. The refresh completes
        # during the Bedrock classifier+extractor calls and is awaited in the
        # `finally` block below to keep its latency hidden.
        ttl_refresh_task = await persist_user_turn(tl, envelope, event_type, ticket_id)

        # ── Step 1: intent classification ──
        messages = await build_classifier_messages(envelope, event_type, ticket_id, tl)
        ticket_subject = as_str(
            as_dict(as_dict(envelope.get("payload")).get("ticket")).get("subject")
        ) or None
        if not messages:
            tl.error(
                step="INTENT.SKIP",
                message="Empty classifier input — cannot run intent classification",
                data={"event_type": event_type, "ticket_id": ticket_id},
            )
            empty_body = (
                "We received this ticket but couldn't read any content. "
                "Please follow up with the customer to get the details of "
                "their request.\n\n"
                f"Reference: {tl.trace_id}"
            )
            await post_failure_comment(tl, ticket_id, empty_body, "EMPTY_EMAIL")
            await notify_triage_needed(
                tl,
                ticket_id=ticket_id,
                ticket_subject=None,
                failure_type="EMPTY_EMAIL",
                reason="Ticket received with no readable content.",
            )
            tl.finalize(outcome="VALIDATION_FAILURE", error_summary="empty classifier input")
            return

        classification = await classify_intent(messages=messages, tl=tl)

        await tag_ticket_with_intents(tl, ticket_id, classification)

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
            await post_failure_comment(
                tl, ticket_id, classifier_body, "CLASSIFICATION_FAILURE"
            )
            await notify_triage_needed(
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
            messages=messages,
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

        # Persist the agent turn (combined classifier + extractor JSON) so the
        # next follow-up email sees the prior decision as structured context.
        await persist_agent_turn(tl, ticket_id, classification, extraction)

        # ── Step 3: FLIGHT_OPTIONS — Trexedia search + internal comment + customer reply ──
        flight_opts = extraction.by_intent.get("FLIGHT_OPTIONS")
        if flight_opts is not None:
            envelope_payload = as_dict(envelope.get("payload")) or envelope
            author = as_dict(envelope_payload.get("author"))
            customer_email = as_str(author.get("email"))
            customer_name = as_str(author.get("name"))
            raw_cc = envelope_payload.get("cc") or []
            cc_emails = [c for c in raw_cc if isinstance(c, str) and c.strip()]

            non_success_handled = await handle_non_success(
                tl,
                ticket_id,
                flight_opts.payload,
                ticket_subject=ticket_subject,
                customer_email=customer_email or None,
                cc_emails=cc_emails or None,
                envelope_payload=envelope_payload,
            )
            if not non_success_handled:
                await send_outputs(
                    tl,
                    ticket_id,
                    flight_opts.payload,
                    customer_email=customer_email or None,
                    customer_name=customer_name or None,
                    cc_emails=cc_emails or None,
                    envelope_payload=envelope_payload,
                )

        tl.finalize(outcome="SUCCESS")

    except Exception as e:
        tl.error(
            step="PROCESS_MESSAGE",
            message="Failed to process inbox message",
            data={"error": f"{type(e).__name__}: {e}"},
        )
        tl.finalize(outcome="PROCESSING_FAILURE", error_summary=str(e))
        # Fire the system-failure alert. The S3 flush happens in `finally`
        # right after this — the link in the email points at that object,
        # which will exist by the time anyone clicks it.
        await notify_system_failure(tl, outcome="PROCESSING_FAILURE", error=e)
        raise
    finally:
        # Drain the background TTL refresh before we exit so the write
        # completes within this message's lifecycle rather than bleeding into
        # the next one. The task itself swallows DDB errors and traces them —
        # awaiting cannot raise.
        if ttl_refresh_task is not None:
            await ttl_refresh_task

        # Flush the trace to S3 (swallowed so a flush error never re-queues the message)
        try:
            await flush_logs_to_s3(tl)
        except Exception:
            logger.exception("Failed to flush trace logs to S3")
