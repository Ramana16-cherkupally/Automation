import logging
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
from app.services.logging import TraceLogger, resolve_trace_id, flush_logs_to_s3

router = APIRouter(prefix="/webhook", tags=["webhook"])

logger = logging.getLogger(__name__)


@router.post("/zoho-desk", status_code=status.HTTP_200_OK)
async def zoho_desk_webhook(request: Request, db: AsyncSession = Depends(get_db)):
    """
    Webhook endpoint for Zoho Desk ticket events.

    Flow:
      1. Generate provisional trace ID
      2. JWKS validation
         - Fails  → return 401
         - Passes → continue
      3. Parse payload, extract ticketId
      4. Resolve trace_id via Aurora trace_id_mapping
      5. Process event
      6. Return 200
    """
    tl = TraceLogger(service="ingestion-service", environment=settings.environment)

    tl.info(
        step="INIT",
        message="Provisional trace_id generated",
        data={"provisional_trace_id": tl.provisional_trace_id},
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

    # --- Step 3: Resolve trace_id ---
    if ticket_id:
        try:
            resolved_id = await resolve_trace_id(ticket_id, tl.provisional_trace_id, db, tl)
            if resolved_id != tl.provisional_trace_id:
                tl.set_trace_id(resolved_id)
        except Exception as e:
            tl.error(
                step="TRACE_ID_RESOLVE",
                message="trace_id resolution failed, using provisional",
                data={"error": str(e)},
            )

    # --- Step 4: Process events ---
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
            tl.error(
                step="COMPLETE",
                message=f"Processing failed: {result.get('message')}",
                data={"event_type": et},
            )
            tl.finalize(outcome="PROCESSING_FAILURE", error_summary=result.get("message"))
            await _safe_flush(tl)
            return JSONResponse(
                status_code=status.HTTP_400_BAD_REQUEST,
                content={"detail": result.get("message", "Unknown error")},
            )

        results.append(result)

    # --- Step 5: Success ---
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
    """Flush logs to S3, swallowing errors so the HTTP response is never blocked."""
    try:
        await flush_logs_to_s3(tl)
    except Exception:
        logger.exception("Failed to flush trace logs to S3")


@router.get("/health", response_model=Dict[str, str])
async def webhook_health() -> Dict[str, str]:
    """Health check endpoint for webhooks"""
    return {"status": "healthy", "message": "Webhook service is operational"}
