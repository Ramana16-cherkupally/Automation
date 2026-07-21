from pydantic import BaseModel
from typing import Optional

class WebhookResponse(BaseModel):
    """Webhook response model"""
    success: bool
    message: str
    event_id: Optional[str] = None
