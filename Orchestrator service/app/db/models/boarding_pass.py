from sqlalchemy import Column, String, ForeignKey, TIMESTAMP, Text, func
from sqlalchemy.dialects.postgresql import UUID
import uuid

from app.db.base import Base


class BoardingPass(Base):
    __tablename__ = "boarding_passes"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    ticket_id = Column(UUID, ForeignKey("airline_tickets.id"))

    status = Column(String(20))
    file_url = Column(Text)
    gate = Column(String(10))
    boarding_time = Column(TIMESTAMP)
    created_at = Column(TIMESTAMP, default=func.now())
    updated_at = Column(TIMESTAMP, default=func.now(), onupdate=func.now())