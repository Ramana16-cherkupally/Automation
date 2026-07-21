"""Read/write helpers for the per-ticket conversation table in DynamoDB."""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional

from boto3.dynamodb.conditions import Key

from app.config import settings
from app.services.aws.dynamodb_client import get_table

logger = logging.getLogger(__name__)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso_millis(dt: datetime) -> str:
    """ISO-8601 timestamp truncated to millisecond precision. Lexicographically
    sortable so DynamoDB range queries return turns in chronological order."""
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def _ttl_epoch(dt: datetime) -> int:
    return int((dt + timedelta(days=settings.dynamodb_conversation_ttl_days)).timestamp())


def _decimalize(value: Any) -> Any:
    """DynamoDB rejects native floats; convert payload numbers to Decimal."""
    if isinstance(value, float):
        return Decimal(str(value))
    if isinstance(value, dict):
        return {k: _decimalize(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_decimalize(v) for v in value]
    return value


def _scrub_empty_strings(value: Any) -> Any:
    """Replace empty strings with None so DynamoDB doesn't reject the item.
    DynamoDB itself accepts empty strings since 2020, but resource-level marshalling
    in some boto3 versions still trips on them inside nested maps — preferring
    None keeps the item shape predictable across versions."""
    if isinstance(value, dict):
        return {k: _scrub_empty_strings(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_scrub_empty_strings(v) for v in value]
    return value


async def write_user_turn(
    *,
    ticket_id: str,
    thread_id: Optional[str],
    subject: Optional[str],
    body: str,
    author: Optional[Dict[str, Any]],
    event_type: Optional[str],
    trace_id: Optional[str],
) -> None:
    """Persist a customer email turn for the given ticket. Raises on DDB errors;
    callers should wrap and swallow so a DDB hiccup never blocks message processing."""
    if not ticket_id:
        return
    now = _now()
    turn_ts = _iso_millis(now)
    item: Dict[str, Any] = {
        "ticket_id": str(ticket_id),
        "turn_ts": turn_ts,
        "role": "user",
        "content": _decimalize({
            "subject": subject or "",
            "body": body or "",
            "author": author or {},
        }),
        "event_type": event_type or "",
        "thread_id": thread_id or "",
        "trace_id": trace_id or "",
        "created_at": turn_ts,
        "ttl": _ttl_epoch(now),
    }
    table = await get_table()
    await table.put_item(Item=item)


async def write_agent_turn(
    *,
    ticket_id: str,
    classification: Dict[str, Any],
    extraction: Dict[str, Any],
    trace_id: Optional[str],
    outcome: Optional[Dict[str, Any]] = None,
) -> None:
    """Persist the agent's structured response (combined classifier + extractor
    JSON, plus an optional per-leg ``outcome`` summary) for the given ticket.
    Raises on DDB errors; callers should wrap."""
    if not ticket_id:
        return
    now = _now()
    turn_ts = _iso_millis(now)
    content: Dict[str, Any] = {
        "classification": classification,
        "extraction": extraction,
    }
    if outcome:
        content["outcome"] = outcome
    item: Dict[str, Any] = {
        "ticket_id": str(ticket_id),
        "turn_ts": turn_ts,
        "role": "agent",
        "content": _decimalize(content),
        "trace_id": trace_id or "",
        "created_at": turn_ts,
        "ttl": _ttl_epoch(now),
    }
    table = await get_table()
    await table.put_item(Item=item)


async def refresh_conversation_ttl(ticket_id: str) -> int:
    """Bump the ``ttl`` attribute on every existing turn for a ticket to
    ``now + dynamodb_conversation_ttl_days``. Returns the number of items
    refreshed. Raises on DDB errors; callers should wrap and swallow.

    Keeps active conversations alive: as long as new turns arrive within the
    TTL window, the original request (which would otherwise expire first) gets
    its lifetime extended. Abandoned tickets still expire naturally because
    nothing refreshes them.

    Projects only the sort key off the query so we don't pay to read content
    we don't need. Updates are fired in parallel via ``asyncio.gather`` so
    total latency is one UpdateItem round-trip, not N.
    """
    if not ticket_id:
        return 0
    table = await get_table()
    new_ttl = _ttl_epoch(_now())

    response = await table.query(
        KeyConditionExpression=Key("ticket_id").eq(str(ticket_id)),
        ProjectionExpression="turn_ts",
    )
    items: List[Dict[str, Any]] = list(response.get("Items", []))
    while "LastEvaluatedKey" in response:
        response = await table.query(
            KeyConditionExpression=Key("ticket_id").eq(str(ticket_id)),
            ProjectionExpression="turn_ts",
            ExclusiveStartKey=response["LastEvaluatedKey"],
        )
        items.extend(response.get("Items", []))

    if not items:
        return 0

    await asyncio.gather(*(
        table.update_item(
            Key={"ticket_id": str(ticket_id), "turn_ts": item["turn_ts"]},
            UpdateExpression="SET #t = :new_ttl",
            ExpressionAttributeNames={"#t": "ttl"},
            ExpressionAttributeValues={":new_ttl": new_ttl},
        )
        for item in items
    ))
    return len(items)


async def read_conversation(ticket_id: str) -> List[Dict[str, Any]]:
    """Return every persisted turn for a ticket, oldest -> newest. Returns ``[]``
    on cache miss. Raises on DDB errors so callers can distinguish a genuine
    miss from a transient failure and fall back to Zoho accordingly.

    Uses strongly consistent reads so a turn written milliseconds earlier in
    this same request is guaranteed to be visible."""
    if not ticket_id:
        return []
    table = await get_table()
    items: List[Dict[str, Any]] = []
    response = await table.query(
        KeyConditionExpression=Key("ticket_id").eq(str(ticket_id)),
        ScanIndexForward=True,
        ConsistentRead=True,
    )
    items.extend(response.get("Items", []))
    while "LastEvaluatedKey" in response:
        response = await table.query(
            KeyConditionExpression=Key("ticket_id").eq(str(ticket_id)),
            ScanIndexForward=True,
            ConsistentRead=True,
            ExclusiveStartKey=response["LastEvaluatedKey"],
        )
        items.extend(response.get("Items", []))
    return items
