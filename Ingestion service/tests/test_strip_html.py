"""Tests for strip_html HTML→text conversion.

Regression guard for the bug where superscript ordinals in dates
("29<sup>th</sup> June") were shredded into "29\nth\nJune" by
get_text(separator="\\n"), which inserted a line break between every element —
including inline ones. The downstream extractor then could not parse the date
and reported it as missing.
"""
from __future__ import annotations

from app.services.webhook_handler import strip_html


def test_superscript_ordinal_stays_inline():
    # The reported Vincent case: dates carry superscript ordinal suffixes.
    html = (
        "<p>Onward Date – 29<sup>th</sup> June (Monday)</p>"
        "<p>Return Date – 3<sup>rd</sup> July (Friday)</p>"
    )
    text = strip_html(html)
    assert "29th June" in text
    assert "3rd July" in text
    # The ordinal must NOT be split onto its own line.
    assert "29\nth" not in text and "3\nrd" not in text


def test_block_structure_preserved():
    # Inline runs merge, but block-level boundaries still become newlines.
    html = "<p>Onward Date – 29<sup>th</sup> June</p><p>Return Date – 3<sup>rd</sup> July</p>"
    lines = strip_html(html).split("\n")
    assert lines == ["Onward Date – 29th June", "Return Date – 3rd July"]


def test_inline_bold_does_not_split_word():
    # Any inline formatting mid-token must not break the token.
    html = "<p>Flight <b>6E</b>123 departs</p>"
    assert "6E123" in strip_html(html)


def test_br_still_breaks_lines():
    html = "Line one<br>Line two"
    assert strip_html(html).split("\n") == ["Line one", "Line two"]


def test_empty_input_returned_as_is():
    assert strip_html("") == ""
    assert strip_html(None) is None
