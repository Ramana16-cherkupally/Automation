from typing import Optional

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Employee
from app.db.session import async_session_factory
from app.services.logging import TraceLogger


async def validate_author_is_employee(
    tl: TraceLogger, author_email: Optional[str], ticket_id: Optional[str]
) -> Optional[Employee]:
    """Look up the author on the employees table and emit EMPLOYEE_VALIDATE
    trace entries for the result. Returns the matched employee, or ``None`` when
    the email is missing or no active employee matches."""
    if not author_email:
        tl.warning(
            step="EMPLOYEE_VALIDATE",
            message="Skipping employee validation: author_email missing from payload",
            data={"ticket_id": ticket_id},
        )
        return None

    async with async_session_factory() as session:
        employee = await _find_employee_by_email(session, author_email)

    if employee is None:
        tl.warning(
            step="EMPLOYEE_VALIDATE",
            message="Author is not a registered employee",
            data={"author_email": author_email, "ticket_id": ticket_id},
        )
        return None

    tl.info(
        step="EMPLOYEE_VALIDATE",
        message="Author matched to employee record",
        data={
            "author_email": author_email,
            "employee_id": str(employee.id),
            "employee_code": employee.employee_id,
            "company_id": str(employee.company_id),
            "branch_id": str(employee.branch_id),
        },
    )
    return employee


async def _find_employee_by_email(session: AsyncSession, email: str) -> Optional[Employee]:
    normalized = email.strip().lower()
    stmt = (
        select(Employee)
        .where(
            or_(
                Employee.email.ilike(normalized),
                Employee.alternate_email.ilike(normalized),
            )
        )
        .where(Employee.is_active.is_(True))
    )
    result = await session.execute(stmt)
    return result.scalars().first()
