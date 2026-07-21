"""Live-Textract OCR-eval harness for inbound attachment extraction.

Each case in ``tests/scenarios/ocr_eval.yaml`` points at a sample document in
``tests/scenarios/ocr_documents/`` and lists the text that MUST (and must not)
appear once it is run through the REAL ``extract_attachment_text`` dispatcher —
Textract for images, native parsers for PDF/Office. This is the OCR analogue of
the ``llm`` prompt-eval suite: it checks the *text-extraction* layer, not the
downstream entity extraction.

Image cases make live AWS Textract calls, so the suite is gated behind the
``ocr`` marker and ``RUN_OCR_EVALS`` (see conftest.py); a normal ``pytest`` run
skips it. It never touches Zoho/SES/Bedrock — only Textract and local parsers.

Run it:

    pip install -r tests/requirements-test.txt
    RUN_OCR_EVALS=1 python -m pytest -m ocr -v             # all cases
    RUN_OCR_EVALS=1 python -m pytest -m ocr -k hyd-del -v  # one case

Add a case by dropping a document in ``tests/scenarios/ocr_documents/`` and
appending a record to the YAML — no code change required.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List

import pytest
import yaml

from app.services.attachments.extractor import extract_attachment_text

_DOCS_DIR = Path(__file__).parent / "scenarios" / "ocr_documents"
_CASES_PATH = Path(__file__).parent / "scenarios" / "ocr_eval.yaml"

# Document types the dispatcher understands — used to auto-discover the file a
# case folder holds.
_SUPPORTED_EXTS = {".png", ".jpg", ".jpeg", ".pdf", ".xlsx", ".docx"}


def load_cases() -> List[Dict[str, Any]]:
    """Read the OCR case corpus. Returns [] when the file is missing/empty so the
    collection step never errors while the suite is empty or skipped."""
    if not _CASES_PATH.exists():
        return []
    with _CASES_PATH.open(encoding="utf-8") as fh:
        data = yaml.safe_load(fh) or []
    return [c for c in data if isinstance(c, dict) and c.get("id")]


def _resolve_documents(case: Dict[str, Any]) -> tuple[List[Path], Path]:
    """Find the document(s) for a case inside ``ocr_documents/<id>/``.

    Returns ``(paths, case_dir)``. ALL supported files in the folder are returned
    (sorted by name) so a single email's multiple images are tested together, the
    way the live pipeline concatenates their blocks. A case may pin a subset with
    ``file:`` (one name, or a list). An empty list means nothing is there yet
    (→ skip).
    """
    case_dir = _DOCS_DIR / case["id"]
    if not case_dir.is_dir():
        return [], case_dir
    explicit = case.get("file")
    if explicit:
        names = [explicit] if isinstance(explicit, str) else list(explicit)
        return [case_dir / n for n in names if (case_dir / n).is_file()], case_dir
    docs = sorted(
        f for f in case_dir.iterdir()
        if f.is_file() and f.suffix.lower() in _SUPPORTED_EXTS
    )
    return docs, case_dir


def _case_params() -> List[Any]:
    """One pytest.param per case. When no cases exist yet, emit a single visible
    skip so the groundwork is discoverable rather than silently empty."""
    cases = load_cases()
    if not cases:
        return [
            pytest.param(
                None,
                id="no-cases",
                marks=pytest.mark.skip(
                    reason="no OCR cases yet — add a document to "
                    "tests/scenarios/ocr_documents/ and a record to ocr_eval.yaml"
                ),
            )
        ]
    params: List[Any] = []
    for case in cases:
        marks = []
        reason = case.get("xfail")
        if reason:
            marks.append(pytest.mark.xfail(reason=str(reason), strict=False))
        params.append(pytest.param(case, id=case["id"], marks=marks))
    return params


def _norm(text: str) -> str:
    """Case-insensitive, whitespace-collapsed form for lenient substring matching
    (OCR spacing varies run to run)."""
    return " ".join(text.split()).lower()


@pytest.mark.ocr
@pytest.mark.parametrize("case", _case_params())
async def test_ocr_extraction(case: Dict[str, Any]) -> None:
    docs, case_dir = _resolve_documents(case)
    if not docs:
        # A record can land before its document does (cases are added slowly).
        # Skip — not fail — so the suite stays green until a file is dropped in.
        pytest.skip(f"document not yet added: drop a file in {case_dir}")

    # Extract each document and concatenate as labeled blocks — mirrors how the
    # live pipeline folds multiple attachments into one message, so expected text
    # may span several images.
    blocks: List[str] = []
    for doc_path in docs:
        text = await extract_attachment_text(
            doc_path.name, case.get("content_type", ""), doc_path.read_bytes()
        )
        blocks.append(f"[Attachment: {doc_path.name}]\n{text}")
    combined = "\n\n".join(blocks)
    assert combined.strip(), f"no text extracted from {[d.name for d in docs]}"

    haystack = _norm(combined)
    missing = [s for s in (case.get("expect") or []) if _norm(s) not in haystack]
    forbidden = [s for s in (case.get("expect_not") or []) if _norm(s) in haystack]

    if missing or forbidden:
        raise AssertionError(
            f"OCR mismatch for case {case['id']!r} ({[d.name for d in docs]}):\n"
            f"  missing (expected, not found): {missing}\n"
            f"  forbidden (found, should be absent): {forbidden}\n"
            f"--- extracted text ---\n{combined}"
        )
