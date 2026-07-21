from datetime import datetime

from sqlalchemy import String, Text, DateTime, func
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
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class TraceIdMapping(Base):
    __tablename__ = "trace_id_mapping"

    ticket_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    trace_id: Mapped[str] = mapped_column(String(36), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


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
