"""FLIGHT_OPTIONS post-extraction handlers.

Owns the path from a successful FLIGHT_OPTIONS extraction → Trexedia search →
combined HTML render → internal Zoho comment + customer email reply. Also
owns the non-success branch (escalation comment + triage email + optional
failure userMessage reply).

Everything is best-effort: a Trexedia/Zoho/SES hiccup here must NOT re-queue
the SQS message — that would re-run the upstream LLM calls.
"""
from __future__ import annotations

import html as html_lib
from typing import Any, Dict, List, Optional, cast

from app.config import settings
from app.services.logging import TraceLogger
from app.services.sqs_consumer._utils import as_str
from app.services.sqs_consumer.reply_cc import build_reply_cc
from app.services.sqs_consumer.triage import notify_triage_needed, post_failure_comment
from app.services.trexedia import render_flight_options_html, search_flights
from app.services.zoho import add_internal_comment, get_latest_incoming_thread, send_reply


async def handle_non_success(
    tl: TraceLogger,
    ticket_id: Optional[str],
    flight_payload: Dict[str, Any],
    *,
    ticket_subject: Optional[str],
    customer_email: Optional[str],
    cc_emails: Optional[List[str]],
    envelope_payload: Optional[Dict[str, Any]],
) -> bool:
    """For non-SUCCESS FLIGHT_OPTIONS extractions: post an internal comment with
    the reason, trigger the triage email, and (when FAILED with a userMessage)
    send a customer reply.

    Returns True if the outcome was handled here (caller should skip the
    success path).
    """
    result = (flight_payload.get("result") or "").upper()
    if result == "SUCCESS":
        return False

    failure_type = f"FLIGHT_OPTIONS_{result or 'UNKNOWN'}"
    agent_notes = as_str(flight_payload.get("agentNotes")) or "(no additional notes)"
    user_message = as_str(flight_payload.get("userMessage"))
    headline = as_str(flight_payload.get("message")) or (
        f"Flight options extraction returned {result or 'UNKNOWN'}."
    )

    comment_lines = [headline, "", "Agent notes:", agent_notes]
    if result == "FAILED" and user_message:
        comment_lines.extend(["", "User-facing reply being sent:", user_message])
    comment_lines.extend(["", f"Reference: {tl.trace_id}"])
    comment_body = "\n".join(comment_lines)

    await post_failure_comment(tl, ticket_id, comment_body, failure_type)
    await notify_triage_needed(
        tl,
        ticket_id=ticket_id,
        ticket_subject=ticket_subject,
        failure_type=failure_type,
        reason=agent_notes,
    )

    if result == "FAILED" and user_message and ticket_id:
        await _send_failure_reply(
            tl,
            ticket_id=ticket_id,
            user_message=user_message,
            customer_email=customer_email,
            cc_emails=cc_emails,
            envelope_payload=envelope_payload,
        )

    return True


async def _send_failure_reply(
    tl: TraceLogger,
    *,
    ticket_id: str,
    user_message: str,
    customer_email: Optional[str],
    cc_emails: Optional[List[str]],
    envelope_payload: Optional[Dict[str, Any]],
) -> None:
    """Send a single customer reply carrying the FAILED userMessage."""
    if not customer_email:
        tl.warning(
            step="FLIGHT_OPTIONS.FAILED_REPLY_SKIPPED",
            message="No customer email on envelope; skipping FAILED reply",
            data={"ticket_id": ticket_id},
        )
        return
    if not settings.zoho_reply_from_email_address:
        tl.warning(
            step="FLIGHT_OPTIONS.FAILED_REPLY_SKIPPED",
            message="ZOHO_REPLY_FROM_EMAIL_ADDRESS is not configured; skipping FAILED reply",
            data={"ticket_id": ticket_id},
        )
        return

    try:
        latest = await get_latest_incoming_thread(ticket_id)
        thread_id = latest.get("id") if latest else None
        latest_to = latest.get("to") if latest else []
        latest_cc = latest.get("cc") if latest else []
        env = envelope_payload or {}
        thread_to = env.get("thread_to") or []
        thread_cc = env.get("thread_cc") or []
        secondary_contacts = env.get("secondary_contacts") or []
        final_cc, _ = build_reply_cc(
            customer_email=customer_email,
            sources=[
                cc_emails or [],
                thread_to if isinstance(thread_to, list) else [],
                thread_cc if isinstance(thread_cc, list) else [],
                secondary_contacts if isinstance(secondary_contacts, list) else [],
                latest_to if isinstance(latest_to, list) else [],
                latest_cc if isinstance(latest_cc, list) else [],
            ],
            self_addresses=[settings.zoho_reply_from_email_address],
        )
        # user_message is plain text; wrap in <p> so Zoho renders linebreaks.
        html = "<p>" + html_lib.escape(user_message).replace("\n", "<br>") + "</p>"
        await send_reply(
            ticket_id,
            to_email=customer_email,
            content=html,
            content_type="html",
            cc_emails=final_cc,
            in_reply_to_thread_id=thread_id,
        )
        tl.info(
            step="FLIGHT_OPTIONS.FAILED_REPLY_SENT",
            message="Sent FAILED userMessage to customer",
            data={"ticket_id": ticket_id, "to": customer_email, "cc": final_cc},
        )
    except Exception as e:
        tl.warning(
            step="FLIGHT_OPTIONS.FAILED_REPLY_FAILED",
            message="Failed to send FAILED userMessage to customer",
            data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
        )


async def send_outputs(
    tl: TraceLogger,
    ticket_id: Optional[str],
    flight_payload: Dict[str, Any],
    *,
    customer_email: Optional[str],
    customer_name: Optional[str] = None,
    cc_emails: Optional[List[str]] = None,
    envelope_payload: Optional[Dict[str, Any]] = None,
) -> None:
    """Step 3 for FLIGHT_OPTIONS intents: run Trexedia search for every
    extracted payload, then publish a SINGLE consolidated output:

    1. **One internal comment** on the ticket — combined HTML for all payloads
       (successful tables and inline failure notices for any payloads whose
       Trexedia call failed).
    2. **One customer email reply** via Zoho ``sendReply`` — the same combined
       HTML. Skipped if ``customer_email`` is empty or
       ``ZOHO_REPLY_FROM_EMAIL_ADDRESS`` is unset.

    A single inbound email -> exactly one comment + one reply, regardless of
    how many flight legs the user requested (one-way, round trip, multi
    one-way, multi round trip).
    """
    if not ticket_id:
        return
    if (flight_payload.get("result") or "").upper() != "SUCCESS":
        tl.info(
            step="FLIGHT_OPTIONS.SKIP",
            message="Skipping flight-options call (extraction result != SUCCESS)",
            data={"result": flight_payload.get("result")},
        )
        return

    raw_payloads = cast(List[Any], flight_payload.get("payloads") or [])
    payloads: List[Dict[str, Any]] = [
        cast(Dict[str, Any], p) for p in raw_payloads if isinstance(p, dict)
    ]
    if not payloads:
        tl.warning(
            step="FLIGHT_OPTIONS.SKIP",
            message="FLIGHT_OPTIONS extraction reported SUCCESS but contained no payloads",
            data={"raw": flight_payload},
        )
        return

    # Phase 1: run every Trexedia search and collect successes + failures into
    # one ordered list of render items.
    items: List[Dict[str, Any]] = []
    for idx, payload in enumerate(payloads):
        try:
            search = await search_flights(payload=payload, tl=tl)
            items.append({"payload": payload, "search": search})
        except Exception as e:
            err = f"{type(e).__name__}: {e}"
            tl.warning(
                step="FLIGHT_OPTIONS.SEARCH_FAILED",
                message="Trexedia search failed for one payload; will note inline",
                data={"ticket_id": ticket_id, "payload_index": idx, "error": err},
            )
            items.append({"payload": payload, "error": err})

    success_count = sum(1 for it in items if "search" in it)
    failure_count = len(items) - success_count
    if success_count == 0:
        tl.warning(
            step="FLIGHT_OPTIONS.ALL_FAILED",
            message="Every Trexedia search failed for this ticket; sending agent-handoff note only",
            data={"ticket_id": ticket_id, "count": len(items)},
        )

    # Phase 2: render the combined HTML once.
    try:
        customer_html = await render_flight_options_html(
            items=items,
            tl=tl,
            customer_name=customer_name,
        )
    except Exception as e:
        tl.warning(
            step="FLIGHT_OPTIONS.RENDER_FAILED",
            message="Failed to render combined flight-options HTML; aborting comment + reply",
            data={"ticket_id": ticket_id, "error": f"{type(e).__name__}: {e}"},
        )
        return

    comment_html = _build_comment_html(tl, ticket_id, customer_html)

    # Phase 3: post ONE internal comment.
    try:
        await add_internal_comment(ticket_id, comment_html, content_type="html")
        tl.info(
            step="FLIGHT_OPTIONS.COMMENT_POSTED",
            message="Posted consolidated flight-options internal comment",
            data={
                "ticket_id": ticket_id,
                "payload_count": len(payloads),
                "successful_searches": success_count,
                "failed_searches": failure_count,
            },
        )
    except Exception as e:
        tl.warning(
            step="FLIGHT_OPTIONS.COMMENT_FAILED",
            message="Failed to post internal comment; continuing to attempt reply",
            data={
                "ticket_id": ticket_id,
                "error": f"{type(e).__name__}: {e}",
            },
        )

    # Phase 4: send ONE customer reply.
    if not customer_email:
        tl.warning(
            step="FLIGHT_OPTIONS.REPLY_SKIPPED",
            message="No customer email on envelope; skipping reply send",
            data={"ticket_id": ticket_id},
        )
        return
    if not settings.zoho_reply_from_email_address:
        tl.warning(
            step="FLIGHT_OPTIONS.REPLY_SKIPPED",
            message="ZOHO_REPLY_FROM_EMAIL_ADDRESS is not configured; skipping reply send",
            data={"ticket_id": ticket_id},
        )
        return

    try:
        # Fetch the latest incoming thread so we can both stitch the reply into
        # the existing email conversation and recover the to/cc recipients
        # carried on the customer's most recent inbound email — needed on
        # follow-up replies (Ticket_Thread_Add), where the inbox envelope
        # itself has no recipient info.
        latest = await get_latest_incoming_thread(ticket_id)
        thread_id = latest.get("id") if latest else None
        latest_to = latest.get("to") if latest else []
        latest_cc = latest.get("cc") if latest else []
        if thread_id:
            tl.info(
                step="FLIGHT_OPTIONS.THREAD_RESOLVED",
                message="Resolved inReplyToThreadId for reply threading",
                data={
                    "ticket_id": ticket_id,
                    "thread_id": thread_id,
                    "latest_to": latest_to,
                    "latest_cc": latest_cc,
                },
            )
        else:
            tl.warning(
                step="FLIGHT_OPTIONS.THREAD_MISSING",
                message="Could not resolve thread ID; reply may arrive as new email",
                data={"ticket_id": ticket_id},
            )

        payload = envelope_payload or {}
        thread_to = payload.get("thread_to") or []
        thread_cc = payload.get("thread_cc") or []
        secondary_contacts = payload.get("secondary_contacts") or []

        final_cc, filtered_out = build_reply_cc(
            customer_email=customer_email,
            sources=[
                cc_emails or [],
                thread_to if isinstance(thread_to, list) else [],
                thread_cc if isinstance(thread_cc, list) else [],
                secondary_contacts if isinstance(secondary_contacts, list) else [],
                latest_to if isinstance(latest_to, list) else [],
                latest_cc if isinstance(latest_cc, list) else [],
            ],
            self_addresses=[settings.zoho_reply_from_email_address],
        )

        tl.info(
            step="FLIGHT_OPTIONS.RECIPIENTS_RESOLVED",
            message="Resolved final CC list for customer reply",
            data={
                "ticket_id": ticket_id,
                "thread_to": thread_to,
                "thread_cc": thread_cc,
                "secondary_contacts": secondary_contacts,
                "latest_to": latest_to,
                "latest_cc": latest_cc,
                "filtered_out": filtered_out,
                "final_cc": final_cc,
            },
        )

        await send_reply(
            ticket_id,
            to_email=customer_email,
            content=customer_html,
            content_type="html",
            cc_emails=final_cc,
            in_reply_to_thread_id=thread_id,
        )
        tl.info(
            step="FLIGHT_OPTIONS.REPLY_SENT",
            message="Sent consolidated customer reply",
            data={
                "ticket_id": ticket_id,
                "payload_count": len(payloads),
                "successful_searches": success_count,
                "failed_searches": failure_count,
                "to": customer_email,
                "cc": final_cc,
            },
        )
    except Exception as e:
        tl.warning(
            step="FLIGHT_OPTIONS.REPLY_FAILED",
            message="Failed to send customer reply",
            data={
                "ticket_id": ticket_id,
                "to": customer_email,
                "error": f"{type(e).__name__}: {e}",
            },
        )


# Zoho Desk rejects /content values longer than 32 000 characters.
_ZOHO_COMMENT_MAX_LEN = 32_000

# Truncation sentinel appended when the HTML is force-cut so agents know the
# comment was shortened.
_TRUNCATION_NOTE = (
    "<p style='color:#b00;font-weight:700;'>"
    "[Content truncated — original exceeded Zoho's 32 000-char limit. "
    "See trace logs for the full flight-options HTML.]</p>"
)


def _build_comment_html(
    tl: TraceLogger,
    ticket_id: str,
    customer_html: str,
) -> str:
    """Force the customer HTML within Zoho's 32k character limit, truncating
    at the last complete table row when it overflows."""
    comment_html = customer_html
    if len(comment_html) > _ZOHO_COMMENT_MAX_LEN:
        tl.warning(
            step="FLIGHT_OPTIONS.COMMENT_TRIMMED",
            message=(
                f"Customer HTML is {len(comment_html)} chars "
                f"(limit {_ZOHO_COMMENT_MAX_LEN}); truncating at last complete row"
            ),
            data={
                "ticket_id": ticket_id,
                "original_len": len(comment_html),
            },
        )
        # Close the HTML cleanly at the last complete table row rather than
        # slicing mid-tag (which would break styling).
        _closing_tags = "</tbody></table>" + _TRUNCATION_NOTE + "</body></html>"
        budget = _ZOHO_COMMENT_MAX_LEN - len(_closing_tags)
        cut_pos = comment_html.rfind("</tr>", 0, budget)
        if cut_pos != -1:
            comment_html = comment_html[: cut_pos + len("</tr>")] + _closing_tags
        else:
            comment_html = "<html><body>" + _TRUNCATION_NOTE + "</body></html>"
    return comment_html
