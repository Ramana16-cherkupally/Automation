from pydantic import BaseModel
from typing import Optional, Any, Dict
from datetime import datetime
from enum import Enum


class EventType(str, Enum):
    """Zoho Desk webhook event types"""
    TICKET_ADD = "ticket.add"
    TICKET_UPDATE = "ticket.update"


class TicketData(BaseModel):
    """Zoho Desk ticket data model"""
    id: str
    subject: str
    description: Optional[str] = None
    status: Optional[str] = None
    priority: Optional[str] = None
    assigned_to: Optional[Dict[str, Any]] = None
    customer: Optional[Dict[str, Any]] = None
    created_time: Optional[str] = None
    modified_time: Optional[str] = None
    custom_fields: Optional[Dict[str, Any]] = None

    class Config:
        extra = "allow"


class ZohoDeskEvent(BaseModel):
    """Zoho Desk webhook event model"""
    event_type: str
    data: TicketData
    timestamp: Optional[str] = None

    class Config:
        extra = "allow"


class ZohoDeskWebhookPayload(BaseModel):
    """Complete Zoho Desk webhook payload"""
    module: str  # e.g., "tickets"
    action: str  # e.g., "add", "update"
    event: Dict[str, Any]
    timestamp: Optional[datetime] = None

    class Config:
        extra = "allow"


class WebhookResponse(BaseModel):
    """Webhook response model"""
    success: bool
    message: str
    event_id: Optional[str] = None
