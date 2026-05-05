from sqlalchemy import Column, String, ForeignKey, Date
from sqlalchemy.dialects.postgresql import UUID
import uuid

from app.db.base import Base


class Passenger(Base):
    __tablename__ = "passengers"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    booking_id = Column(UUID, ForeignKey("bookings.id"))

    title = Column(String(10))
    first_name = Column(String(100))
    last_name = Column(String(100))
    email = Column(String(100))
    phone = Column(String(20))

    date_of_birth = Column(Date)
    passport_no = Column(String(50))
    nationality = Column(String(50))