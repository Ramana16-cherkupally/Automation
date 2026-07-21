"""Tests for the inline-image webhook hint.

Gmail-forwarded inline body images are not Zoho attachments (hasAttach stays
false); they appear only as ``<img src=".../inlineImages/...">`` in the thread
HTML. ``_has_inline_images`` flags them so the orchestrator still fetches + OCRs
them.
"""
from __future__ import annotations

from app.services.webhook_handler import _has_inline_images


def test_detects_zoho_inline_image():
    html = (
        '<div>Please provide options for below.</div>'
        '<img alt="image.png" width="462" '
        'src="/api/v1/threads/123/inlineImages/tok?et=19f3&amp;f=1.png"/>'
    )
    assert _has_inline_images(html) is True


def test_ignores_non_inline_images():
    # A normal external <img> (e.g. a signature logo on a CDN) is not a Zoho
    # inline body image and must not trigger the hint.
    assert _has_inline_images('<img src="https://cdn.example.com/logo.png"/>') is False


def test_empty_or_plain_text_is_false():
    assert _has_inline_images("") is False
    assert _has_inline_images(None) is False
    assert _has_inline_images("<p>Dear Team, please book this.</p>") is False
