import logging
from fastapi import APIRouter, HTTPException, Request, status
from typing import Dict
from app.services import process_zoho_webhook
from app.models import WebhookResponse

router = APIRouter(prefix="/webhooks", tags=["webhooks"])

logger = logging.getLogger(__name__)


@router.post("/zoho-desk", response_model=WebhookResponse, status_code=status.HTTP_200_OK)
async def zoho_desk_webhook(request: Request) -> WebhookResponse:
    """
    Webhook endpoint for Zoho Desk ticket events.
    
    Handles all ticket add and update events from Zoho Desk.
    
    Args:
        request: HTTP request containing Zoho Desk webhook payload
        
    Returns:
        WebhookResponse with success status and message
        
    Raises:
        HTTPException: If payload is invalid or processing fails
    """
    try:
        # Parse request body
        payload = await request.json()
        
        # Log incoming webhook
        logger.info(f"Received Zoho Desk webhook: {payload.get('module')}/{payload.get('action')}")
        
        # Validate required fields
        if not payload.get("module") or not payload.get("action"):
            logger.warning("Missing required fields in webhook payload")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Missing required fields: module and action"
            )
        
        # Process the webhook
        result = await process_zoho_webhook(payload)
        
        if not result.get("success"):
            logger.error(f"Webhook processing failed: {result.get('message')}")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=result.get("message", "Unknown error")
            )
        
        logger.info(f"Webhook processed successfully: {result.get('message')}")
        
        return WebhookResponse(
            success=True,
            message=result.get("message", "Webhook processed successfully"),
            event_id=result.get("ticket_id")
        )
        
    except Exception as e:
        logger.error(f"Error processing webhook: {str(e)}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error processing webhook: {str(e)}"
        )


@router.get("/health", response_model=Dict[str, str])
async def webhook_health():
    """Health check endpoint for webhooks"""
    return {
        "status": "healthy",
        "message": "Webhook service is operational"
    }
