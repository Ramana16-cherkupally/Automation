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
]
