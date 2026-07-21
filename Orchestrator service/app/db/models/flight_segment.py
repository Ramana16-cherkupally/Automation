from sqlalchemy import Column, String, Integer, ForeignKey, TIMESTAMP
from sqlalchemy.dialects.postgresql import UUID
import uuid

from app.db.base import Base


class FlightSegment(Base):
    __tablename__ = "flight_segments"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    booking_id = Column(UUID, ForeignKey("bookings.id"))

    segment_index = Column(Integer)
    departure_airport = Column(String(10))
    arrival_airport = Column(String(10))

    departure_time = Column(TIMESTAMP)
    arrival_time = Column(TIMESTAMP)

    flight_number = Column(String(20))
    airline = Column(String(10))
    stops = Column(Integer)