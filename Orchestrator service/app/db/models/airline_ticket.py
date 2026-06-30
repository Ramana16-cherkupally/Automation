from sqlalchemy import Column, String, ForeignKey, TIMESTAMP
from sqlalchemy.dialects.postgresql import UUID
import uuid

from app.db.base import Base


class AirlineTicket(Base):
    __tablename__ = "airline_tickets"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)

    passenger_id = Column(UUID, ForeignKey("passengers.id"))
    segment_id = Column(UUID)

    airline_pnr = Column(String(20))
    ticket_number = Column(String(50))
    ticket_status = Column(String(20))

    seat_number = Column(String(10))
    cancel_key = Column(String(100))
    issued_at = Column(TIMESTAMP)