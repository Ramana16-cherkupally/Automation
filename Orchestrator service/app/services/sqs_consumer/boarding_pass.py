"""BOARDING_PASS post-extraction handler.

Owns the path from a successful BOARDING_PASS extraction -> DB lookup ->
S3 download -> SES to each passenger + Zoho internal comment + customer
thread reply. When boarding passes aren't ready, pushes to the high
priority queue for re-automation.

Everything is best-effort: an S3/SES/Zoho/SQS hiccup here must NOT re-queue
the SQS message - that would re-run the upstream LLM calls.
"""
from __future__ import annotations

import html as html_lib
import json
import re
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

from sqlalchemy import select
from sqlalchemy.orm import joinedload

from app.config import settings
from app.db.models import (
    AirlineTicket,
    BoardingPass,
    Booking,
    Employee,
    FlightSegment,
    Passenger,
)
from app.db.session import async_session_factory
from app.services.aws.s3_client import download_object
from app.services.aws.ses_client import send_raw_email
from app.services.aws.sqs_client import send_message
from app.services.logging import TraceLogger
from app.services.sqs_consumer.triage import notify_triage_needed, post_failure_comment
from app.services.zoho import add_internal_comment, send_reply


def _resolve_bp_recipients(
    pax_email: str, customer_email: Optional[str]
) -> List[str]:
    """Recipients for a passenger's boarding-pass email.

    In prod, the boarding pass goes to the passenger. In any other
    environment we must never email real passengers, so it is redirected to
    the developer inbox and the person who requested it (the requestor on the
    customer thread), preserving order and dropping blanks/duplicates.
    """
    if settings.environment == "prod":
        return [pax_email]

    candidates = [settings.boarding_pass_dev_recipient, customer_email]
    recipients: List[str] = []
    for addr in candidates:
        if addr and addr not in recipients:
            recipients.append(addr)
    return recipients


def _parse_s3_url(file_url: str) -> Optional[tuple[str, str]]:
    """Parse an s3://bucket/key URL into (bucket, key)."""
    if not file_url or not file_url.startswith("s3://"):
        return None
    parsed = urlparse(file_url)
    bucket = parsed.netloc
    key = parsed.path.lstrip("/")
    if not bucket or not key:
        return None
    return bucket, key


async def _lookup_booking_by_pnr(
    pnr: str, tl: TraceLogger
) -> Optional[Dict[str, Any]]:
    """Look up a booking and all related data by PNR.

    Returns a dict with keys: booking, passengers, flight_segments,
    boarding_passes, requestor_employee, or None if the PNR is not found.
    """
    async with async_session_factory() as session:
        stmt = select(Booking).where(Booking.pnr == pnr.upper())
        result = await session.execute(stmt)
        booking = result.scalar_one_or_none()

        if not booking:
            return None

        booking_id = booking.id

        passengers_result = await session.execute(
            select(Passenger).where(Passenger.booking_id == booking_id)
        )
        passengers = list(passengers_result.scalars().all())

        segments_result = await session.execute(
            select(FlightSegment)
            .where(FlightSegment.booking_id == booking_id)
            .order_by(FlightSegment.segment_index)
        )
        flight_segments = list(segments_result.scalars().all())

        requestor_employee = None
        if booking.requestor_id:
            emp_result = await session.execute(
                select(Employee).where(Employee.id == booking.requestor_id)
            )
            requestor_employee = emp_result.scalar_one_or_none()

        passenger_ids = [p.id for p in passengers]
        tickets: List[AirlineTicket] = []
        boarding_passes: List[BoardingPass] = []
        if passenger_ids:
            tickets_result = await session.execute(
                select(AirlineTicket).where(
                    AirlineTicket.passenger_id.in_(passenger_ids)
                )
            )
            tickets = list(tickets_result.scalars().all())

            ticket_ids = [t.id for t in tickets]
            if ticket_ids:
                bp_result = await session.execute(
                    select(BoardingPass).where(
                        BoardingPass.ticket_id.in_(ticket_ids),
                        BoardingPass.status == "success",
                    )
                )
                boarding_passes = list(bp_result.scalars().all())

        return {
            "booking": booking,
            "passengers": passengers,
            "flight_segments": flight_segments,
            "tickets": tickets,
            "boarding_passes": boarding_passes,
            "requestor_employee": requestor_employee,
        }


def _build_high_priority_payload(
    booking: Booking,
    first_segment: FlightSegment,
    passengers: List[Passenger],
    tickets: List[AirlineTicket],
    requestor: Optional[Employee],
) -> Dict[str, Any]:
    """Build the SQS high-priority-queue payload for re-automation."""
    first_passenger = passengers[0] if passengers else None

    payload_passengers: List[Dict[str, Any]] = []
    for pax in passengers:
        pax_ticket = next(
            (t for t in tickets if t.passenger_id == pax.id), None
        )
        full_name_parts = []
        if pax.title:
            full_name_parts.append(pax.title)
        if pax.first_name:
            full_name_parts.append(pax.first_name)
        if pax.last_name:
            full_name_parts.append(pax.last_name)
        full_name = " ".join(full_name_parts) if full_name_parts else ""

        payload_passengers.append({
            "ticketId": str(pax_ticket.id) if pax_ticket else None,
            "firstName": pax.first_name or "",
            "lastName": pax.last_name or "",
            "fullName": full_name,
            "email": pax.email or "",
            "phone": pax.phone or "",
        })

    requestor_name = ""
    requestor_email = ""
    requestor_phone = ""
    if requestor:
        req_first = requestor.first_name or ""
        req_last = requestor.last_name or ""
        requestor_name = f"{req_first} {req_last}".strip()
        requestor_email = requestor.email or ""
        requestor_phone = requestor.primary_contact_number or ""
    elif first_passenger:
        pax_first = first_passenger.first_name or ""
        pax_last = first_passenger.last_name or ""
        requestor_name = f"{pax_first} {pax_last}".strip()
        requestor_email = first_passenger.email or ""
        requestor_phone = first_passenger.phone or ""

    return {
        "bookingId": str(booking.id),
        "pnr": booking.pnr or "",
        "airline": (first_segment.airline or "").lower(),
        "lastName": (first_passenger.last_name or "") if first_passenger else "",
        "isOnwardJourney": True if first_segment.segment_index == 0 else False,
        "requestor": {
            "name": requestor_name,
            "email": requestor_email,
            "phone": requestor_phone,
        },
        "flight": {
            "airline": first_segment.airline or "",
            "flightNumber": first_segment.flight_number or "",
            "departureAirport": first_segment.departure_airport or "",
            "arrivalAirport": first_segment.arrival_airport or "",
            "departureTime": (
                first_segment.departure_time.isoformat()
                if first_segment.departure_time
                else ""
            ),
            "isOnwardJourney": True if first_segment.segment_index == 0 else False,
        },
        "passengers": payload_passengers,
    }


async def handle_boarding_pass(
    tl: TraceLogger,
    ticket_id: Optional[str],
    extraction_payload: Dict[str, Any],
    *,
    customer_email: Optional[str],
    customer_name: Optional[str] = None,
    envelope_payload: Optional[Dict[str, Any]] = None,
) -> None:
    """Step 3 for BOARDING_PASS intents.

    Flow:
    1. Extract PNR from extraction payload
    2. If no PNR -> reply to customer asking for it
    3. DB lookup by PNR
    4. If PNR not found -> internal comment + triage email
    5. For each passenger with a boarding pass -> SES with PDF
    6. For each passenger without a boarding pass -> push to high priority queue
    7. Post internal comment + customer reply on thread
    """
    if not ticket_id:
        return

    entities = extraction_payload.get("entities") or {}
    pnr = (entities.get("pnr") or "").strip().upper()
    result = (extraction_payload.get("result") or "").upper()

    # No PNR extracted -> ask customer
    if not pnr or result == "FAILED":
        user_message = (
            "Please provide your PNR (booking reference) so we can retrieve "
            "your boarding pass. The PNR is a 6-character code found on your "
            "booking confirmation."
        )
        comment_body = (
            "Boarding pass request received but no PNR was found in the email."
            "\n\nA reply has been sent asking the customer for their PNR."
            f"\n\nReference: {tl.trace_id}"
        )
        await post_failure_comment(tl, ticket_id, comment_body, "BOARDING_PASS_NO_PNR")
        if customer_email and settings.zoho_reply_from_email_address:
            try:
                html = "<p>" + html_lib.escape(user_message) + "</p>"
                await send_reply(
                    ticket_id,
                    to_email=customer_email,
                    content=html,
                    content_type="html",
                )
                tl.info(
                    step="BOARDING_PASS.PNR_REPLY_SENT",
                    message="Sent PNR-request reply to customer",
                    data={"ticket_id": ticket_id},
                )
            except Exception as e:
                tl.warning(
                    step="BOARDING_PASS.PNR_REPLY_FAILED",
                    message="Failed to send PNR-request reply",
                    data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
                )
        return

    # DB lookup
    booking_data = await _lookup_booking_by_pnr(pnr, tl)

    if not booking_data:
        comment_body = (
            f"No booking found for PNR **{pnr}**. "
            "This boarding pass request requires human intervention."
            f"\n\nReference: {tl.trace_id}"
        )
        await post_failure_comment(
            tl, ticket_id, comment_body, "BOARDING_PASS_PNR_NOT_FOUND"
        )
        await notify_triage_needed(
            tl,
            ticket_id=ticket_id,
            ticket_subject=None,
            failure_type="BOARDING_PASS_PNR_NOT_FOUND",
            reason=f"No booking found for PNR {pnr}.",
        )
        return

    booking: Booking = booking_data["booking"]
    passengers: List[Passenger] = booking_data["passengers"]
    flight_segments: List[FlightSegment] = booking_data["flight_segments"]
    tickets: List[AirlineTicket] = booking_data["tickets"]
    boarding_passes: List[BoardingPass] = booking_data["boarding_passes"]
    requestor: Optional[Employee] = booking_data["requestor_employee"]

    if not flight_segments:
        comment_body = (
            f"No flight segments found for PNR **{pnr}**. "
            f"\n\nReference: {tl.trace_id}"
        )
        await post_failure_comment(
            tl, ticket_id, comment_body, "BOARDING_PASS_NO_SEGMENTS"
        )
        await notify_triage_needed(
            tl,
            ticket_id=ticket_id,
            ticket_subject=None,
            failure_type="BOARDING_PASS_NO_SEGMENTS",
            reason=f"No flight segments for PNR {pnr}.",
        )
        return

    if not requestor:
        comment_body = (
            f"No requestor found for PNR **{pnr}**. "
            "Cannot proceed without requestor details for airline login."
            f"\n\nReference: {tl.trace_id}"
        )
        await post_failure_comment(
            tl, ticket_id, comment_body, "BOARDING_PASS_NO_REQUESTOR"
        )
        await notify_triage_needed(
            tl,
            ticket_id=ticket_id,
            ticket_subject=None,
            failure_type="BOARDING_PASS_NO_REQUESTOR",
            reason=f"No requestor employee found for PNR {pnr}.",
        )
        return

    first_segment = flight_segments[0]
    bp_by_ticket_id: Dict[str, BoardingPass] = {
        str(bp.ticket_id): bp for bp in boarding_passes
    }

    bp_bucket = settings.s3_boarding_pass_bucket

    sent_passengers: List[str] = []
    queued_passengers: List[str] = []

    # Process each passenger
    for pax in passengers:
        pax_ticket = next(
            (t for t in tickets if t.passenger_id == pax.id), None
        )
        if not pax_ticket:
            queued_passengers.append(
                f"{pax.first_name or ''} {pax.last_name or ''} (no ticket)"
            )
            continue

        bp = bp_by_ticket_id.get(str(pax_ticket.id))

        if bp and bp.file_url:
            # Try to download and send the PDF
            parsed = _parse_s3_url(bp.file_url)
            if not parsed:
                # File URL format unexpected - re-queue
                await _handle_download_failure(
                    tl, ticket_id, pax, pax_ticket, booking, first_segment,
                    passengers, tickets, requestor,
                    sent_passengers, queued_passengers,
                )
                continue

            s3_bucket, s3_key = parsed
            try:
                pdf_bytes = await download_object(s3_bucket, s3_key)
            except Exception as e:
                tl.warning(
                    step="BOARDING_PASS.S3_DOWNLOAD_FAILED",
                    message="Failed to download boarding pass from S3; re-queuing",
                    data={
                        "ticket_id": str(pax_ticket.id),
                        "s3_key": s3_key,
                        "error": f"{type(e).__name__}: {e}",
                    },
                )
                await _handle_download_failure(
                    tl, ticket_id, pax, pax_ticket, booking, first_segment,
                    passengers, tickets, requestor,
                    sent_passengers, queued_passengers,
                )
                continue

            if pax.email:
                try:
                    airline = (first_segment.airline or "AIRLINE").upper()
                    flight_num = first_segment.flight_number or ""
                    subject = (
                        f"Your boarding pass - {airline} {flight_num}"
                    )
                    recipients = _resolve_bp_recipients(pax.email, customer_email)
                    if not recipients:
                        tl.warning(
                            step="BOARDING_PASS.SES_NO_RECIPIENT",
                            message="No recipient resolved for boarding pass email; skipping",
                            data={
                                "ticket_id": str(pax_ticket.id),
                                "environment": settings.environment,
                            },
                        )
                        queued_passengers.append(
                            f"{pax.first_name or ''} {pax.last_name or ''}"
                        )
                        continue
                    if settings.environment != "prod":
                        # Make the real intended passenger visible to the dev inbox.
                        subject = f"[{settings.environment.upper()} -> {pax.email}] {subject}"
                    body = (
                        f"Dear {pax.first_name or 'Passenger'},\n\n"
                        f"Your boarding pass for {airline} {flight_num} "
                        f"({first_segment.departure_airport} -> {first_segment.arrival_airport}) "
                        f"is attached.\n\n"
                    )
                    if bp.gate:
                        body += f"Gate: {bp.gate}\n"
                    if bp.boarding_time:
                        body += f"Boarding Time: {bp.boarding_time}\n"

                    body += "\nSafe travels!\nUniglobe Travel"

                    await send_raw_email(
                        to_addresses=recipients,
                        subject=subject,
                        body_text=body,
                        attachments=[
                            {
                                "filename": f"{pax.last_name or 'passenger'}_boarding_pass.pdf",
                                "data": pdf_bytes,
                                "content_type": "application/pdf",
                            }
                        ],
                    )
                    sent_passengers.append(
                        f"{pax.first_name or ''} {pax.last_name or ''}"
                    )
                    tl.info(
                        step="BOARDING_PASS.SES_SENT",
                        message="Sent boarding pass email to passenger",
                        data={
                            "ticket_id": str(pax_ticket.id),
                            "passenger_email": pax.email,
                            "recipients": recipients,
                        },
                    )
                except Exception as e:
                    tl.warning(
                        step="BOARDING_PASS.SES_SEND_FAILED",
                        message="Failed to send boarding pass email",
                        data={
                            "ticket_id": str(pax_ticket.id),
                            "email": pax.email,
                            "error": f"{type(e).__name__}: {e}",
                        },
                    )
                    queued_passengers.append(
                        f"{pax.first_name or ''} {pax.last_name or ''}"
                    )
            else:
                queued_passengers.append(
                    f"{pax.first_name or ''} {pax.last_name or ''} (no email)"
                )
        else:
            queued_passengers.append(
                f"{pax.first_name or ''} {pax.last_name or ''}"
            )

    # Build and push to high priority queue if any passengers need re-automation
    if queued_passengers:
        payload = _build_high_priority_payload(
            booking, first_segment, passengers, tickets, requestor
        )
        try:
            queue_url = settings.sqs_high_priority_queue_url
            if not queue_url:
                tl.warning(
                    step="BOARDING_PASS.QUEUE_SKIPPED",
                    message="SQS_HIGH_PRIORITY_QUEUE_URL not configured",
                    data={"ticket_id": ticket_id},
                )
            else:
                message_id = await send_message(
                    body=json.dumps(payload),
                    queue_url=queue_url,
                )
                tl.info(
                    step="BOARDING_PASS.QUEUED",
                    message="Pushed boarding pass request to high priority queue",
                    data={
                        "ticket_id": ticket_id,
                        "pnr": pnr,
                        "message_id": message_id,
                    },
                )
        except Exception as e:
            tl.warning(
                step="BOARDING_PASS.QUEUE_FAILED",
                message="Failed to push to high priority queue",
                data={
                    "ticket_id": ticket_id,
                    "pnr": pnr,
                    "error": f"{type(e).__name__}: {e}",
                },
            )

    # Post internal comment
    comment_parts = [f"**Boarding pass request processed for PNR {pnr}**"]
    if sent_passengers:
        comment_parts.append(
            f"\n✅ Sent to: {', '.join(sent_passengers)}"
        )
    if queued_passengers:
        comment_parts.append(
            f"\n🔄 Enqueued for processing: {', '.join(queued_passengers)}"
        )
    comment_parts.append(f"\n\nReference: {tl.trace_id}")
    comment_body = "\n".join(comment_parts)

    try:
        await add_internal_comment(ticket_id, comment_body)
        tl.info(
            step="BOARDING_PASS.COMMENT_POSTED",
            message="Posted boarding pass internal comment",
            data={"ticket_id": ticket_id},
        )
    except Exception as e:
        tl.warning(
            step="BOARDING_PASS.COMMENT_FAILED",
            message="Failed to post internal comment",
            data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
        )

    # Post customer reply on thread
    if customer_email and settings.zoho_reply_from_email_address:
        reply_parts = ["Your boarding pass request has been processed."]
        if sent_passengers:
            reply_parts.append(
                f"\n\nBoarding passes have been sent to: {', '.join(sent_passengers)}"
            )
        if queued_passengers:
            reply_parts.append(
                f"\n\nBoarding passes for {', '.join(queued_passengers)} "
                "are being processed and will be sent shortly."
            )
        reply_text = "".join(reply_parts)
        html = "<p>" + html_lib.escape(reply_text).replace("\n", "<br>") + "</p>"
        try:
            await send_reply(
                ticket_id,
                to_email=customer_email,
                content=html,
                content_type="html",
            )
            tl.info(
                step="BOARDING_PASS.REPLY_SENT",
                message="Sent boarding pass reply to customer",
                data={"ticket_id": ticket_id},
            )
        except Exception as e:
            tl.warning(
                step="BOARDING_PASS.REPLY_FAILED",
                message="Failed to send customer reply",
                data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
            )


async def _handle_download_failure(
    tl: TraceLogger,
    ticket_id: str,
    pax: Passenger,
    pax_ticket: AirlineTicket,
    booking: Booking,
    first_segment: FlightSegment,
    passengers: List[Passenger],
    tickets: List[AirlineTicket],
    requestor: Optional[Employee],
    sent_passengers: List[str],
    queued_passengers: List[str],
) -> None:
    """S3 download failure: triage alert + re-queue this passenger."""
    queued_passengers.append(
        f"{pax.first_name or ''} {pax.last_name or ''}"
    )
    try:
        await notify_triage_needed(
            tl,
            ticket_id=ticket_id,
            ticket_subject=None,
            failure_type="BOARDING_PASS_S3_DOWNLOAD_FAILED",
            reason=f"S3 download failed for ticket {pax_ticket.id}, passenger {pax.first_name} {pax.last_name}.",
        )
    except Exception:
        pass
