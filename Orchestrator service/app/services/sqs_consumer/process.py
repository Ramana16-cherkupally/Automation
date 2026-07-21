"""Top-level SQS message processor for the orchestrator inbox queue.

Owns the lifecycle of one inbound message:
    1. Parse envelope; adopt the trace_id minted by the ingestion service.
    2. Check handover state — handed-over tickets skip the pipeline entirely.
    3. Persist the customer turn to the DDB conversation cache (and kick off
       a background TTL refresh on Ticket_Thread_Add events).
    4. Build the LLM context (DDB cache → Zoho fallback → envelope fallback).
    5. Run intent classification.
    6. Run per-intent entity extraction.
    7. Persist the agent turn to the DDB conversation cache.
    8. For FLIGHT_OPTIONS, search Trexedia and send a single comment + reply.
    9. Drain the background TTL refresh; flush the trace to S3.

Raises on processing failure so the poller leaves the message on the queue
for SQS to redeliver after the visibility timeout.
"""
from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from app.config import settings
from app.services.logging import TraceLogger, flush_logs_to_s3, notify_system_failure
from app.services.pipeline.entity_extractor import EntityExtraction, extract_entities
from app.services.pipeline.intent import IntentClassification, classify_intent
from app.services.sqs_consumer._utils import as_dict, as_str
from app.services.sqs_consumer.attachments import enrich_with_attachments
from app.services.sqs_consumer.context import build_classifier_messages
from app.services.sqs_consumer.flight_options import handle_non_success, send_outputs
from app.services.sqs_consumer.handover import (
    is_ticket_handed_over,
    mark_ticket_handed_over,
    notify_followup_on_handed_over,
)
from app.services.sqs_consumer.idempotency import (
    TERMINAL_OUTCOMES,
    get_processed_outcome,
    mark_processed,
)
from app.services.sqs_consumer.persistence import persist_agent_turn, persist_user_turn
from app.services.sqs_consumer.triage import (
    notify_triage_needed,
    post_failure_comment,
    tag_ticket_with_intents,
)

logger = logging.getLogger(__name__)


def _flight_options_confirmed_domestic(
    classification: IntentClassification,
    extraction: EntityExtraction,
) -> bool:
    """Deterministic veto against a false-positive INT-* tag on Indian routes.

    The LLM tagger decides DOM vs INT from a hand-maintained airport whitelist
    (``prompts/_shared.py``) that omits many domestic airports — e.g. Surat
    (STV) — so it mislabels some India-to-India routes as international. The
    airport resolver (``airportsdata``) knows every airport's country, and the
    FLIGHT_OPTIONS extractor already stamps ``isInternational`` per leg from it.
    When the INT-* tag rides *only* on FLIGHT_OPTIONS and the resolver placed
    every leg inside India (``isInternational is False``), the tag was a false
    positive, so we override it and let the pipeline proceed.

    Returns False (trust the tag, hand over) when an INT-* tag rides on any
    non-FLIGHT_OPTIONS intent, or when any leg is not confirmed domestic.

    TODO(intl-resolver): make DOM/INT fully deterministic and retire the prompt
    whitelist. Blocked because the resolver is India-hinted and returns
    "unknown" for foreign cities rather than their country, so genuine INT
    *detection* (and TICKET_ISSUANCE / BOARDING_PASS routes) still relies on the
    LLM tag. See docs/international-classification.md.
    """
    int_results = [
        r for r in classification.results if any(t.startswith("INT-") for t in r.tags)
    ]
    if not int_results or any(r.intent != "FLIGHT_OPTIONS" for r in int_results):
        return False
    fo = extraction.by_intent.get("FLIGHT_OPTIONS")
    if fo is None:
        return False
    payloads = fo.payload.get("payloads")
    if not isinstance(payloads, list) or not payloads:
        return False
    return all(
        isinstance(p, dict) and p.get("isInternational") is False for p in payloads
    )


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
            "Inbox message received: event_type=%s ticket_id=%s trace_id=%s",
            event_type,
            ticket_id,
            tl.trace_id,
        )
        logger.debug(
            "Inbox envelope: %s", json.dumps(envelope, indent=2, ensure_ascii=False)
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

        # ── Idempotency gate ──
        # SQS is at-least-once. If this trace_id already reached a terminal
        # outcome (e.g. a reply was sent but the queue delete failed), skip
        # the pipeline entirely so the customer never gets a duplicate reply.
        if trace_id:
            prior_outcome = await get_processed_outcome(tl, trace_id)
            if prior_outcome is not None:
                tl.info(
                    step="IDEMPOTENCY.DUPLICATE",
                    message="Message already processed; skipping redelivery",
                    data={"trace_id": trace_id, "prior_outcome": prior_outcome},
                )
                tl.finalize(outcome="DUPLICATE_DELIVERY_SKIPPED")
                return

        # ── Handover gate ──
        # If this ticket was handed over to agents on a previous pipeline
        # failure, persist the customer turn for audit and alert agents
        # directly — do not run the AI pipeline.
        if ticket_id and await is_ticket_handed_over(ticket_id):
            tl.info(
                step="HANDOVER.DETECTED",
                message="Ticket is handed over; skipping pipeline and alerting agents",
                data={"ticket_id": ticket_id, "event_type": event_type},
            )
            payload = envelope.get("payload") or {}
            ticket = as_dict(payload.get("ticket"))
            ticket_subject = as_str(ticket.get("subject")) or None
            message = as_dict(payload.get("message"))
            thread_content = as_str(message.get("content"))

            # Persist the customer turn so the conversation record is complete.
            await persist_user_turn(tl, envelope, event_type, ticket_id)

            # Look up the handover reason for context in the alert.
            handed_over_reason: Optional[str] = None
            try:
                from sqlalchemy import select
                from app.db.models.zoho_ticket import Ticket
                from app.db.session import async_session_factory
                async with async_session_factory() as session:
                    stmt = select(Ticket.handed_over_reason).where(
                        Ticket.zoho_ticket_id == ticket_id
                    )
                    result = await session.execute(stmt)
                    handed_over_reason = result.scalar()
            except Exception:
                pass

            await notify_followup_on_handed_over(
                tl,
                ticket_id=ticket_id,
                ticket_subject=ticket_subject,
                handed_over_reason=handed_over_reason,
                thread_content=thread_content,
            )
            tl.finalize(outcome="HANDOVER_FOLLOWUP_ALERTED")
            return

        # Fold any attachment/inline-image text into the customer message
        # BEFORE it is persisted or classified, so OCR'd content rides the same
        # path as body text — DDB cache, classifier/extractor context, and
        # carry-forward — with no other call-site changes. Best-effort: a
        # failure here leaves the original text untouched.
        await enrich_with_attachments(envelope, tl)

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
            if ticket_id:
                await mark_ticket_handed_over(tl, ticket_id, reason="EMPTY_EMAIL")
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
            if ticket_id:
                await mark_ticket_handed_over(
                    tl, ticket_id, reason="CLASSIFICATION_FAILURE"
                )
            tl.finalize(
                outcome="CLASSIFICATION_FAILURE",
                error_summary=classification.failure_reason or "model escalated without a reason",
            )
            return

        # OUT_OF_SCOPE: the request is outside the supported travel use cases.
        # Hand over to the agent — the pipeline cannot handle these.
        if classification.is_out_of_scope:
            tl.warning(
                step="INTENT.OUT_OF_SCOPE",
                message="Model classified request as OUT_OF_SCOPE; handing over to agent",
                data={
                    "raw_response": classification.raw_response,
                    "usage": classification.usage,
                },
            )
            out_of_scope_body = (
                "This request is outside the supported scope of the automated pipeline. "
                "Please review and respond manually.\n\n"
                f"Reference: {tl.trace_id}"
            )
            await post_failure_comment(
                tl, ticket_id, out_of_scope_body, "OUT_OF_SCOPE"
            )
            await notify_triage_needed(
                tl,
                ticket_id=ticket_id,
                ticket_subject=ticket_subject,
                failure_type="OUT_OF_SCOPE",
                reason="Request is outside the supported travel use cases.",
            )
            if ticket_id:
                await mark_ticket_handed_over(
                    tl, ticket_id, reason="OUT_OF_SCOPE"
                )
            tl.finalize(
                outcome="OUT_OF_SCOPE",
                error_summary="request outside supported scope",
            )
            return

        # ── Step 2: per-intent entity extraction ──
        # Runs before the INTERNATIONAL gate so the resolver-stamped
        # `isInternational` flag is available to veto a mis-tagged Indian route.
        extraction = await extract_entities(
            classification=classification,
            messages=messages,
            tl=tl,
        )

        # INTERNATIONAL: the pipeline cannot service international trips — the
        # airport resolver only knows Indian airports, so an INT-* request would
        # otherwise die downstream with a misleading "city could not be resolved"
        # error. The LLM tagger flags INT-* from a hand-maintained airport
        # whitelist that omits some domestic airports (e.g. Surat/STV), so we let
        # the deterministic resolver veto a false positive on an all-India
        # FLIGHT_OPTIONS route before handing over. A ticket mixing domestic and
        # international legs is still handed over whole (no partial automation).
        is_international = classification.is_international
        if is_international and _flight_options_confirmed_domestic(
            classification, extraction
        ):
            tl.info(
                step="INTENT.INTERNATIONAL_OVERRIDE",
                message=(
                    "LLM tagged INT-* but the resolver placed every FLIGHT_OPTIONS "
                    "leg in India; treating as domestic and continuing"
                ),
                data={"tags": [t for r in classification.results for t in r.tags]},
            )
            is_international = False

        if is_international:
            tl.warning(
                step="INTENT.INTERNATIONAL",
                message="Request is international (INT-* tag); handing over to agent",
                data={
                    "intents": classification.intents,
                    "tags": [t for r in classification.results for t in r.tags],
                    "usage": classification.usage,
                },
            )
            international_body = (
                "This is an international travel request, which the automated "
                "pipeline does not handle. Please review and respond manually.\n\n"
                f"Reference: {tl.trace_id}"
            )
            await post_failure_comment(
                tl, ticket_id, international_body, "INTERNATIONAL"
            )
            await notify_triage_needed(
                tl,
                ticket_id=ticket_id,
                ticket_subject=ticket_subject,
                failure_type="INTERNATIONAL",
                reason="International travel request — not serviceable by the pipeline.",
            )
            if ticket_id:
                await mark_ticket_handed_over(tl, ticket_id, reason="INTERNATIONAL")
            tl.finalize(
                outcome="INTERNATIONAL",
                error_summary="international travel request handed over to agent",
            )
            return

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

        # ── Step 3: FLIGHT_OPTIONS — Trexedia search + internal comment + customer reply ──
        # The search outcome (e.g. "no flights, asked for alternative dates") is
        # only known after this step, so the agent turn is persisted afterwards
        # with that outcome folded in.
        agent_outcome: Optional[Dict[str, Any]] = None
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
                customer_name=customer_name or None,
                cc_emails=cc_emails or None,
                envelope_payload=envelope_payload,
            )
            if not non_success_handled:
                agent_outcome = await send_outputs(
                    tl,
                    ticket_id,
                    flight_opts.payload,
                    ticket_subject=ticket_subject,
                    customer_email=customer_email or None,
                    customer_name=customer_name or None,
                    cc_emails=cc_emails or None,
                    envelope_payload=envelope_payload,
                )

        # Persist the agent turn (classifier + extractor JSON, plus the search
        # outcome) so the next follow-up email sees the prior decision — and what
        # we told the customer — as structured context.
        await persist_agent_turn(tl, ticket_id, classification, extraction, agent_outcome)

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

        # Record terminal outcomes so a redelivery of this message is skipped.
        # Retryable failures (PROCESSING_FAILURE) are not recorded — SQS
        # redelivery is how transient errors get retried.
        if trace_id and tl.outcome in TERMINAL_OUTCOMES:
            await mark_processed(tl, trace_id, ticket_id or None, tl.outcome)

        # Flush the trace to S3 (swallowed so a flush error never re-queues the message)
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
