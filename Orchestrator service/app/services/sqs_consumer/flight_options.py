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
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, cast

from app.config import settings
from app.services.logging import TraceLogger
from app.services.sqs_consumer._utils import as_str
from app.services.sqs_consumer.handover import mark_ticket_handed_over
from app.services.sqs_consumer.reply_cc import build_reply_cc
from app.services.sqs_consumer.triage import notify_triage_needed, post_failure_comment
from app.services.trexedia import render_flight_options_html, search_flights
from app.services.zoho import (
    add_internal_comment,
    get_latest_incoming_thread,
    send_reply,
    upload_attachment,
)

# Bundled static assets (app/assets) — flight_options.py lives at
# app/services/sqs_consumer/, so the package root is three parents up.
_ASSETS_DIR = Path(__file__).resolve().parents[2] / "assets"


def _resolve_attachment_path() -> Optional[Path]:
    """Resolve the configured flight-options guide path, or None when disabled
    / missing. A bare filename resolves against the bundled assets dir."""
    raw = (settings.flight_options_attachment_path or "").strip()
    if not raw:
        return None
    candidate = Path(raw)
    if not candidate.is_absolute():
        candidate = _ASSETS_DIR / candidate
    if not candidate.is_file():
        return None
    return candidate


async def _build_flight_options_attachment_ids(tl: TraceLogger, ticket_id: str) -> List[str]:
    """Upload the static flight-options guide and return its Zoho upload id(s).

    Best-effort: a missing file or a failed upload yields an empty list so the
    reply still goes out, just without the attachment.
    """
    path = _resolve_attachment_path()
    if path is None:
        if (settings.flight_options_attachment_path or "").strip():
            tl.warning(
                step="FLIGHT_OPTIONS.ATTACHMENT_MISSING",
                message="Configured flight-options attachment not found; sending without it",
                data={"ticket_id": ticket_id, "path": settings.flight_options_attachment_path},
            )
        return []
    upload_id = await upload_attachment(path)
    if not upload_id:
        tl.warning(
            step="FLIGHT_OPTIONS.ATTACHMENT_UPLOAD_FAILED",
            message="Failed to upload flight-options guide; sending reply without attachment",
            data={"ticket_id": ticket_id, "path": str(path)},
        )
        return []
    tl.info(
        step="FLIGHT_OPTIONS.ATTACHMENT_UPLOADED",
        message="Uploaded flight-options guide for customer reply",
        data={"ticket_id": ticket_id, "upload_id": upload_id, "file": path.name},
    )
    return [upload_id]


def _greet_sender(message: str, sender_name: Optional[str]) -> str:
    """Replace a FAILED reply's leading greeting with the sender's name.

    The reply is addressed to whoever sent the email (often a travel-desk EA),
    not the passenger being booked. The extractor's greeting frequently names
    the passenger instead, so swap in the sender's display name when the
    envelope gives us one. The traveler message always opens with a
    ``"<greeting>, ..."`` clause (see ``_rebuild_failed_user_message``), so the
    text up to the first comma is the greeting.
    """
    name = (sender_name or "").strip()
    if not name:
        return message
    _, sep, tail = message.partition(",")
    if not sep:
        return message
    return f"Hi {name},{tail}"


async def handle_non_success(
    tl: TraceLogger,
    ticket_id: Optional[str],
    flight_payload: Dict[str, Any],
    *,
    ticket_subject: Optional[str],
    customer_email: Optional[str],
    customer_name: Optional[str] = None,
    cc_emails: Optional[List[str]],
    envelope_payload: Optional[Dict[str, Any]],
) -> bool:
    """For non-SUCCESS FLIGHT_OPTIONS extractions: post an internal comment with
    the reason, trigger the triage email, and (when FAILED with a userMessage)
    send a customer reply.

    The extractor only emits SUCCESS, FAILED, or AGENT_ESCALATION. FAILED is a
    DATA GAP — required fields the customer can supply — so it carries a
    userMessage asking for them, and the ticket must stay live so the reply
    runs back through the pipeline. AGENT_ESCALATION is a capability gap (no
    userMessage); only it triggers a permanent handover.

    Returns True if the outcome was handled here (caller should skip the
    success path).
    """
    result = (flight_payload.get("result") or "").upper()
    if result == "SUCCESS":
        return False

    failure_type = f"FLIGHT_OPTIONS_{result or 'UNKNOWN'}"
    agent_notes = as_str(flight_payload.get("agentNotes")) or "(no additional notes)"
    user_message = _greet_sender(as_str(flight_payload.get("userMessage")), customer_name)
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

    # Hand over only when we are NOT bouncing the request back to the customer.
    # A FAILED extraction carries a userMessage asking for the missing fields —
    # keep the ticket live so the customer's reply re-enters the pipeline and
    # the carry-forward rules fill the gap. AGENT_ESCALATION (and any FAILED
    # without a userMessage to send) needs a human, so hand it over.
    if ticket_id and not user_message:
        await mark_ticket_handed_over(tl, ticket_id, reason=failure_type)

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


def _search_returned_options(search: Dict[str, Any]) -> bool:
    """True if the Trexedia response carried at least one raw flight in any
    sector. This is the API-level option count, BEFORE preference filtering —
    a search that returns flights the client's filters later drop still counts
    as "the API returned options"."""
    for sector in search.get("searchResults") or []:
        if sector.get("flightResBean"):
            return True
    return False


def _leg_label(payload: Dict[str, Any]) -> str:
    """Human-readable route + date for a payload, for triage reason text."""
    src = payload.get("fromCity") or payload.get("fromCityName") or "?"
    dst = payload.get("toCity") or payload.get("toCityName") or "?"
    dep = payload.get("depDate") or "?"
    return f"{src}→{dst} ({dep})"


# Per-leg result codes recorded on the agent turn so a follow-up reply has
# context for what we told the customer and why.
_RESULT_PHRASES = {
    "OPTIONS_SENT": "sent flight options",
    "NO_FLIGHTS": "no flights available; asked the customer to share alternative dates",
    "FETCH_FAILED": "could not fetch options (search failed); told the customer an agent will follow up",
    "INVALID_DATE": "travel date has already passed; asked the customer for revised dates",
}


def _leg_result(item: Dict[str, Any]) -> str:
    """Classify one render item into a result code for the persisted outcome."""
    if item.get("invalid_date"):
        return "INVALID_DATE"
    if "search" not in item:
        return "FETCH_FAILED"
    if not _search_returned_options(item["search"]):
        return "NO_FLIGHTS"
    return "OPTIONS_SENT"


def _build_outcome(items: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Summarize the per-leg search results so the agent turn records what the
    customer was told. Persisted on the conversation cache and rendered into the
    next turn's assistant context (see ``persist_agent_turn``)."""
    legs: List[Dict[str, Any]] = []
    for it in items:
        result = _leg_result(it)
        payload = it.get("payload") or {}
        legs.append({
            "route": f"{payload.get('fromCity') or '?'}→{payload.get('toCity') or '?'}",
            "date": payload.get("depDate") or "",
            "result": result,
        })

    results = {leg["result"] for leg in legs}
    status = next(iter(results)) if len(results) == 1 else "PARTIAL"
    summary = "; ".join(
        f"{leg['route']} on {leg['date']}: {_RESULT_PHRASES.get(leg['result'], leg['result'])}"
        for leg in legs
    )
    return {"FLIGHT_OPTIONS": {"status": status, "summary": summary, "legs": legs}}


def _outbound_leg_oneway(payload: Dict[str, Any]) -> Dict[str, Any]:
    """A round trip's outbound leg (A→B on depDate) as a standalone one-way."""
    leg = dict(payload)
    leg["tripType"] = "oneWay"
    leg["arrDate"] = None
    leg["returnPreferences"] = None
    return leg


def _return_leg_oneway(payload: Dict[str, Any]) -> Dict[str, Any]:
    """A round trip's return leg (B→A on arrDate) as a standalone one-way.

    Cities/countries are swapped and arrDate becomes the departure date; the
    return leg's own filters (returnPreferences, else preferences) carry over.
    """
    leg = dict(payload)
    leg["tripType"] = "oneWay"
    leg["fromCity"], leg["toCity"] = payload.get("toCity"), payload.get("fromCity")
    leg["fromCityName"], leg["toCityName"] = payload.get("toCityName"), payload.get("fromCityName")
    leg["fromCountry"], leg["toCountry"] = payload.get("toCountry"), payload.get("fromCountry")
    leg["depDate"] = payload.get("arrDate")
    leg["arrDate"] = None
    leg["preferences"] = payload.get("returnPreferences") or payload.get("preferences")
    leg["returnPreferences"] = None
    return leg


async def send_outputs(
    tl: TraceLogger,
    ticket_id: Optional[str],
    flight_payload: Dict[str, Any],
    *,
    ticket_subject: Optional[str] = None,
    customer_email: Optional[str],
    customer_name: Optional[str] = None,
    cc_emails: Optional[List[str]] = None,
    envelope_payload: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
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

    Returns a per-leg outcome summary (see ``_build_outcome``) once the searches
    have run, so the caller can persist it on the agent turn; ``None`` when the
    function returns before any search (no ticket, non-SUCCESS extraction, or no
    payloads).
    """
    if not ticket_id:
        return None
    if (flight_payload.get("result") or "").upper() != "SUCCESS":
        tl.info(
            step="FLIGHT_OPTIONS.SKIP",
            message="Skipping flight-options call (extraction result != SUCCESS)",
            data={"result": flight_payload.get("result")},
        )
        return None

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
        await notify_triage_needed(
            tl,
            ticket_id=ticket_id,
            ticket_subject=ticket_subject,
            failure_type="FLIGHT_OPTIONS_NO_PAYLOADS",
            reason="Extraction reported SUCCESS but produced no flight payloads.",
        )
        return None

    # At most one triage email per call — set once any degraded branch fires.
    triaged = False

    # Phase 1: run every Trexedia search and collect successes + failures into
    # one ordered list of render items. Legs whose travel date is in the past
    # (flagged by the extractor's `pastDateLegs`) skip the search entirely — they
    # render an inline "revise the date" notice instead, while the remaining legs
    # still get their option tables. For a round trip with exactly one past leg,
    # only the valid leg is searched (as a one-way) so its options can still be
    # shown; the round-trip renderer puts the revise-date notice in the past
    # leg's section.
    items: List[Dict[str, Any]] = []
    for idx, payload in enumerate(payloads):
        past: Set[str] = set(payload.get("pastDateLegs") or [])
        if past:
            tl.info(
                step="FLIGHT_OPTIONS.PAST_DATE",
                message="Leg(s) have a past travel date; will ask for revised dates",
                data={
                    "ticket_id": ticket_id,
                    "payload_index": idx,
                    "leg": _leg_label(payload),
                    "past_legs": sorted(past),
                },
            )

        is_round = payload.get("tripType") == "roundTrip" and bool(payload.get("arrDate"))
        # Whole trip in the past (one-way past, or both round-trip legs past):
        # nothing to search — the renderer shows the revise-date notice.
        if past and (not is_round or past == {"outbound", "return"}):
            items.append({"payload": payload, "invalid_date": True, "past_legs": past})
            continue

        # Round trip with exactly one past leg: search only the valid leg as a
        # one-way, but keep the original payload for round-trip section labels.
        if past and is_round:
            valid_leg = (
                _return_leg_oneway(payload)
                if past == {"outbound"}
                else _outbound_leg_oneway(payload)
            )
            search_payload: Dict[str, Any] = valid_leg
        else:
            search_payload = payload

        try:
            search = await search_flights(payload=search_payload, tl=tl)
            items.append(
                {"payload": payload, "search": search, "search_payload": search_payload, "past_legs": past}
            )
        except Exception as e:
            err = f"{type(e).__name__}: {e}"
            tl.warning(
                step="FLIGHT_OPTIONS.SEARCH_FAILED",
                message="Trexedia search failed for one payload; will note inline",
                data={"ticket_id": ticket_id, "payload_index": idx, "error": err},
            )
            items.append({"payload": payload, "error": err, "past_legs": past})

    searched_items = [it for it in items if not it.get("invalid_date")]
    success_count = sum(1 for it in items if "search" in it)
    failure_count = len(searched_items) - success_count
    if searched_items and success_count == 0:
        tl.warning(
            step="FLIGHT_OPTIONS.ALL_FAILED",
            message="Every Trexedia search failed for this ticket; sending agent-handoff note only",
            data={"ticket_id": ticket_id, "count": len(searched_items)},
        )

    # Triage whenever the API returned NO options for one or more legs — either
    # the search call failed/raised (no "search" key) or it came back with zero
    # raw flights. This is distinct from preference filters narrowing options to
    # zero: a search that returned flights keeps flightResBean populated and does
    # NOT trigger triage here. The customer reply still goes out (table for good
    # legs + inline "couldn't fetch" notice for empty legs); triage is additive.
    no_option_legs = [
        _leg_label(it.get("search_payload") or it["payload"])
        for it in items
        if not it.get("invalid_date")
        and ("search" not in it or not _search_returned_options(it["search"]))
    ]
    if no_option_legs:
        await notify_triage_needed(
            tl,
            ticket_id=ticket_id,
            ticket_subject=ticket_subject,
            failure_type="FLIGHT_OPTIONS_NO_OPTIONS",
            reason="Trexedia returned no options for: " + "; ".join(no_option_legs),
        )
        triaged = True

    # The searches have run — record the per-leg outcome so the agent turn (and
    # the next follow-up's LLM context) knows what the customer was told. Every
    # return point below has searched, so this is returned regardless of whether
    # the comment/reply succeed.
    outcome = _build_outcome(items)

    # The fare-rules guide only applies when at least one leg actually returned
    # flights — skip the attachment for no-flights / failure-only replies.
    any_options = any(
        "search" in it and _search_returned_options(it["search"]) for it in items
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
        if not triaged:
            await notify_triage_needed(
                tl,
                ticket_id=ticket_id,
                ticket_subject=ticket_subject,
                failure_type="FLIGHT_OPTIONS_RENDER_FAILED",
                reason=f"Failed to render flight-options HTML: {type(e).__name__}: {e}",
            )
        return outcome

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
        if not triaged:
            await notify_triage_needed(
                tl,
                ticket_id=ticket_id,
                ticket_subject=ticket_subject,
                failure_type="FLIGHT_OPTIONS_NO_REPLY",
                reason="No customer email on envelope; flight options not delivered.",
            )
        return outcome
    if not settings.zoho_reply_from_email_address:
        tl.warning(
            step="FLIGHT_OPTIONS.REPLY_SKIPPED",
            message="ZOHO_REPLY_FROM_EMAIL_ADDRESS is not configured; skipping reply send",
            data={"ticket_id": ticket_id},
        )
        if not triaged:
            await notify_triage_needed(
                tl,
                ticket_id=ticket_id,
                ticket_subject=ticket_subject,
                failure_type="FLIGHT_OPTIONS_NO_REPLY",
                reason="ZOHO_REPLY_FROM_EMAIL_ADDRESS not configured; flight options not delivered.",
            )
        return outcome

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

        attachment_ids = (
            await _build_flight_options_attachment_ids(tl, ticket_id)
            if any_options
            else []
        )

        await send_reply(
            ticket_id,
            to_email=customer_email,
            content=customer_html,
            content_type="html",
            cc_emails=final_cc,
            in_reply_to_thread_id=thread_id,
            attachment_ids=attachment_ids,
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
        if not triaged:
            await notify_triage_needed(
                tl,
                ticket_id=ticket_id,
                ticket_subject=ticket_subject,
                failure_type="FLIGHT_OPTIONS_REPLY_FAILED",
                reason=f"Failed to send customer reply: {type(e).__name__}: {e}",
            )

    return outcome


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
