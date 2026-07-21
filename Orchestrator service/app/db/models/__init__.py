"""SQLAlchemy ORM models mapped to PostgreSQL tables.

Importing this package registers every model with ``Base.metadata`` so that
``Base.metadata.create_all`` / Alembic autogenerate can discover them.
"""

from app.db.models.branch import Branch, BranchAddress, BranchContact
from app.db.models.company import Company
from app.db.models.department import Department
from app.db.models.employee import (
    Employee,
    EmployeeAddress,
    EmployeeApprover,
    EmployeeFrequentFlyerMembership,
    EmployeePassport,
)
from app.db.models.grade import Grade
from app.db.models.travel_preferences import (
    EmployeeDomesticAirlinePreference,
    EmployeeDomesticCarRentalPreference,
    EmployeeInternationalAirlinePreference,
    EmployeeInternationalCarRentalPreference,
    EmployeeTravelPreferences,
)
from app.db.models.booking import Booking
from app.db.models.passenger import Passenger
from app.db.models.flight_segment import FlightSegment
from app.db.models.airline_ticket import AirlineTicket
from app.db.models.boarding_pass import BoardingPass
from app.db.models.fare_details import FareDetails
from app.db.models.airline_checkin_config import AirlineCheckinConfig
from app.db.models.zoho_ticket import Ticket
from app.db.models.ticket_thread import TicketThread
from app.db.models.trace_id_mapping import TraceIdMapping
from app.db.models.processed_message import ProcessedMessage


__all__ = [
    "Branch",
    "BranchAddress",
    "BranchContact",
    "Company",
    "Department",
    "Employee",
    "EmployeeAddress",
    "EmployeeApprover",
    "EmployeeDomesticAirlinePreference",
    "EmployeeDomesticCarRentalPreference",
    "EmployeeFrequentFlyerMembership",
    "EmployeeInternationalAirlinePreference",
    "EmployeeInternationalCarRentalPreference",
    "EmployeePassport",
    "EmployeeTravelPreferences",
    "Grade",
    "Booking",
    "Passenger",
    "FlightSegment",
    "AirlineTicket",
    "BoardingPass",
    "FareDetails",
    "AirlineCheckinConfig",
    "Ticket",
    "TicketThread",
    "TraceIdMapping",
    "ProcessedMessage",
]
