import logging
from typing import Any, Dict, List, cast

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.deps import require_zoho_jwt
from app.models import WebhookResponse
from app.services import process_zoho_webhook
from app.db import get_db

router = APIRouter(prefix="/webhook", tags=["webhook"])

logger = logging.getLogger(__name__)


@router.post(
    "/zoho-desk",
    response_model=WebhookResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_zoho_jwt)],
)
async def zoho_desk_webhook(request: Request, db: AsyncSession = Depends(get_db)) -> WebhookResponse:
    """
    Webhook endpoint for Zoho Desk ticket events.

    Handles all ticket add and update events from Zoho Desk.
    Authentication is handled by the require_zoho_jwt dependency.
    """
    logger.debug(f"[WEBHOOK] Full request headers: {dict(request.headers)}")
    
    logger.debug(f"[PAYLOAD] Full request body: {await request.json()}")
    
    # return WebhookResponse(
    #     success=True,
    #     message="Webhook received and processed successfully",
    #     event_id=None,
    # )

    body: Any = await request.json()
    events: List[Dict[str, Any]] = cast(
        List[Dict[str, Any]], body if isinstance(body, list) else [body]
    )
    logger.debug(f"[WEBHOOK] Received {len(events)} event(s)")

    results: List[Dict[str, Any]] = []
    for event in events:
        event_type: str = event.get("eventType", "")

        if not event_type:
            logger.warning("[WEBHOOK] Missing eventType in event")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Missing required field: eventType",
            )

        logger.debug(
            f"[WEBHOOK] Processing event: eventType={event_type}, orgId={event.get('orgId')}"
        )

        result = await process_zoho_webhook(event, db)

        if not result.get("success"):
            logger.error(f"[WEBHOOK] Processing failed: {result.get('message')}")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=result.get("message", "Unknown error"),
            )

        results.append(result)

    logger.debug("[WEBHOOK] All events processed successfully")

    return WebhookResponse(
        success=True,
        message=f"Processed {len(results)} event(s) successfully",
        event_id=results[0].get("ticket_id") if results else None,
    )


@router.get("/health", response_model=Dict[str, str])
async def webhook_health() -> Dict[str, str]:
    """Health check endpoint for webhooks"""
    return {"status": "healthy", "message": "Webhook service is operational"}