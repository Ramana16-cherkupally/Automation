"""Tests for quoted-reply stripping in ``extract_latest_reply``.

Covers the bug where a flight request using ``From:`` / ``To:`` as ROUTE labels
(e.g. "From: Jharsuguda" / "To: Hyderabad") was amputated by
``email-reply-parser``, which treats any ``From:``/``To:`` line as the start of a
quoted-email header block. The fix keeps route labels while still stripping
genuine Gmail / Outlook quoted tails.
"""
from __future__ import annotations

from app.services.zoho.threads import extract_latest_reply


def test_route_labels_are_not_stripped():
    # The reported case: From:/To: are route labels, not a quoted header.
    body = (
        "Dear Team,\n"
        "Please book flight ticket for the following individual.\n"
        "1. Vijay\n"
        "From: Jharsuguda\n"
        "To:  Hyderabad\n"
        "Date: 19th June 2026\n"
        "2. Kapil Narendra Papdikar\n"
        "From: Jharsuguda\n"
        "To:  Hyderabad\n"
        "Date: 19th June 2026\n"
        "Thanks & Regards,"
    )
    out = extract_latest_reply(body)
    assert "Jharsuguda" in out
    assert "Hyderabad" in out
    assert "19th June 2026" in out
    assert "Kapil Narendra Papdikar" in out
    # No leftover sentinel.
    assert "​" not in out


def test_gmail_quoted_tail_still_stripped():
    body = (
        "Yes please book it.\n\n"
        "On Wed, 20 May 2026 at 22:12, Agent <a@x.com> wrote:\n"
        "> Here are your options\n"
        "> Option 1"
    )
    assert extract_latest_reply(body) == "Yes please book it."


def test_outlook_block_with_separator_still_stripped():
    body = (
        "Please confirm.\n\n"
        "-----Original Message-----\n"
        "From: Agent <a@x.com>\n"
        "Sent: Monday, May 20\n"
        "To: me@y.com\n"
        "Subject: Re: booking\n\n"
        "Old body here"
    )
    assert extract_latest_reply(body) == "Please confirm."


def test_outlook_header_cluster_without_separator_still_stripped():
    # A real Outlook header block carries Sent:/Subject:, so it is recognised
    # even without an "Original Message" separator line.
    body = (
        "Please confirm.\n\n"
        "From: Agent <a@x.com>\n"
        "Sent: Monday\n"
        "To: me@y.com\n"
        "Subject: Re: booking\n\n"
        "Old body"
    )
    assert extract_latest_reply(body) == "Please confirm."


def test_route_labels_kept_while_real_quote_stripped():
    # Combined: route labels above a genuine quoted tail. Keep the itinerary,
    # drop the quote.
    body = (
        "Please book:\n"
        "From: Jharsuguda\n"
        "To: Hyderabad\n"
        "Date: 19 June\n\n"
        "On Wed, 20 May 2026 at 22:12, Agent <a@x.com> wrote:\n"
        "> old stuff"
    )
    out = extract_latest_reply(body)
    assert "Jharsuguda" in out and "Hyderabad" in out
    assert "old stuff" not in out


def test_empty_input_returned_as_is():
    assert extract_latest_reply("") == ""
