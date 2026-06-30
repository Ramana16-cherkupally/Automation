from datetime import datetime
from typing import Optional
from uuid import UUID

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import ARRAY, UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base

_SEAT_VALUES = "'Window','Aisle','Middle'"
_MEAL_VALUES = "'Vegetarian','Non-Vegetarian','Vegan','Kosher','Halal'"
_CAR_VALUES = "'Economy','SUV','Luxury'"
_INSURANCE_VALUES = "'Basic','Standard','Comprehensive'"


class EmployeeTravelPreferences(Base):
    __tablename__ = "employee_travel_preferences"
    __table_args__ = (
        CheckConstraint(
            f"domestic_seat_preference IN ({_SEAT_VALUES})",
            name="etp_domestic_seat_check",
        ),
        CheckConstraint(
            f"domestic_meal_preference IN ({_MEAL_VALUES})",
            name="etp_domestic_meal_check",
        ),
        CheckConstraint(
            f"international_seat_preference IN ({_SEAT_VALUES})",
            name="etp_international_seat_check",
        ),
        CheckConstraint(
            f"international_meal_preference IN ({_MEAL_VALUES})",
            name="etp_international_meal_check",
        ),
        CheckConstraint(
            f"domestic_car_type IN ({_CAR_VALUES})",
            name="etp_domestic_car_check",
        ),
        CheckConstraint(
            f"international_car_type IN ({_CAR_VALUES})",
            name="etp_international_car_check",
        ),
        CheckConstraint(
            f"domestic_insurance_coverage IN ({_INSURANCE_VALUES})",
            name="etp_domestic_insurance_check",
        ),
        CheckConstraint(
            f"international_insurance_coverage IN ({_INSURANCE_VALUES})",
            name="etp_international_insurance_check",
        ),
    )

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("employees.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )

    domestic_seat_preference: Mapped[Optional[str]] = mapped_column(Text)
    domestic_meal_preference: Mapped[Optional[str]] = mapped_column(Text)
    international_seat_preference: Mapped[Optional[str]] = mapped_column(Text)
    international_meal_preference: Mapped[Optional[str]] = mapped_column(Text)

    domestic_hotel_chains: Mapped[Optional[list[str]]] = mapped_column(ARRAY(Text))
    domestic_hotel_amenities: Mapped[Optional[list[str]]] = mapped_column(ARRAY(Text))
    international_hotel_chains: Mapped[Optional[list[str]]] = mapped_column(ARRAY(Text))
    international_hotel_amenities: Mapped[Optional[list[str]]] = mapped_column(ARRAY(Text))

    domestic_car_type: Mapped[Optional[str]] = mapped_column(Text)
    international_car_type: Mapped[Optional[str]] = mapped_column(Text)

    domestic_insurance_coverage: Mapped[Optional[str]] = mapped_column(Text)
    international_insurance_coverage: Mapped[Optional[str]] = mapped_column(Text)

    created_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.current_timestamp()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime,
        server_default=func.current_timestamp(),
        onupdate=func.current_timestamp(),
    )

    employee: Mapped["Employee"] = relationship(back_populates="travel_preferences")  # noqa: F821


class EmployeeDomesticAirlinePreference(Base):
    __tablename__ = "employee_domestic_airline_preferences"
    __table_args__ = (
        UniqueConstraint("employee_id", "airline_name", name="edap_employee_airline_uq"),
    )

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("employees.id", ondelete="CASCADE"),
        nullable=False,
    )
    airline_name: Mapped[str] = mapped_column(Text, nullable=False)

    employee: Mapped["Employee"] = relationship(  # noqa: F821
        back_populates="domestic_airline_preferences"
    )


class EmployeeInternationalAirlinePreference(Base):
    __tablename__ = "employee_international_airline_preferences"
    __table_args__ = (
        UniqueConstraint("employee_id", "airline_name", name="eiap_employee_airline_uq"),
    )

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("employees.id", ondelete="CASCADE"),
        nullable=False,
    )
    airline_name: Mapped[str] = mapped_column(Text, nullable=False)

    employee: Mapped["Employee"] = relationship(  # noqa: F821
        back_populates="international_airline_preferences"
    )


class EmployeeDomesticCarRentalPreference(Base):
    __tablename__ = "employee_domestic_car_rental_preferences"
    __table_args__ = (
        UniqueConstraint("employee_id", "company_name", name="edcrp_employee_company_uq"),
    )

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("employees.id", ondelete="CASCADE"),
        nullable=False,
    )
    company_name: Mapped[str] = mapped_column(Text, nullable=False)

    employee: Mapped["Employee"] = relationship(  # noqa: F821
        back_populates="domestic_car_rental_preferences"
    )


class EmployeeInternationalCarRentalPreference(Base):
    __tablename__ = "employee_international_car_rental_preferences"
    __table_args__ = (
        UniqueConstraint("employee_id", "company_name", name="eicrp_employee_company_uq"),
    )

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("employees.id", ondelete="CASCADE"),
        nullable=False,
    )
    company_name: Mapped[str] = mapped_column(Text, nullable=False)

    employee: Mapped["Employee"] = relationship(  # noqa: F821
        back_populates="international_car_rental_preferences"
    )
