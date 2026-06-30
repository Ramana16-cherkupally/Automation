"""Small typing-coercion helpers shared by the sqs_consumer modules."""
from __future__ import annotations

from typing import Any, Dict, cast


def as_dict(value: Any) -> Dict[str, Any]:
    return cast(Dict[str, Any], value) if isinstance(value, dict) else {}


def as_str(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""
