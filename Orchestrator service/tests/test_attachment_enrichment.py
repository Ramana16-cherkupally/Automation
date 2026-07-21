"""Tests for live-path attachment enrichment of the customer message.

Covers ``enrich_with_attachments``: the OCR block is appended to the NEW reply
(after stripping any quoted tail) so it survives the downstream
``extract_latest_reply`` calls that ``persist_user_turn`` / ``envelope_message``
run; and the feature is a clean no-op when disabled or when no thread is known.
"""
from __future__ import annotations

import app.services.sqs_consumer.attachments as att_mod
from app.config import settings
from app.services.logging import TraceLogger
from app.services.sqs_consumer.attachments import enrich_with_attachments
from app.services.zoho import extract_latest_reply

_BLOCK = "[Attachment: screenshot.png]\nHYD to PGH 29-Jun-2026 Economy"


def _enable(monkeypatch, block: str = _BLOCK):
    async def fake_tat(ticket_id, thread_id, tl):
        return block

    monkeypatch.setattr(settings, "attachments_enabled", True)
    monkeypatch.setattr(att_mod, "thread_attachment_text", fake_tat)


async def test_block_appended_after_reply_and_quote_dropped(monkeypatch):
    _enable(monkeypatch)
    envelope = {
        "ticket_id": "T1",
        "thread": {"thread_id": "th1"},
        "message": {
            "content": (
                "Please book this.\n\n"
                "On Wed, 20 May 2026 at 22:12, Agent <a@x.com> wrote:\n"
                "> the entire prior fare table"
            )
        },
    }

    await enrich_with_attachments(envelope, TraceLogger())
    content = envelope["message"]["content"]

    assert "Please book this." in content
    assert "[Attachment: screenshot.png]" in content and "HYD to PGH" in content
    # Quoted tail removed; attachment block sits with the new reply.
    assert "prior fare table" not in content
    # Idempotent: a downstream extract_latest_reply keeps the appended block.
    assert "[Attachment: screenshot.png]" in extract_latest_reply(content)


async def test_image_only_email_uses_block_as_content(monkeypatch):
    _enable(monkeypatch)
    envelope = {
        "ticket_id": "T1",
        "thread": {"thread_id": "th1"},
        "message": {"content": ""},
    }

    await enrich_with_attachments(envelope, TraceLogger())

    assert envelope["message"]["content"] == _BLOCK


async def test_disabled_is_noop(monkeypatch):
    _enable(monkeypatch)
    monkeypatch.setattr(settings, "attachments_enabled", False)
    envelope = {
        "ticket_id": "T1",
        "thread": {"thread_id": "th1"},
        "message": {"content": "unchanged body"},
    }

    await enrich_with_attachments(envelope, TraceLogger())

    assert envelope["message"]["content"] == "unchanged body"


async def test_missing_thread_id_is_noop(monkeypatch):
    _enable(monkeypatch)
    envelope = {"ticket_id": "T1", "message": {"content": "unchanged body"}}

    await enrich_with_attachments(envelope, TraceLogger())

    assert envelope["message"]["content"] == "unchanged body"


async def test_has_attach_false_skips(monkeypatch):
    # Explicit webhook hint that there are no attachments AND no inline images →
    # skip without calling the extractor at all.
    called = {"n": 0}

    async def counting_tat(ticket_id, thread_id, tl):
        called["n"] += 1
        return _BLOCK

    monkeypatch.setattr(settings, "attachments_enabled", True)
    monkeypatch.setattr(att_mod, "thread_attachment_text", counting_tat)
    envelope = {
        "ticket_id": "T1",
        "thread": {"thread_id": "th1", "has_attach": False, "has_inline": False},
        "message": {"content": "body"},
    }

    await enrich_with_attachments(envelope, TraceLogger())

    assert called["n"] == 0
    assert envelope["message"]["content"] == "body"


async def test_has_inline_true_triggers_fetch(monkeypatch):
    # No file attachments (has_attach false) but an inline body image is present →
    # still fetch + OCR. This is the Gmail-forwarded screenshot case.
    called = {"n": 0}

    async def counting_tat(ticket_id, thread_id, tl):
        called["n"] += 1
        return _BLOCK

    monkeypatch.setattr(settings, "attachments_enabled", True)
    monkeypatch.setattr(att_mod, "thread_attachment_text", counting_tat)
    envelope = {
        "ticket_id": "T1",
        "thread": {"thread_id": "th1", "has_attach": False, "has_inline": True},
        "message": {"content": "Please provide options for below."},
    }

    await enrich_with_attachments(envelope, TraceLogger())

    assert called["n"] == 1
    assert "[Attachment: screenshot.png]" in envelope["message"]["content"]
