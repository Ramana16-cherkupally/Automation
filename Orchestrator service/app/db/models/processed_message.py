from datetime import datetime
from typing import Optional

from sqlalchemy import String, DateTime, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ProcessedMessage(Base):
    """Idempotency record for inbox-queue messages.

    SQS is at-least-once: a message whose processing succeeded can be
    redelivered (delete failure, visibility-timeout expiry). One row is
    written per trace_id once a message reaches a terminal outcome, and
    `process_message` skips any trace_id that already has a row — without
    this, a redelivery would re-run the pipeline and send the customer a
    duplicate reply. Retryable failures (PROCESSING_FAILURE) are never
    recorded so SQS redelivery still works for transient errors.
    """

    __tablename__ = "processed_messages"

    trace_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    ticket_id: Mapped[Optional[str]] = mapped_column(
        String(64), nullable=True, index=True
    )
    outcome: Mapped[str] = mapped_column(String(64), nullable=False)
    processed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
