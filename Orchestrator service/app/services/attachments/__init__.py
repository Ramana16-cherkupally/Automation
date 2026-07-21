"""Inbound email-attachment text extraction (OCR + native parsers).

Turns a Zoho Desk thread's attachments — images, PDFs, Office docs, inline
body images — into text that the existing text-only pipeline can consume.
"""
from app.services.attachments.extractor import (
    attachment_text_from_detail,
    extract_attachment_text,
    thread_attachment_text,
)

__all__ = [
    "attachment_text_from_detail",
    "extract_attachment_text",
    "thread_attachment_text",
]
