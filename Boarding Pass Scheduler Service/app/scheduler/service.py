from app.db import get_db
from app.db.repository import fetch_eligible_tickets
from app.queue.sqs import send_to_low_queue


def run_scheduler():
    print("Scheduler started")

    db = get_db()

    try:
        rows = fetch_eligible_tickets(db)

        print(f"Eligible ticket rows fetched: {len(rows)}")

        # Group rows by booking_id — one SQS message per booking / PNR.
        # Booking-level fields are set once on first encounter; passengers
        # are accumulated into a list across all rows for that booking.
        bookings: dict = {}

        for row in rows:
            booking_id = str(row.booking_id)

            if booking_id not in bookings:
                bookings[booking_id] = {
                    "booking_id": booking_id,
                    "pnr": row.pnr,

                    "requestor": {
                        "name": row.requestor_name,
                        "email": row.requestor_email,
                        "phone": row.requestor_phone,
                    },

                    "flight": {
                        "airline": row.airline,
                        "flight_number": row.flight_number,
                        "departure_airport": row.departure_airport,
                        "arrival_airport": row.arrival_airport,
                        "departure_time": row.departure_time.isoformat(),
                        "segment_index": row.segment_index,
                    },

                    "passengers": [],

                    
                }

            bookings[booking_id]["passengers"].append({
                "ticket_id": str(row.ticket_id),
                "first_name": row.first_name,
                "last_name": row.last_name,
                "email": row.passenger_email,
                "phone": row.passenger_phone,
                "date_of_birth": (
                    row.date_of_birth.isoformat() if row.date_of_birth else None
                ),
            })

        print(f"Bookings to queue: {len(bookings)}")

        for booking_id, payload in bookings.items():
            send_to_low_queue(payload)

            pax_count = len(payload["passengers"])
            print(
                f"Queued booking {booking_id} "
                f"| PNR {payload['pnr']} "
                f"| {pax_count} passenger(s)"
            )

    except Exception as e:
        print(f"Scheduler error: {e}")

    finally:
        db.close()
