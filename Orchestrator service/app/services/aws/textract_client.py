"""AWS Textract client — OCR for inbound email attachments.

Uses ``AnalyzeDocument`` with the ``TABLES`` feature (not the cheaper plain
``DetectDocumentText``) so a *screenshot of* a spreadsheet or a flight-options
grid keeps its row/column structure: plain OCR linearises a table and scrambles
the column↔value mapping, which is fatal for the tabular images this feature
targets. The reconstructed text is the document's `LINE` blocks (prose, tickets,
itineraries) followed by any detected tables rebuilt as markdown.

Shares the AWS session/credentials and region with the Bedrock client.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any, Dict, List, Optional

from app.config import settings
from app.services.aws.bedrock_client import get_session

logger = logging.getLogger(__name__)

_textract_client: Optional[Any] = None
_client_lock = asyncio.Lock()


async def _get_client() -> Any:
    """Return a reusable textract client, creating it on first call."""
    global _textract_client
    if _textract_client is not None:
        return _textract_client
    async with _client_lock:
        if _textract_client is None:
            session = get_session()
            _textract_client = await session.client(  # type: ignore
                "textract", region_name=settings.bedrock_region
            ).__aenter__()
    return _textract_client


async def close_client() -> None:
    """Close the cached textract client. Call on app shutdown."""
    global _textract_client
    if _textract_client is not None:
        await _textract_client.__aexit__(None, None, None)
        _textract_client = None


async def analyze_document(image_bytes: bytes) -> str:
    """OCR a single-page image (PNG/JPEG) and return reconstructed text.

    Returns the document's line text followed by any detected tables rendered as
    markdown. Returns an empty string when Textract finds nothing.
    """
    client = await _get_client()
    resp: Dict[str, Any] = await client.analyze_document(  # type: ignore
        Document={"Bytes": image_bytes},
        FeatureTypes=["TABLES"],
    )
    blocks: List[Dict[str, Any]] = resp.get("Blocks") or []
    return _reconstruct_text(blocks)


def _reconstruct_text(blocks: List[Dict[str, Any]]) -> str:
    """Rebuild readable text from Textract blocks: free LINE text first, then
    each TABLE as a markdown grid.

    Lines that belong to a table are dropped from the free-text section (their
    cells are emitted inside the table) so content isn't duplicated.
    """
    by_id: Dict[str, Dict[str, Any]] = {
        b["Id"]: b for b in blocks if b.get("Id")
    }

    # Word ids consumed by table cells — used to suppress the corresponding
    # LINEs from the free-text section.
    table_word_ids: set[str] = set()
    tables: List[Dict[str, Any]] = []
    for b in blocks:
        if b.get("BlockType") == "TABLE":
            tables.append(b)
            for word_id in _child_ids(b, by_id, want="WORD"):
                table_word_ids.add(word_id)

    # Free-text LINEs that are not part of any table.
    line_parts: List[str] = []
    for b in blocks:
        if b.get("BlockType") != "LINE":
            continue
        word_ids = set(_relationship_ids(b, "CHILD"))
        if word_ids and word_ids.issubset(table_word_ids):
            continue  # whole line lives inside a table
        text = b.get("Text")
        if text:
            line_parts.append(text)

    parts: List[str] = []
    if line_parts:
        parts.append("\n".join(line_parts))
    for table in tables:
        md = _table_to_markdown(table, by_id)
        if md:
            parts.append(md)
    return "\n\n".join(parts).strip()


def _relationship_ids(block: Dict[str, Any], rel_type: str) -> List[str]:
    ids: List[str] = []
    for rel in block.get("Relationships") or []:
        if rel.get("Type") == rel_type:
            ids.extend(rel.get("Ids") or [])
    return ids


def _child_ids(
    block: Dict[str, Any], by_id: Dict[str, Dict[str, Any]], *, want: str
) -> List[str]:
    """Recursively collect descendant block ids of a given BlockType."""
    out: List[str] = []
    for child_id in _relationship_ids(block, "CHILD"):
        child = by_id.get(child_id)
        if not child:
            continue
        if child.get("BlockType") == want:
            out.append(child_id)
        else:
            out.extend(_child_ids(child, by_id, want=want))
    return out


def _cell_text(cell: Dict[str, Any], by_id: Dict[str, Dict[str, Any]]) -> str:
    words: List[str] = []
    for word_id in _child_ids(cell, by_id, want="WORD"):
        word = by_id.get(word_id) or {}
        text = word.get("Text")
        if text:
            words.append(text)
    return " ".join(words)


def _table_to_markdown(
    table: Dict[str, Any], by_id: Dict[str, Dict[str, Any]]
) -> str:
    """Render a TABLE block as a markdown grid using cell row/column indices."""
    cells: List[Dict[str, Any]] = []
    for cell_id in _relationship_ids(table, "CHILD"):
        cell = by_id.get(cell_id)
        if cell and cell.get("BlockType") == "CELL":
            cells.append(cell)
    if not cells:
        return ""

    max_row = max(c.get("RowIndex", 1) for c in cells)
    max_col = max(c.get("ColumnIndex", 1) for c in cells)
    grid: List[List[str]] = [["" for _ in range(max_col)] for _ in range(max_row)]
    for cell in cells:
        r = cell.get("RowIndex", 1) - 1
        c = cell.get("ColumnIndex", 1) - 1
        if 0 <= r < max_row and 0 <= c < max_col:
            grid[r][c] = _cell_text(cell, by_id).replace("|", "\\|")

    lines: List[str] = ["| " + " | ".join(grid[0]) + " |"]
    lines.append("| " + " | ".join("---" for _ in range(max_col)) + " |")
    for row in grid[1:]:
        lines.append("| " + " | ".join(row) + " |")
    return "\n".join(lines)
