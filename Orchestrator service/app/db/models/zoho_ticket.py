from datetime import datetime
from typing import Optional

from sqlalchemy import Boolean, String, Text, DateTime, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Ticket(Base):
    __tablename__ = "tickets"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    zoho_ticket_id: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    ticket_number: Mapped[str] = mapped_column(String(64), nullable=True)
    subject: Mapped[str] = mapped_column(String(512), nullable=True)
    customer_email: Mapped[str] = mapped_column(String(256), nullable=True)
    customer_name: Mapped[str] = mapped_column(String(256), nullable=True)
    channel: Mapped[str] = mapped_column(String(64), nullable=True)
    department_id: Mapped[str] = mapped_column(String(64), nullable=True)
    thread_content: Mapped[str] = mapped_column(Text, nullable=True)
    thread_summary: Mapped[str] = mapped_column(Text, nullable=True)
    is_handed_over: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default="false"
    )
    handed_over_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    handed_over_reason: Mapped[Optional[str]] = mapped_column(
        String(128), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
