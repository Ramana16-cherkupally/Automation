from sqlalchemy import Column, Integer, String, DateTime
from datetime import datetime
from app.db.base import Base


class AirlineCheckinConfig(Base):
    __tablename__ = "airline_checkin_config"

    id = Column(Integer, primary_key=True, index=True)
    airline_code = Column(String(20), unique=True, nullable=False)

    checkin_open_hours = Column(Integer, nullable=False)
    checkin_close_minutes = Column(Integer, nullable=False)

    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow)