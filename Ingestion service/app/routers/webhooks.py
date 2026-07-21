import logging
from datetime import datetime, timezone
from typing import Any, Dict, List, cast

import jwt
from fastapi import APIRouter, Depends, Request, status
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.models import WebhookResponse
from app.services import process_zoho_webhook
from app.services.webhook_handler import EVENT_TICKET_THREAD_ADD
from app.config import settings
from app.services.auth import verify_zoho_jwt
from app.services.logging import TraceLogger, flush_logs_to_s3, notify_system_failure

router = APIRouter(prefix="/webhook", tags=["webhook"])

logger = logging.getLogger(__name__)


@router.post("/zoho-desk", status_code=status.HTTP_200_OK)
async def zoho_desk_webhook(request: Request, db: AsyncSession = Depends(get_db)):
    """
    Webhook endpoint for Zoho Desk ticket events.

    Flow:
      1. Mint a per-request trace_id
      2. JWKS validation
         - Fails  → return 401 (logs flushed under `unauthorised-requests/`)
         - Passes → continue
      3. Parse payload, extract ticketId
      4. Process event
      5. Return 200
    """
    tl = TraceLogger(service="ingestion-service", environment=settings.environment)
    try:
        return await _handle_zoho_webhook(request, db, tl)
    except Exception as e:
        tl.error(
            step="UNHANDLED",
            message="Unhandled exception while processing webhook",
            data={"error": f"{type(e).__name__}: {e}"},
        )
        tl.finalize(outcome="PROCESSING_FAILURE", error_summary=str(e))
        await _safe_flush(tl)
        await notify_system_failure(
            tl,
            outcome="PROCESSING_FAILURE",
            error_message=str(e),
            error=e,
        )
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={"detail": "Internal server error"},
        )


async def _handle_zoho_webhook(request: Request, db: AsyncSession, tl: TraceLogger):
    tl.info(
        step="INIT",
        message="trace_id generated",
        data={"trace_id": tl.trace_id},
    )

    # --- Step 0: Capture raw request for audit (stored as top-level key, not in logs) ---
    raw_body: Any = None
    try:
        raw_body = await request.json()
    except Exception:
        raw_body = (await request.body()).decode("utf-8", errors="replace")

    tl.data = {
        "headers": {
            "x-zdesk-jwt": request.headers.get("x-zdesk-jwt", ""),
            "content-type": request.headers.get("content-type", ""),
            "user-agent": request.headers.get("user-agent", ""),
            "x-zoho-event": request.headers.get("x-zoho-event", ""),
            "x-forwarded-for": request.headers.get("x-forwarded-for", ""),
            "cf-connecting-ip": request.headers.get("cf-connecting-ip", ""),
            "host": request.headers.get("host", ""),
        },
        "payload": raw_body,
    }

    # --- Step 1: JWKS validation ---
    token = request.headers.get("x-zdesk-jwt")

    if not token:
        tl.error(
            step="HMAC_VALIDATION",
            message="HMAC validation failed. Rejecting request.",
            data={"header_present": False, "reason": "header_missing"},
        )
        tl.finalize(outcome="HMAC_FAILURE", error_summary="X-ZDesk-JWT header missing")
        await _safe_flush(tl)
        return JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"detail": "Missing X-ZDesk-JWT header"},
        )

    try:
        await verify_zoho_jwt(token)
    except jwt.InvalidTokenError as e:
        tl.error(
            step="HMAC_VALIDATION",
            message="HMAC validation failed. Rejecting request.",
            data={
                "header_present": True,
                "reason": "signature_mismatch",
                "error": f"{type(e).__name__}: {e}",
            },
        )
        tl.finalize(outcome="HMAC_FAILURE", error_summary=str(e))
        await _safe_flush(tl)
        return JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"detail": "Invalid or expired JWT"},
        )

    tl.info(
        step="HMAC_VALIDATION",
        message="HMAC validation passed",
        data={"header_present": True},
    )

    # --- Step 2: Parse payload ---
    try:
        body: Any = await request.json()
        events: List[Dict[str, Any]] = cast(
            List[Dict[str, Any]], body if isinstance(body, list) else [body]
        )
    except Exception as e:
        tl.error(step="PAYLOAD_PARSE", message="Failed to parse request body", data={"error": str(e)})
        tl.finalize(outcome="PARSE_FAILURE", error_summary=str(e))
        await _safe_flush(tl)
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={"detail": "Invalid JSON body"},
        )

    # Use first event to extract ticket_id for trace resolution
    first_event = events[0] if events else {}
    event_type = first_event.get("eventType", "")
    payload = first_event.get("payload", {})

    # Extract ticket_id depending on event type
    # For Ticket_Add the ticket is the top-level "id".
    # For Ticket_Thread_Add the top-level "id" is the *thread* id;
    # the actual ticket id lives in "ticketId".
    if event_type == EVENT_TICKET_THREAD_ADD:
        ticket_id: str = payload.get("ticketId", "")
    else:
        ticket_id: str = payload.get("id", "")

    payload_size = len(await request.body())
    tl.info(
        step="PAYLOAD_PARSE",
        message="Zoho payload parsed",
        data={
            "event_type": event_type,
            "ticket_id": ticket_id,
            "payload_size_bytes": payload_size,
            "event_count": len(events),
        },
    )
    tl.ticket_id = ticket_id or None

    # --- Step 3: Process events ---
    results: List[Dict[str, Any]] = []
    for event in events:
        et = event.get("eventType", "")
        if not et:
            tl.warning(step="PAYLOAD_PARSE", message="Missing eventType in event")
            tl.finalize(outcome="VALIDATION_FAILURE", error_summary="Missing eventType")
            await _safe_flush(tl)
            return JSONResponse(
                status_code=status.HTTP_400_BAD_REQUEST,
                content={"detail": "Missing required field: eventType"},
            )

        result = await process_zoho_webhook(event, db, tl=tl)

        if not result.get("success"):
            error_message = result.get("message") or "Unknown error"
            tl.error(
                step="COMPLETE",
                message=f"Processing failed: {error_message}",
                data={"event_type": et},
            )
            tl.finalize(outcome="PROCESSING_FAILURE", error_summary=error_message)
            await _safe_flush(tl)
            await notify_system_failure(
                tl,
                outcome="PROCESSING_FAILURE",
                error_message=error_message,
            )
            return JSONResponse(
                status_code=status.HTTP_400_BAD_REQUEST,
                content={"detail": error_message},
            )

        results.append(result)

    # --- Step 4: Success ---
    tl.info(
        step="COMPLETE",
        message="Ingestion complete. Returning HTTP 200.",
        data={
            "trace_id": tl.trace_id,
            "events_processed": len(results),
        },
    )
    tl.finalize(outcome="SUCCESS")
    await _safe_flush(tl)

    return WebhookResponse(
        success=True,
        message=f"Processed {len(results)} event(s) successfully",
        event_id=results[0].get("ticket_id") if results else None,
    )


async def _safe_flush(tl: TraceLogger) -> None:
    """Flush logs to S3, swallowing errors so the HTTP response is never blocked.

    Called exactly once per request (after `tl.finalize`), so it also emits the
    per-request summary line — same shape as the orchestrator/resolver ones —
    making every outcome findable from CloudWatch alone.
    """
    try:
        await flush_logs_to_s3(tl)
    except Exception:
        logger.exception("Failed to flush trace logs to S3")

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


@router.get("/health", response_model=Dict[str, str])
async def webhook_health() -> Dict[str, str]:
    """Health check endpoint for webhooks"""
    return {"status": "healthy", "message": "Webhook service is operational"}
