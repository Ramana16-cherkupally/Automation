from datetime import date, datetime
from typing import Optional
from uuid import UUID

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


class Employee(Base):
    __tablename__ = "employees"

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    company_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("companies.id", ondelete="CASCADE"),
        nullable=False,
    )
    branch_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("branches.id"), nullable=False
    )
    department_id: Mapped[Optional[UUID]] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("departments.id")
    )
    grade_id: Mapped[Optional[UUID]] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("grades.id")
    )
    employee_id: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    first_name: Mapped[str] = mapped_column(Text, nullable=False)
    middle_name: Mapped[Optional[str]] = mapped_column(Text)
    last_name: Mapped[str] = mapped_column(Text, nullable=False)
    designation: Mapped[Optional[str]] = mapped_column(Text)
    tmc_id: Mapped[Optional[str]] = mapped_column(Text)
    primary_contact_number: Mapped[str] = mapped_column(Text, nullable=False)
    alternate_contact_number: Mapped[Optional[str]] = mapped_column(Text)
    email: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    alternate_email: Mapped[Optional[str]] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, server_default="true")
    created_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.current_timestamp()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime,
        server_default=func.current_timestamp(),
        onupdate=func.current_timestamp(),
    )

    company: Mapped["Company"] = relationship(back_populates="employees")  # noqa: F821
    branch: Mapped["Branch"] = relationship(back_populates="employees")  # noqa: F821
    department: Mapped[Optional["Department"]] = relationship(  # noqa: F821
        back_populates="employees"
    )
    grade: Mapped[Optional["Grade"]] = relationship(back_populates="employees")  # noqa: F821

    addresses: Mapped[list["EmployeeAddress"]] = relationship(
        back_populates="employee", cascade="all, delete-orphan"
    )
    approvers: Mapped[list["EmployeeApprover"]] = relationship(
        back_populates="employee",
        cascade="all, delete-orphan",
        foreign_keys="EmployeeApprover.employee_id",
    )
    frequent_flyer_memberships: Mapped[list["EmployeeFrequentFlyerMembership"]] = relationship(
        back_populates="employee", cascade="all, delete-orphan"
    )
    passports: Mapped[list["EmployeePassport"]] = relationship(
        back_populates="employee", cascade="all, delete-orphan"
    )
    travel_preferences: Mapped[Optional["EmployeeTravelPreferences"]] = relationship(  # noqa: F821
        back_populates="employee",
        cascade="all, delete-orphan",
        uselist=False,
    )
    domestic_airline_preferences: Mapped[
        list["EmployeeDomesticAirlinePreference"]  # noqa: F821
    ] = relationship(back_populates="employee", cascade="all, delete-orphan")
    international_airline_preferences: Mapped[
        list["EmployeeInternationalAirlinePreference"]  # noqa: F821
    ] = relationship(back_populates="employee", cascade="all, delete-orphan")
    domestic_car_rental_preferences: Mapped[
        list["EmployeeDomesticCarRentalPreference"]  # noqa: F821
    ] = relationship(back_populates="employee", cascade="all, delete-orphan")
    international_car_rental_preferences: Mapped[
        list["EmployeeInternationalCarRentalPreference"]  # noqa: F821
    ] = relationship(back_populates="employee", cascade="all, delete-orphan")


class EmployeeAddress(Base):
    __tablename__ = "employee_addresses"

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("employees.id", ondelete="CASCADE"),
        nullable=False,
    )
    address_line_1: Mapped[str] = mapped_column(Text, nullable=False)
    address_line_2: Mapped[str] = mapped_column(Text, nullable=False)
    address_line_3: Mapped[Optional[str]] = mapped_column(Text)
    country: Mapped[str] = mapped_column(Text, nullable=False)
    region_state: Mapped[str] = mapped_column(Text, nullable=False)
    city: Mapped[str] = mapped_column(Text, nullable=False)
    postal_code: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.current_timestamp()
    )

    employee: Mapped["Employee"] = relationship(back_populates="addresses")


class EmployeeApprover(Base):
    __tablename__ = "employee_approvers"
    __table_args__ = (
        UniqueConstraint("employee_id", "approval_sequence", name="employee_approvers_seq_uq"),
        UniqueConstraint("employee_id", "approver_id", name="employee_approvers_pair_uq"),
    )

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("employees.id", ondelete="CASCADE"),
        nullable=False,
    )
    approver_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("employees.id"), nullable=False
    )
    approval_sequence: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.current_timestamp()
    )

    employee: Mapped["Employee"] = relationship(
        back_populates="approvers", foreign_keys=[employee_id]
    )
    approver: Mapped["Employee"] = relationship(foreign_keys=[approver_id])


class EmployeeFrequentFlyerMembership(Base):
    __tablename__ = "employee_frequent_flyer_memberships"

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("employees.id", ondelete="CASCADE"),
        nullable=False,
    )
    airline_code: Mapped[str] = mapped_column(Text, nullable=False)
    membership_number: Mapped[str] = mapped_column(Text, nullable=False)
    alliance: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.current_timestamp()
    )

    employee: Mapped["Employee"] = relationship(back_populates="frequent_flyer_memberships")


class EmployeePassport(Base):
    __tablename__ = "employee_passports"

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), primary_key=True, server_default=func.gen_random_uuid()
    )
    employee_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        ForeignKey("employees.id", ondelete="CASCADE"),
        nullable=False,
    )
    passport_number: Mapped[str] = mapped_column(Text, nullable=False)
    country: Mapped[str] = mapped_column(Text, nullable=False)
    issue_date: Mapped[date] = mapped_column(Date, nullable=False)
    expiry_date: Mapped[date] = mapped_column(Date, nullable=False)
    remarks: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, server_default=func.current_timestamp()
    )

    employee: Mapped["Employee"] = relationship(back_populates="passports")
