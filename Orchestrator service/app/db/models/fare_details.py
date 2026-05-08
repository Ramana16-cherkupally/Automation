from sqlalchemy import Column, String, Boolean, Text, TIMESTAMP
from sqlalchemy.dialects.postgresql import UUID
import uuid

from app.db.base import Base


class FareDetails(Base):
    __tablename__ = "fare_details"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    fare_id = Column(String(100), unique=True)

    fare_type = Column(String(50))
    is_refundable = Column(Boolean)

    cancellation_rules = Column(Text)
    change_rules = Column(Text)
    baggage_info = Column(Text)

    fetched_at = Column(TIMESTAMP)