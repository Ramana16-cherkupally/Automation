"""Content-type dispatcher + per-thread orchestration for attachment text.

``extract_attachment_text`` turns one attachment's bytes into text:
  * images   → Textract ``AnalyzeDocument`` (TABLES) — handles ticket photos and
               screenshots of spreadsheets/option grids alike.
  * PDFs     → native text layer via ``pypdf``; scanned (empty-text) PDFs are
               skipped (render→OCR is a documented follow-up).
  * xlsx     → ``openpyxl`` (real cells — structure preserved exactly).
  * docx     → ``python-docx`` (paragraphs + table cells).
  * anything else → skipped.

The live pipeline (``sqs_consumer.attachments``) calls ``thread_attachment_text``
and the Zoho fallback (``zoho.threads.get_all_threads``) calls
``attachment_text_from_detail``; both fetch a thread's file attachments AND inline
body images, extract each concurrently, and return the joined
``[Attachment: <name>]`` blocks.

Best-effort everywhere: a single bad/unsupported attachment is logged (counts +
types only — never the extracted text, which may carry PII) and skipped; it never
raises into the pipeline.
"""
from __future__ import annotations

import asyncio
import io
import logging
import os
from typing import TYPE_CHECKING, Any, Dict, List, Optional

from app.config import settings
from app.services.aws.textract_client import analyze_document
from app.services.zoho.attachments import (
    AttachmentMeta,
    attachments_from_thread_detail,
    download_attachment,
    fetch_thread_detail,
    inline_images_from_thread_detail,
)

if TYPE_CHECKING:
    from app.services.logging.trace_logger import TraceLogger

logger = logging.getLogger(__name__)

_IMAGE_EXTS = {".png", ".jpg", ".jpeg"}
_PDF_EXTS = {".pdf"}
_XLSX_EXTS = {".xlsx"}
_DOCX_EXTS = {".docx"}


def _ext(name: str) -> str:
    return os.path.splitext(name or "")[1].lower()


def _is_image(att: AttachmentMeta) -> bool:
    return (att.content_type or "").lower().startswith("image/") or _ext(att.name) in _IMAGE_EXTS


async def extract_attachment_text(name: str, content_type: str, data: bytes) -> str:
    """Dispatch one attachment to the right extractor and return its text.

    Returns ``""`` for unsupported types, empty/scanned content, or any parser
    error (logged, never raised).
    """
    ctype = (content_type or "").lower()
    ext = _ext(name)
    try:
        if ctype.startswith("image/") or ext in _IMAGE_EXTS:
            return await analyze_document(data)
        if ctype == "application/pdf" or ext in _PDF_EXTS:
            return await asyncio.to_thread(_pdf_text, data, name)
        if "spreadsheet" in ctype or ext in _XLSX_EXTS:
            return await asyncio.to_thread(_xlsx_text, data)
        if "wordprocessing" in ctype or ext in _DOCX_EXTS:
            return await asyncio.to_thread(_docx_text, data)
    except Exception as exc:  # noqa: BLE001 — best-effort, never break the pipeline
        logger.warning(
            "Failed to extract attachment text (name=%s type=%s ext=%s): %s: %s",
            name, ctype or "?", ext or "?", type(exc).__name__, exc,
        )
        return ""

    logger.info("Skipping unsupported attachment type (name=%s type=%s)", name, ctype or "?")
    return ""


def _pdf_text(data: bytes, name: str) -> str:
    """Native PDF text-layer extraction. Empty result = scanned PDF → skip."""
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(data))
    pages = [(page.extract_text() or "").strip() for page in reader.pages]
    text = "\n".join(p for p in pages if p).strip()
    if not text:
        logger.info("PDF %s has no extractable text layer (scanned?); skipping", name)
    return text


def _xlsx_text(data: bytes) -> str:
    """Read a real .xlsx — structure preserved as ' | '-joined rows."""
    from openpyxl import load_workbook

    wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    lines: List[str] = []
    for ws in wb.worksheets:
        for row in ws.iter_rows(values_only=True):
            cells = [str(c) for c in row if c is not None and str(c).strip()]
            if cells:
                lines.append(" | ".join(cells))
    wb.close()
    return "\n".join(lines).strip()


def _docx_text(data: bytes) -> str:
    """Read a .docx — paragraphs followed by table rows."""
    from docx import Document

    doc = Document(io.BytesIO(data))
    lines: List[str] = [p.text.strip() for p in doc.paragraphs if p.text and p.text.strip()]
    for table in doc.tables:
        for row in table.rows:
            cells = [c.text.strip() for c in row.cells if c.text and c.text.strip()]
            if cells:
                lines.append(" | ".join(cells))
    return "\n".join(lines).strip()


async def _one_block(att: AttachmentMeta) -> str:
    """Download + extract a single attachment into a labeled block (or '')."""
    # Tiny images are almost always inline signature logos / icons / tracking
    # pixels, not a screenshot worth OCR'ing — skip before spending a Textract
    # call. Size 0/unknown is not skipped (we can't judge it).
    if _is_image(att) and 0 < att.size < settings.attachment_min_image_bytes:
        logger.info(
            "Skipping small image (likely logo/icon): name=%s size=%d (< %d)",
            att.name, att.size, settings.attachment_min_image_bytes,
        )
        return ""
    data = await download_attachment(att)
    if not data:
        return ""
    text = await extract_attachment_text(att.name, att.content_type, data)
    if not text:
        return ""
    return f"[Attachment: {att.name}]\n{text}"


async def _blocks_for_attachments(
    attachments: List[AttachmentMeta],
    *,
    ticket_id: str,
    thread_id: str,
    tl: Optional["TraceLogger"],
) -> str:
    """Cap → download → extract → join. Shared by both entry points below."""
    if not attachments:
        return ""
    if len(attachments) > settings.attachment_max_count:
        dropped = [a.name for a in attachments[settings.attachment_max_count:]]
        msg = (
            f"More attachments ({len(attachments)}) than the cap "
            f"({settings.attachment_max_count}); skipping {len(dropped)}"
        )
        if tl is not None:
            tl.warning(
                step="ATTACHMENT.CAP_TRUNCATED",
                message=msg,
                data={
                    "ticket_id": ticket_id,
                    "thread_id": thread_id,
                    "cap": settings.attachment_max_count,
                    "listed": len(attachments),
                    "dropped": dropped,
                },
            )
        else:
            logger.warning("%s (ticket=%s thread=%s): %s", msg, ticket_id, thread_id, dropped)
    capped = attachments[: settings.attachment_max_count]
    blocks = await asyncio.gather(*[_one_block(a) for a in capped])
    kept = [b for b in blocks if b]

    if tl is not None:
        tl.info(
            step="ATTACHMENT.EXTRACTED",
            message="Extracted text from thread attachments",
            data={
                "ticket_id": ticket_id,
                "thread_id": thread_id,
                "attachments_listed": len(attachments),
                "blocks_extracted": len(kept),
                "types": [a.content_type or _ext(a.name) for a in capped],
            },
        )
    else:
        logger.info(
            "Extracted %d/%d attachment block(s) for ticket=%s thread=%s",
            len(kept), len(attachments), ticket_id, thread_id,
        )
    return "\n\n".join(kept)


async def thread_attachment_text(
    ticket_id: str,
    thread_id: str,
    tl: Optional["TraceLogger"] = None,
) -> str:
    """Fetch → download → extract a thread's attachments AND inline body images;
    return joined blocks.

    Returns ``""`` when the feature is disabled, the fetch fails, or nothing
    yielded text. Used by the live pipeline path. A single thread-detail fetch
    carries both the ``attachments`` array and the ``content`` HTML (inline
    images), so it delegates to :func:`attachment_text_from_detail`.
    """
    if not settings.attachments_enabled:
        return ""
    detail = await fetch_thread_detail(ticket_id, thread_id)
    if not detail:
        return ""
    return await attachment_text_from_detail(
        detail, ticket_id=ticket_id, thread_id=thread_id, tl=tl
    )


async def attachment_text_from_detail(
    detail: Dict[str, Any],
    *,
    ticket_id: str = "",
    thread_id: str = "",
    tl: Optional["TraceLogger"] = None,
) -> str:
    """Like :func:`thread_attachment_text` but reuses an already-fetched thread
    detail (the Zoho fallback path holds it from ``get_all_threads``) so it does
    not re-issue the list request. Returns ``""`` when the feature is disabled.
    """
    if not settings.attachments_enabled:
        return ""
    attachments = attachments_from_thread_detail(detail) + inline_images_from_thread_detail(detail)
    return await _blocks_for_attachments(
        attachments, ticket_id=ticket_id, thread_id=thread_id, tl=tl
    )
