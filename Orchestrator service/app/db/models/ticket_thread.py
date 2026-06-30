from datetime import datetime

from sqlalchemy import String, Text, DateTime, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class TicketThread(Base):
    __tablename__ = "ticket_threads"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    zoho_thread_id: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    zoho_ticket_id: Mapped[str] = mapped_column(String(64), index=True)
    trace_id: Mapped[str] = mapped_column(String(36), nullable=True, index=True)
    direction: Mapped[str] = mapped_column(String(32), nullable=True)
    channel: Mapped[str] = mapped_column(String(64), nullable=True)
    author_email: Mapped[str] = mapped_column(String(256), nullable=True)
    author_name: Mapped[str] = mapped_column(String(256), nullable=True)
    author_type: Mapped[str] = mapped_column(String(64), nullable=True)
    content: Mapped[str] = mapped_column(Text, nullable=True)
    summary: Mapped[str] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
