"""Tolerant JSON-array parsing for intent classifier responses.

The model is instructed to emit a JSON array but occasionally wraps it in a
```json fence or surrounds it with prose. Strip the fence and fall back to
slicing between the first `[` and last `]` before giving up.
"""
from __future__ import annotations

import json
import re
from typing import Any

from app.services.logging import TraceLogger

_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)


def parse_response(text: str, *, tl: TraceLogger) -> Any:
    try:
        return _extract_json_array(text)
    except json.JSONDecodeError as e:
        tl.error(
            step="INTENT.PARSE",
            message="Failed to parse model response as JSON array",
            data={"error": str(e), "raw": text},
        )
        raise


def _extract_json_array(text: str) -> Any:
    text = text.strip()
    if text.startswith("```"):
        text = _FENCE_RE.sub("", text).strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        start = text.find("[")
        end = text.rfind("]")
        if start == -1 or end == -1 or end <= start:
            raise
        return json.loads(text[start : end + 1])
