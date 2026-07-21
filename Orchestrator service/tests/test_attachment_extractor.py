"""Tests for inbound-attachment text extraction.

Covers the content-type dispatcher (``extract_attachment_text``) per type and the
Textract table reconstruction (``_reconstruct_text``) that keeps a structured
image's row/column mapping intact — the case plain OCR would scramble.

All offline: the image path mocks Textract; xlsx/docx/pdf use real bytes built
in-test from the same libraries the dispatcher uses.
"""
from __future__ import annotations

import io
import logging

import pytest

import app.services.attachments.extractor as ex
from app.config import settings
from app.services.attachments.extractor import (
    _one_block,
    extract_attachment_text,
    thread_attachment_text,
)
from app.services.aws.textract_client import _reconstruct_text
from app.services.zoho.attachments import (
    AttachmentMeta,
    inline_images_from_thread_detail,
)


# ── Textract reconstruction (structured image → markdown table) ───────────────


def _word(wid: str, text: str) -> dict:
    return {"Id": wid, "BlockType": "WORD", "Text": text}


def _cell(cid: str, row: int, col: int, word_id: str) -> dict:
    return {
        "Id": cid,
        "BlockType": "CELL",
        "RowIndex": row,
        "ColumnIndex": col,
        "Relationships": [{"Type": "CHILD", "Ids": [word_id]}],
    }


def test_reconstruct_keeps_table_rows_and_columns_intact():
    blocks = [
        {
            "Id": "L1",
            "BlockType": "LINE",
            "Text": "HYD To PGH 29-Jun-2026",
            "Relationships": [{"Type": "CHILD", "Ids": ["wL1"]}],
        },
        _word("wL1", "HYD"),
        {
            "Id": "T1",
            "BlockType": "TABLE",
            "Relationships": [{"Type": "CHILD", "Ids": ["c11", "c12", "c21", "c22"]}],
        },
        _cell("c11", 1, 1, "w11"),
        _cell("c12", 1, 2, "w12"),
        _cell("c21", 2, 1, "w21"),
        _cell("c22", 2, 2, "w22"),
        _word("w11", "Airline"),
        _word("w12", "Flight"),
        _word("w21", "IndiGo"),
        _word("w22", "6281"),
    ]

    text = _reconstruct_text(blocks)

    # Free-text header preserved.
    assert "HYD To PGH 29-Jun-2026" in text
    # Table rendered with the column↔value mapping intact (the structured case
    # plain OCR would scramble): IndiGo and 6281 stay on the same row.
    assert "| Airline | Flight |" in text
    assert "| IndiGo | 6281 |" in text


def test_reconstruct_empty_blocks_returns_empty():
    assert _reconstruct_text([]) == ""


# ── Dispatcher per content type ───────────────────────────────────────────────


async def test_xlsx_real_file_preserves_cells():
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    ws.append(["Passenger", "Route", "Date"])
    ws.append(["Anil Kumar", "Ranchi to Hyderabad", "15/04/2026"])
    buf = io.BytesIO()
    wb.save(buf)

    text = await extract_attachment_text("manifest.xlsx", "", buf.getvalue())

    assert "Anil Kumar" in text
    assert "Ranchi to Hyderabad" in text
    assert "15/04/2026" in text


async def test_docx_real_file_reads_paragraphs_and_tables():
    from docx import Document

    doc = Document()
    doc.add_paragraph("Please book the following.")
    table = doc.add_table(rows=1, cols=2)
    table.rows[0].cells[0].text = "HYD"
    table.rows[0].cells[1].text = "BLR"
    buf = io.BytesIO()
    doc.save(buf)

    text = await extract_attachment_text("request.docx", "", buf.getvalue())

    assert "Please book the following." in text
    assert "HYD" in text and "BLR" in text


async def test_pdf_text_layer_extracted():
    # reportlab is a test-only dep (see tests/requirements-test.txt) used to mint a
    # text-layer PDF; skip cleanly rather than error if it isn't installed.
    canvas = pytest.importorskip("reportlab.pdfgen.canvas")

    buf = io.BytesIO()
    c = canvas.Canvas(buf)
    c.drawString(100, 750, "HYD to PGH 29-Jun-2026 Economy")
    c.save()

    text = await extract_attachment_text("ticket.pdf", "application/pdf", buf.getvalue())

    assert "HYD" in text and "PGH" in text


async def test_scanned_pdf_no_text_layer_skips_gracefully():
    from pypdf import PdfWriter

    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    buf = io.BytesIO()
    writer.write(buf)

    text = await extract_attachment_text("scan.pdf", "application/pdf", buf.getvalue())

    assert text == ""


async def test_image_routes_to_textract(monkeypatch):
    async def fake_analyze(data: bytes) -> str:
        return "OCR: HYD to PGH"

    monkeypatch.setattr(
        "app.services.attachments.extractor.analyze_document", fake_analyze
    )

    text = await extract_attachment_text("screenshot.png", "image/png", b"\x89PNG-bytes")

    assert text == "OCR: HYD to PGH"


async def test_unsupported_type_skipped():
    text = await extract_attachment_text("archive.zip", "application/zip", b"PK\x03\x04")
    assert text == ""


async def test_corrupt_file_is_best_effort_empty():
    # A bad .xlsx (not a zip) must not raise — degrade to empty so the pipeline
    # falls back to text-only behavior.
    text = await extract_attachment_text("broken.xlsx", "", b"this is not a spreadsheet")
    assert text == ""


# ── Inline body-image parsing (Gmail-forwarded screenshots) ───────────────────


def test_inline_image_parsed_from_content(monkeypatch):
    # The real-world shape: a pasted screenshot rides as an <img> pointing at the
    # inlineImages endpoint (NOT a thread attachment). &amp; must be unescaped and
    # the relative src made absolute against the configured base URL.
    monkeypatch.setattr(settings, "zoho_desk_base_url", "https://desk.zoho.in")
    detail = {
        "attachments": [],
        "content": (
            "<div>Please provide options for below.</div>"
            '<img alt="image.png" width="462" height="426" '
            'src="/api/v1/threads/TH/inlineImages/tok123?et=19f3&amp;ha=abc&amp;f=1.png"/>'
        ),
    }

    metas = inline_images_from_thread_detail(detail)

    assert len(metas) == 1
    m = metas[0]
    assert m.href == "https://desk.zoho.in/api/v1/threads/TH/inlineImages/tok123?et=19f3&ha=abc&f=1.png"
    assert m.name == "image.png"
    assert m.content_type == "image/png"
    assert m.size == 0


def test_inline_image_absent_returns_empty():
    assert inline_images_from_thread_detail({"content": "<p>no images here</p>"}) == []
    assert inline_images_from_thread_detail({}) == []
    # A normal <img> that is not an inlineImages URL is ignored.
    assert inline_images_from_thread_detail(
        {"content": '<img src="https://cdn.example.com/logo.png"/>'}
    ) == []


def test_inline_image_dedupes_repeated_src(monkeypatch):
    monkeypatch.setattr(settings, "zoho_desk_base_url", "https://desk.zoho.in")
    src = '<img src="/api/v1/threads/TH/inlineImages/tok?f=1.png"/>'
    metas = inline_images_from_thread_detail({"content": src + src})
    assert len(metas) == 1


# ── Multi-image orchestration hardening ───────────────────────────────────────


def _att(name: str, size: int, ctype: str = "") -> AttachmentMeta:
    return AttachmentMeta(id=name, name=name, size=size, content_type=ctype, href="http://x/" + name)


async def test_tiny_image_skipped_before_download(monkeypatch):
    # A small inline logo must be skipped WITHOUT spending a download/Textract call.
    calls = {"download": 0}

    async def fake_download(att):
        calls["download"] += 1
        return b"bytes"

    monkeypatch.setattr(ex, "download_attachment", fake_download)
    monkeypatch.setattr(settings, "attachment_min_image_bytes", 3072)

    block = await _one_block(_att("logo.png", 500, "image/png"))

    assert block == ""
    assert calls["download"] == 0


async def test_normal_image_is_processed(monkeypatch):
    async def fake_download(att):
        return b"imgbytes"

    async def fake_extract(name, ctype, data):
        return "HYD to PGH"

    monkeypatch.setattr(ex, "download_attachment", fake_download)
    monkeypatch.setattr(ex, "extract_attachment_text", fake_extract)
    monkeypatch.setattr(settings, "attachment_min_image_bytes", 3072)

    block = await _one_block(_att("flight.png", 50_000, "image/png"))

    assert block == "[Attachment: flight.png]\nHYD to PGH"


async def test_unknown_size_image_not_skipped(monkeypatch):
    # size 0 means Zoho didn't advertise it — process rather than wrongly skip.
    async def fake_download(att):
        return b"imgbytes"

    async def fake_extract(name, ctype, data):
        return "extracted"

    monkeypatch.setattr(ex, "download_attachment", fake_download)
    monkeypatch.setattr(ex, "extract_attachment_text", fake_extract)
    monkeypatch.setattr(settings, "attachment_min_image_bytes", 3072)

    block = await _one_block(_att("img.png", 0, "image/png"))

    assert block == "[Attachment: img.png]\nextracted"


async def test_cap_truncates_and_warns(monkeypatch, caplog):
    monkeypatch.setattr(settings, "attachments_enabled", True)
    monkeypatch.setattr(settings, "attachment_max_count", 2)

    # A real thread-detail shape: 5 file attachments parsed by the real parser.
    detail = {
        "attachments": [
            {
                "id": f"f{i}",
                "name": f"f{i}.pdf",
                "size": 1000,
                "contentType": "application/pdf",
                "href": f"http://x/f{i}.pdf",
            }
            for i in range(5)
        ],
        "content": "",
    }

    async def fake_fetch(ticket_id, thread_id):
        return detail

    async def fake_one(att):
        return f"[Attachment: {att.name}]\nX"

    monkeypatch.setattr(ex, "fetch_thread_detail", fake_fetch)
    monkeypatch.setattr(ex, "_one_block", fake_one)

    with caplog.at_level(logging.WARNING):
        out = await thread_attachment_text("T1", "th1", None)

    # Only the first `attachment_max_count` are processed.
    assert out.count("[Attachment:") == 2
    # The truncation is surfaced as an explicit warning, not just a count gap.
    assert any("cap" in r.getMessage().lower() for r in caplog.records)
