"""Render persisted conversation items as a Bedrock Converse messages array."""
from __future__ import annotations

import json
from decimal import Decimal
from typing import Any, Dict, List


def items_to_converse_messages(items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Convert DynamoDB conversation items into a Bedrock Converse `messages`
    list.

    User items become ``user`` turns formatted as ``Subject: ...\\n\\n<body>``
    (matching the envelope format produced for single-turn Ticket_Add events).
    Agent items become ``assistant`` turns carrying the structured
    ``{classification, extraction}`` JSON as text — the LLM benefits more from
    the agent's actual decision state than from the rendered HTML that went to
    the customer.

    Consecutive same-role items are merged with a blank line between contents
    (Bedrock requires strict alternation). Any leading/trailing non-user turns
    are dropped — the model cannot respond unless the list begins and ends
    with a user turn.

    Returns ``[]`` when no usable turns remain.
    """
    if not items:
        return []

    merged: List[List[str]] = []  # [role, text] per entry
    for item in items:
        role_raw = (item.get("role") or "").lower()
        if role_raw == "user":
            role = "user"
            text = _user_text(item)
        elif role_raw == "agent":
            role = "assistant"
            text = _agent_text(item)
        else:
            continue
        if not text:
            continue
        if merged and merged[-1][0] == role:
            merged[-1][1] = merged[-1][1] + "\n\n" + text
        else:
            merged.append([role, text])

    while merged and merged[0][0] != "user":
        merged.pop(0)
    while merged and merged[-1][0] != "user":
        merged.pop()

    return [
        {"role": role, "content": [{"text": text}]}
        for role, text in merged
    ]


def _user_text(item: Dict[str, Any]) -> str:
    content = item.get("content")
    if not isinstance(content, dict):
        return ""
    subject_raw = content.get("subject")
    body_raw = content.get("body")
    subject = subject_raw.strip() if isinstance(subject_raw, str) else ""
    body = body_raw.strip() if isinstance(body_raw, str) else ""
    if subject and body:
        return f"Subject: {subject}\n\n{body}"
    return body or subject


def _agent_text(item: Dict[str, Any]) -> str:
    content = item.get("content")
    if not isinstance(content, dict):
        return ""
    try:
        return json.dumps(content, ensure_ascii=False, default=_json_default)
    except (TypeError, ValueError):
        return ""


def _json_default(obj: Any) -> Any:
    """DynamoDB returns numbers as Decimal; coerce back to int/float for JSON."""
    if isinstance(obj, Decimal):
        if obj == obj.to_integral_value():
            return int(obj)
        return float(obj)
    raise TypeError(f"Object of type {type(obj).__name__} is not JSON serializable")
