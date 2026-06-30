from sqlalchemy import and_, exists, func
from sqlalchemy.orm import aliased

from app.db.models.ticket import Ticket
from app.db.models.passenger import Passenger
from app.db.models.flight_segment import FlightSegment
from app.db.models.booking import Booking
from app.db.models.employee import Employee
from app.db.models.airline_checkin_config import AirlineCheckinConfig
from app.db.models.boarding_pass import BoardingPass


def fetch_eligible_tickets(db):

    successful_boarding_pass = (
        db.query(BoardingPass.id)
        .filter(
            BoardingPass.ticket_id == Ticket.id,
            BoardingPass.status == "SUCCESS"
        )
        .exists()
    )

    rows = (
        db.query(
            Booking.id.label("booking_id"),
            Booking.pnr,

            func.concat(
                Employee.first_name,
                " ",
                Employee.last_name
            ).label("requestor_name"),

            Employee.email.label("requestor_email"),
            Employee.primary_contact_number.label("requestor_phone"),

            Passenger.id.label("passenger_id"),
            Passenger.first_name,
            Passenger.last_name,
            Passenger.email.label("passenger_email"),
            Passenger.phone.label("passenger_phone"),
            Passenger.date_of_birth,

            FlightSegment.airline,
            FlightSegment.flight_number,
            FlightSegment.departure_airport,
            FlightSegment.arrival_airport,
            FlightSegment.departure_time,
            FlightSegment.segment_index,

            Ticket.id.label("ticket_id"),
            Ticket.airline_pnr,
        )

        .join(Passenger, Ticket.passenger_id == Passenger.id)
        .join(FlightSegment, Ticket.segment_id == FlightSegment.id)
        .join(Booking, Passenger.booking_id == Booking.id)
        .join(Employee, Booking.requestor_id == Employee.id)

        .join(
            AirlineCheckinConfig,
            FlightSegment.airline == AirlineCheckinConfig.airline_code
        )

        .filter(
            Ticket.ticket_status == "CONFIRMED",
            Ticket.airline_pnr.isnot(None),

            ~successful_boarding_pass,

            func.now() >= (
                FlightSegment.departure_time -
                func.make_interval(
                    hours=AirlineCheckinConfig.checkin_open_hours
                )
            ),

            func.now() <= (
                FlightSegment.departure_time -
                func.make_interval(
                    mins=AirlineCheckinConfig.checkin_close_minutes
                )
            ),
        )

        .all()
    )

    return rows