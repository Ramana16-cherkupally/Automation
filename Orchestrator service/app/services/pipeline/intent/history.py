"""Project prior assistant turns into the per-step LLM output shape.

Prior assistant turns persisted by the conversation cache carry our
``{classification, extraction}`` storage wrapper. If we feed that wrapper
verbatim to the intent / tag classifiers, small models (e.g. Nova-Lite)
imitate the wrapper instead of obeying the JSON-only system prompt —
producing nested ``{classification, extraction}`` objects (or fare tables
copied from the extraction payload). The entity extractor solves this by
projecting each assistant turn down to just the prior payload for its own
intent, in the same shape the extractor is expected to emit (see
``entity_extractor._project_assistant_for_intent``).

This module does the same trick for the two upstream classifier calls:

  - ``project_for_intent_step``  → ``[{"intent": "..."}, ...]``
  - ``project_for_tags_step``    → ``[{"intent": "...", "tags": [...]}, ...]``

The model now sees prior assistant turns as in-context examples of the
exact output it must emit, eliminating mode-collapse while preserving the
signal the classifier needs (Rule 6: TICKET_ISSUANCE requires prior
FLIGHT_OPTIONS/fare in history).

When an assistant turn is not our JSON wrapper (Zoho-fallback HTML on a
DDB cache miss), fall back to the prior numbered prose marker. The
``_summary_for`` / regex helpers below stay in place to flavor that
fallback by what the prior reply looked like.
"""
from __future__ import annotations

import json
import re
from typing import Any, Callable, Dict, List, Optional

_BOARDING_PASS_RE = re.compile(r"\bboarding\s*(?:pass|card)\b", re.IGNORECASE)
_TICKET_ISSUED_RE = re.compile(
    r"\b(?:ticket\s+(?:has\s+been\s+)?issued|booking\s+confirmed"
    r"|PNR\s*[:\-]?\s*[A-Z0-9]{5,})\b",
    re.IGNORECASE,
)
_FARE_TIER_RE = re.compile(r"\b(?:Saver|SME|Corporate)\b")


def _summary_for(text: str) -> str:
    if _BOARDING_PASS_RE.search(text):
        return "boarding pass was shared with the customer"
    if _TICKET_ISSUED_RE.search(text):
        return "booking confirmation was shared with the customer"
    if len(_FARE_TIER_RE.findall(text)) >= 2:
        return "flight options with fares were shown to the customer"
    return "agent replied to the customer (content omitted)"


def _assistant_text(message: Dict[str, Any]) -> str:
    return "".join(
        block.get("text", "")
        for block in (message.get("content") or [])
        if isinstance(block, dict) and "text" in block
    )


def project_for_intent_step(messages: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Return a copy of `messages` with each assistant turn rewritten to the
    intent-step output shape ``[{"intent": "..."}, ...]``."""
    return _project(messages, _intent_only_text)


def project_for_tags_step(messages: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Return a copy of `messages` with each assistant turn rewritten to the
    tag-step output shape ``[{"intent": "...", "tags": [...]}, ...]``."""
    return _project(messages, _intent_with_tags_text)


def total_text_chars(messages: List[Dict[str, Any]]) -> int:
    """Sum of `text` block lengths across all turns. Used for diagnostics."""
    return sum(
        len(block.get("text", ""))
        for m in messages
        for block in (m.get("content") or [])
        if isinstance(block, dict) and "text" in block
    )


def _project(
    messages: List[Dict[str, Any]],
    projector: Callable[[List[Dict[str, Any]]], str],
) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    assistant_idx = 0
    for m in messages:
        if m.get("role") != "assistant":
            out.append(m)
            continue
        assistant_idx += 1
        text = _assistant_text(m)
        results = _prior_results(text)
        if results is None:
            # Non-JSON-wrapper history (e.g. Zoho-fallback HTML) — keep the
            # existing numbered prose marker so user/assistant alternation
            # stays valid without dragging mode-collapse-inducing prose
            # into the classifier's context.
            new_text = (
                f"Prior agent reply #{assistant_idx} omitted for classification "
                f"— {_summary_for(text)}."
            )
        else:
            new_text = projector(results)
        out.append({"role": "assistant", "content": [{"text": new_text}]})
    return out


def _intent_only_text(results: List[Dict[str, Any]]) -> str:
    projected = [{"intent": r.get("intent")} for r in results if r.get("intent")]
    return json.dumps(projected, ensure_ascii=False)


def _intent_with_tags_text(results: List[Dict[str, Any]]) -> str:
    projected = [
        {"intent": r.get("intent"), "tags": list(r.get("tags") or [])}
        for r in results
        if r.get("intent")
    ]
    return json.dumps(projected, ensure_ascii=False)


def _prior_results(text: str) -> Optional[List[Dict[str, Any]]]:
    """Pull the persisted ``classification.results`` list out of an assistant
    turn's JSON-wrapper text. Returns None when the turn isn't our wrapper
    (Zoho-fallback HTML, empty content, parse error, or wrapper missing the
    field)."""
    if not text or not text.strip():
        return None
    try:
        data = json.loads(text)
    except (json.JSONDecodeError, TypeError):
        return None
    if not isinstance(data, dict):
        return None
    classification = data.get("classification")
    if not isinstance(classification, dict):
        return None
    results = classification.get("results")
    if not isinstance(results, list):
        return None
    return [r for r in results if isinstance(r, dict)]
