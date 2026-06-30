from sqlalchemy import Column, String, Integer, DECIMAL, TIMESTAMP
from sqlalchemy.dialects.postgresql import UUID
import uuid

from app.db.base import Base


class Booking(Base):
    __tablename__ = "bookings"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    travel_request_no = Column(String(50), unique=True)
    trip_id = Column(Integer)

    requestor_id = Column(UUID)
    approver_id = Column(UUID)

    approver_type = Column(String(20))
    booking_platform = Column(String(20))

    fare_id = Column(String(100))
    pnr = Column(String(20), unique=True)

    status = Column(String(20))
    total_fare = Column(DECIMAL(12, 2))
    currency = Column(String(10))
    created_at = Column(TIMESTAMP)